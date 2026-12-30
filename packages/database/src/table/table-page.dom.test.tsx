import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { DatabaseSelection } from '../actions.ts';
import type { Connection } from '../client/types.ts';
import type { RowsResult, TableStructure } from '../protocol/index.ts';
import {
    byLabel,
    byText,
    click,
    clientOver,
    contextMenu,
    doubleClick,
    find,
    findAll,
    focus,
    MOD,
    mount,
    perform,
    press,
    recordTransport,
    type,
    waitFor,
    type Mounted,
    type RecordedTransport
} from '../testing/dom/harness.tsx';
import { SHOP_PATH, shopDatabase } from '../testing/dom/shop.ts';
import { fakeDatabaseTransport } from '../testing/index.ts';
import { TableView } from './TableView.tsx';

const connection: Connection = { id: 'one', name: 'Shop', config: { engine: 'sqlite', path: SHOP_PATH } };
const here = { connectionId: 'one', schema: 'main', table: 'customers', by: { name: 'Order totals' } };
const customers = shopDatabase.schemas.main!.customers!;
const FIELDS = '[role=group][aria-label="Fields of customers"]';
const UNAPPLIED = 'Apply or revert the text in the opened field first.';

const structureOf = (extra: Partial<TableStructure>): TableStructure => ({
    schema: 'main',
    name: 'customers',
    kind: 'table',
    columns: customers.columns,
    primaryKey: ['id'],
    rowKey: ['id'],
    indexes: [],
    foreignKeys: [],
    ddl: '',
    ...extra
});

const pageOf = (rows: RowsResult['rows'], name = 'name', kind: 'text' | 'binary' = 'text'): RowsResult => ({
    columns: [
        { name: 'id', type: 'INTEGER', kind: 'integer' },
        { name, type: kind === 'binary' ? 'BLOB' : 'TEXT', kind }
    ],
    rows,
    hasMore: false,
    elapsedMs: 0
});

describe('the page of a table', () => {
    let recorded: RecordedTransport;
    let client: ReturnType<typeof clientOver>;
    let mounted: Mounted;
    let captured: Extract<DatabaseSelection, { kind: 'rows' }> | null = null;
    /* Holds back the answers to a method while it is set. */
    let held: Partial<Record<string, Promise<void>>> = {};

    const text = (): string => document.body.textContent ?? '';
    const cells = (): string[] => findAll('[role=gridcell]').map((cell) => cell.textContent!);
    const cellWith = (value: string): HTMLElement => findAll('[role=gridcell]').find((cell) => cell.textContent === value)!;
    const editor = (): HTMLTextAreaElement => find(`${FIELDS} textarea`) as HTMLTextAreaElement;
    const applied = () => recorded.of('apply').map((request) => request.params.changes);
    const rowsChanged = (): Promise<void> => perform(() => client.notifyRowsChange(here));
    const shapeChanged = (): Promise<void> => perform(() => client.notifySchemaChange(here));
    const submit = (): Promise<void> => click(byText('button', /^Submit/));
    const apply = (): Promise<void> => click(byText('button', 'Apply'));
    const refresh = (): Promise<void> => click(byLabel('Refresh'));
    /* The toolbar's own, not the one of an opened field. */
    const revertAll = (): Promise<void> => click(findAll('button').find((button) => button.textContent === 'Revert')!);

    const hold = (method: string): (() => Promise<void>) => {
        const gate = Promise.withResolvers<void>();
        held[method] = gate.promise;

        return () => {
            delete held[method];

            return perform(() => gate.resolve());
        };
    };

    const fail = (method: 'rows' | 'structure', message: string): void =>
        recorded.respond(method, () => {
            throw new Error(message);
        });

    const showRows = async (page: RowsResult): Promise<void> => {
        recorded.respond('rows', () => page);
        const before = recorded.of('rows').length;
        await refresh();
        await waitFor(() => expect(recorded.of('rows')).toHaveLength(before + 1));
        await waitFor(() => expect(find('[role=grid]').closest('[aria-busy]')!.getAttribute('aria-busy')).toBe('false'));
        expect(cells()).toHaveLength(page.rows.length * page.columns.length);
    };

    const edit = async (from: string, to: string): Promise<void> => {
        await doubleClick(cellWith(from));
        const field = find('[role=grid] input');
        await type(field as HTMLInputElement, to);
        await press(field, 'Enter');
    };

    const openField = async (): Promise<void> => {
        await click(byLabel('Record view'));
        await click(byLabel('Show full value'));
        await waitFor(() => expect(findAll(`${FIELDS} textarea`)).toHaveLength(1));
    };

    beforeEach(async () => {
        held = {};
        recorded = recordTransport(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));

        client = clientOver(async (request) => {
            const answer = await recorded.transport(request);
            await held[request.method];

            return answer;
        });

        captured = null;

        mounted = await mount(<TableView connection={connection} schema="main" table="customers" />, {
            client,
            selectionAction: {
                label: () => 'Capture',
                run: (selection) => {
                    captured = selection.kind === 'rows' ? selection : null;
                }
            }
        });
        await waitFor(() => expect(cells()).toHaveLength(4));
        recorded.respond('apply', ({ changes }) => ({ affected: changes.length }));
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    const capture = async (cell: HTMLElement): Promise<void> => {
        await contextMenu(cell);
        await click(byText('[role=menuitem]', 'Capture'));
    };

    const typeFilter = async (filter: string): Promise<HTMLInputElement> => {
        const field = findAll('input')[0] as HTMLInputElement;
        await focus(field);
        await type(field, filter);
        await press(field, 'Enter');

        return field;
    };

    test('takes no edits while a query it was the answer to before is asked again', async () => {
        const release = hold('rows');
        recorded.respond('rows', () =>
            pageOf([
                [0, 'Zoe'],
                [1, 'Ada']
            ])
        );
        const field = await typeFilter('id > 0');
        await press(field, 'Backspace');
        expect(recorded.of('rows')).toHaveLength(3);

        await doubleClick(cellWith('Ada'));
        expect(findAll('[role=grid] input')).toEqual([]);
        await click(byLabel('Add row'));
        expect(cells()).toHaveLength(4);

        await release();
        await waitFor(() => expect(cells()).toEqual(['0', 'Zoe', '1', 'Ada']));
        await edit('Ada', 'Ada L.');
        await submit();
        await waitFor(() => expect(applied()).toEqual([[{ kind: 'update', key: { id: 1 }, values: { name: 'Ada L.' } }]]));
    });

    test('says of a selection which query it came from, also once another one failed', async () => {
        fail('rows', 'The rows failed.');
        await typeFilter('id > 1');
        await waitFor(() => expect(text()).toContain('The rows failed.'));
        await capture(cellWith('Ada'));
        expect(captured!.origin).toEqual({ kind: 'table', schema: 'main', table: 'customers' });
    });

    test('shows no total while the page on screen is of other filters than the ones that failed', async () => {
        expect(find('footer').textContent).toContain('of 2');
        fail('rows', 'The rows failed.');
        await typeFilter('id > 1');
        await waitFor(() => expect(text()).toContain('The rows failed.'));
        expect(find('footer').textContent).toContain('Rows 1 to 2');
        expect(find('footer').textContent).not.toContain('of 2');
    });

    test('lets go of the selected cells and columns once another set of columns is there', async () => {
        const selection = (): string | null => find('[role=grid]').getAttribute('aria-activedescendant');
        await click(findAll('[role=columnheader]')[1]!);
        expect(selection()).not.toBeNull();
        await showRows(pageOf([[2, 'Grace']]));
        expect(selection()).not.toBeNull();

        await showRows(pageOf([[2, 'Main Street']], 'address'));
        expect(selection()).toBeNull();

        await focus(find('[role=grid]'));
        await press(find('[role=grid]'), 'ArrowDown');
        expect(selection()).not.toBeNull();
        await showRows(pageOf([[2, 'Grace']]));
        expect(selection()).toBeNull();
    });

    test('filters on the column of every picked row, also when the menu opens on the cell with the focus', async () => {
        await showRows(
            pageOf([
                [1, 'Ada'],
                [2, 'Linus'],
                [3, 'Grace']
            ])
        );
        await click(findAll('[role=rowheader]')[0]!);
        await click(findAll('[role=rowheader]')[2]!, MOD);
        await contextMenu(cellWith('1'));
        expect(byText('[role=menuitem]', 'Filter on id IN (1, 3)')).toBeDefined();
        expect(byText('[role=menuitem]', /^Duplicate 2 rows/)).toBeDefined();
    });

    test('counts nothing and goes nowhere while the page on screen is of other filters than the ones that failed', async () => {
        recorded.respond('rows', () => ({ ...pageOf([[1, 'Ada']]), hasMore: true }));
        await refresh();
        await waitFor(() => expect(cells()).toEqual(['1', 'Ada']));
        fail('rows', 'The rows failed.');
        await typeFilter('id > 1');
        await waitFor(() => expect(text()).toContain('The rows failed.'));
        expect(findAll('[aria-label="Count rows"]')).toEqual([]);
        expect((byLabel('Next page') as HTMLButtonElement).disabled).toBe(true);

        recorded.respond('rows', () => ({ ...pageOf([[2, 'Grace']]), hasMore: true }));
        const release = hold('rows');
        await click(byText('button', 'Try again'));
        expect(findAll('[aria-label="Count rows"]')).toEqual([]);
        expect((byLabel('Next page') as HTMLButtonElement).disabled).toBe(true);
        await release();
        await waitFor(() => expect(cells()).toEqual(['2', 'Grace']));
        await click(byLabel('Count rows'));
        expect(recorded.of('count').map((request) => request.params.where)).toEqual(['"id" > 1']);
    });

    test('leaves out a copy that was still being read when a person reverted', async () => {
        await showRows(pageOf([[1, { kind: 'longText', preview: 'cut', length: 9000 }]]));
        recorded.respond('cell', () => ({ value: 'cut whole' }));
        const release = hold('cell');
        await contextMenu(cellWith('1'));
        await click(byText('[role=menuitem]', /^Duplicate row/));
        await click(byLabel('Add row'));
        await revertAll();
        await release();
        expect(cells()).toHaveLength(2);
    });

    test('keeps a copy that is still being read when a person reverts another row', async () => {
        await showRows(
            pageOf([
                [1, { kind: 'longText', preview: 'cut', length: 9000 }],
                [2, 'Grace']
            ])
        );
        await edit('Grace', 'mine');
        recorded.respond('cell', () => ({ value: 'cut whole' }));
        const release = hold('cell');
        await contextMenu(cellWith('1'));
        await click(byText('[role=menuitem]', /^Duplicate row/));
        await contextMenu(cellWith('mine'));
        await click(byText('[role=menuitem]', /^Revert/));
        await release();
        expect(cells()).toHaveLength(6);
        expect(cells()).toContain('Grace');
    });

    test('says nothing of a copy that fails after a person reverted', async () => {
        await showRows(pageOf([[1, { kind: 'longText', preview: 'cut', length: 9000 }]]));
        const gate = Promise.withResolvers<{ value: string }>();
        recorded.respond('cell', () => gate.promise as never);
        await contextMenu(cellWith('1'));
        await click(byText('[role=menuitem]', /^Duplicate row/));
        await click(byLabel('Add row'));
        await revertAll();
        await perform(() => gate.reject(new Error('The value failed.')));
        expect(text()).not.toContain('The value failed.');
    });

    test('reads four cut off cells of the rows it copies at a time, and none when together they are too large', async () => {
        const cutRows = (length: number) => pageOf(Array.from({ length: 6 }, (_, index) => [index + 1, { kind: 'longText' as const, preview: 'cut', length }]));

        const duplicateAll = async (): Promise<void> => {
            await click(findAll('[role=rowheader]')[0]!);
            await click(findAll('[role=rowheader]')[5]!, { shiftKey: true });
            await contextMenu(findAll('[role=rowheader]')[0]!);
            await click(byText('[role=menuitem]', /^Duplicate 6 rows/));
        };

        await showRows(cutRows(9000));
        recorded.respond('cell', () => ({ value: 'cut whole' }));
        const release = hold('cell');
        await duplicateAll();
        expect(recorded.of('cell')).toHaveLength(4);
        await release();
        await waitFor(() => expect(cells()).toHaveLength(24));
        expect(recorded.of('cell')).toHaveLength(6);

        await revertAll();
        await showRows(cutRows(5_000_000));
        await duplicateAll();
        expect(text()).toContain('too large to duplicate');
        expect(cells()).toHaveLength(12);
        expect(recorded.of('cell')).toHaveLength(6);
    });

    test('copies no row at all when its values turn out larger than the page said', async () => {
        await showRows(pageOf(Array.from({ length: 4 }, (_, index) => [index + 1, { kind: 'longText', preview: 'cut', length: 2000 }])));
        const grown = 'x'.repeat(4_500_000);
        recorded.respond('cell', () => ({ value: grown }));
        await click(findAll('[role=rowheader]')[0]!);
        await click(findAll('[role=rowheader]')[3]!, { shiftKey: true });
        await contextMenu(findAll('[role=rowheader]')[0]!);
        await click(byText('[role=menuitem]', /^Duplicate 4 rows/));
        await waitFor(() => expect(text()).toContain('too large to duplicate'));
        expect(cells()).toHaveLength(8);
    });

    test('starts a Shift click on a row number over once another set of columns is there', async () => {
        const rowsOf = (name: string) =>
            pageOf(
                Array.from({ length: 4 }, (_, index) => [index + 1, `row ${index + 1}`]),
                name
            );

        const picked = (): string[] => findAll('[role=row][aria-selected=true]').map((row) => row.getAttribute('aria-rowindex')!);
        await showRows(rowsOf('name'));
        await click(findAll('[role=rowheader]')[0]!);
        await showRows(rowsOf('address'));
        await click(findAll('[role=rowheader]')[3]!, { shiftKey: true });
        expect(picked()).toEqual(['5']);
    });

    test('sends its changes once for two clicks in the same moment', async () => {
        await edit('Ada', 'mine');
        recorded.respond('cell', () => ({ value: 'Ada' }));
        await rowsChanged();
        await perform(() => {
            const button = byText('button', /^Submit/);
            button.click();
            button.click();
        });
        await waitFor(() => expect(applied()).toHaveLength(1));
        await perform(() => undefined);
        expect(applied()).toHaveLength(1);
        expect(recorded.of('cell')).toHaveLength(1);
    });

    test('hears of a change that spells its name in other letters', async () => {
        await edit('Ada', 'mine');
        recorded.respond('cell', () => ({ value: 'theirs' }));
        await perform(() => client.notifyRowsChange({ ...here, table: 'Customers' }));
        await submit();
        await waitFor(() => expect(byText('button', 'Keep mine')).toBeDefined());
        expect(applied()).toEqual([]);
    });

    test('is checked for a change that came in right before the submit, before the screen could say so', async () => {
        await edit('Ada', 'mine');
        recorded.respond('cell', () => ({ value: 'theirs' }));

        await perform(() => {
            client.notifyRowsChange(here);
            byText('button', /^Submit/).click();
        });

        await waitFor(() => expect(byText('button', 'Keep mine')).toBeDefined());
        expect(applied()).toEqual([]);
    });

    test('is not left for a last page that was counted before a change', async () => {
        recorded.respond('count', () => ({ count: 512 }));
        recorded.respond('rows', () => ({ ...pageOf([[1, 'Ada']]), hasMore: true }));
        await refresh();
        await waitFor(() => expect(cells()).toEqual(['1', 'Ada']));
        const release = hold('count');
        await click(byLabel('More actions'));
        await click(byText('[role=menuitem]', /^Last page/));
        await rowsChanged();
        await release();

        expect(cells()).toEqual(['1', 'Ada']);
        expect(text()).not.toContain('512');
        expect(recorded.of('rows').every((request) => request.params.offset === 0)).toBe(true);
    });

    test('keeps the same column opened up when another one goes', async () => {
        const shapeOf = (names: string[]): void => {
            recorded.respond('structure', () => structureOf({ columns: names.map((name) => ({ ...customers.columns[1]!, name })) }));
            recorded.respond('rows', () => ({
                ...pageOf([names.map((name) => `${name}\ntext`)]),
                columns: names.map((name) => ({ name, type: 'TEXT', kind: 'text' }))
            }));
        };

        shapeOf(['id', 'a', 'b', 'c']);
        await shapeChanged();
        await waitFor(() => expect(cells()).toHaveLength(4));
        await click(byLabel('Record view'));
        await click(findAll('[aria-label="Show full value"]')[2]!);
        expect(editor().value).toBe('b\ntext');

        shapeOf(['id', 'b', 'c']);
        await shapeChanged();
        await waitFor(() => expect(cells()).toHaveLength(3));
        expect(findAll(`${FIELDS} textarea`).map((area) => (area as HTMLTextAreaElement).value)).toEqual(['b\ntext']);
    });

    describe('that could not be replaced', () => {
        test('takes no edits after a submit, since its keys may name other records by now', async () => {
            await edit('1', '3');
            await edit('2', '1');
            fail('rows', 'The server went away.');
            await submit();
            await waitFor(() => expect(text()).toContain('The server went away.'));

            await doubleClick(cellWith('Ada'));
            expect(findAll('[role=grid] input')).toEqual([]);
            await click(byLabel('Add row'));
            expect(findAll('button').some((button) => button.textContent!.startsWith('Submit'))).toBe(false);

            recorded.respond('rows', () => pageOf([[1, 'Linus']]));
            await click(byText('button', 'Try again'));
            await waitFor(() => expect(cells()).toEqual(['1', 'Linus']));
            await edit('Linus', 'Linus T.');
            await submit();
            await waitFor(() => expect(applied()).toHaveLength(2));
            expect(applied()[1]).toEqual([{ kind: 'update', key: { id: 1 }, values: { name: 'Linus T.' } }]);
        });

        test('keeps its own structure and takes no edits when the rows of a new shape fail', async () => {
            recorded.respond('structure', () => structureOf({ primaryKey: ['name'], rowKey: ['name'] }));
            fail('rows', 'The rows failed.');
            await shapeChanged();
            await waitFor(() => expect(text()).toContain('The rows failed.'));

            await doubleClick(cellWith('Ada'));
            expect(findAll('[role=grid] input')).toEqual([]);
            expect(text()).toContain('Order totals changed this table.');
        });

        test('waits for a new shape before it says it is up to date, and says so when that fails', async () => {
            const release = hold('structure');
            fail('structure', 'The shape failed.');
            recorded.respond('rows', () => pageOf([[7, 'New']]));
            await shapeChanged();
            await click(byLabel('Add row'));
            expect(cells()).toEqual(['1', 'Ada', '2', 'Linus']);

            await release();
            await waitFor(() => expect(text()).toContain('The shape failed.'));
            expect(text()).toContain('Order totals changed this table.');
            expect(cells()).toEqual(['1', 'Ada', '2', 'Linus']);
        });
    });

    test('closes a menu that was opened on a row of the page before it', async () => {
        await contextMenu(findAll('[role=gridcell]')[1]!);
        expect(byText('[role=menuitem]', /^Delete row/)).toBeDefined();
        recorded.respond('rows', () =>
            pageOf([
                [2, 'Linus'],
                [1, 'Ada']
            ])
        );
        await shapeChanged();
        await waitFor(() => expect(cells()[0]).toBe('2'));

        expect(findAll('[role=menuitem]')).toEqual([]);
    });

    test.each(['grid', 'record view'])('gives a cell opened in the %s only the value it asked for itself', async (where) => {
        const cut = { kind: 'longText' as const, preview: 'cut', length: 6 };
        recorded.respond('cell', ({ column, key }) => ({ value: `${column}-${String(key.id)}` }));
        await showRows(pageOf([[1, cut]]));

        if (where === 'record view') {
            await click(byLabel('Record view'));
        }

        const input = (column: string): HTMLInputElement =>
            find(`${where === 'grid' ? '[role=grid]' : FIELDS} input[aria-label="${column}"]`) as HTMLInputElement;
        const start = (column: string): Promise<void> => (where === 'grid' ? doubleClick(findAll('[role=gridcell]')[1]!) : focus(input(column)));

        const first = hold('cell');
        await start('name');
        await focus(byLabel('Refresh'));
        await showRows(pageOf([[2, cut]], 'address'));
        const second = hold('cell');
        await start('address');

        await first();
        expect(findAll('input').map((field) => (field as HTMLInputElement).value)).not.toContain('name-1');
        await second();
        await waitFor(() => expect(input('address').value).toBe('address-2'));
    });

    describe('while its edits are submitted', () => {
        test('offers no discard once they are sent', async () => {
            await edit('Ada', 'Ada L.');
            const release = hold('apply');
            await submit();
            const reads = recorded.of('rows').length;
            await refresh();

            expect(findAll('[role=dialog]')).toEqual([]);
            await release();
            await waitFor(() => expect(recorded.of('rows')).toHaveLength(reads + 1));
        });

        test('stops the check when a person asks to discard them, also when they do not in the end', async () => {
            await edit('Ada', 'Ada L.');
            await rowsChanged();
            recorded.respond('cell', () => ({ value: 'Ada' }));
            const release = hold('cell');
            await submit();
            await refresh();
            await release();

            expect(applied()).toEqual([]);
            await click(byText('[role=dialog] button', 'Cancel'));
            expect(cellWith('Ada L.')).toBeDefined();
        });

        test.each([
            ['Discard and reload', ['7', 'Zoe'], 'Zoe'],
            ['Cancel', ['1', 'mine', '2', 'Linus'], 'Linus']
        ])('takes edits again at once after %s, while the check is still under way', async (answer, shown, next) => {
            await edit('Ada', 'mine');
            await rowsChanged();
            recorded.respond('cell', () => ({ value: 'Ada' }));
            const release = hold('cell');
            await submit();
            recorded.respond('rows', () => pageOf([[7, 'Zoe']]));
            await refresh();
            await click(byText('[role=dialog] button', answer));
            await waitFor(() => expect(cells()).toEqual(shown));
            await edit(next, 'later');
            expect(cellWith('later')).toBeDefined();

            await release();
            expect(applied()).toEqual([]);
            expect(cellWith('later')).toBeDefined();
            expect(findAll('[role=alert]')).toEqual([]);
        });

        test('goes by a NULL like by any other value', async () => {
            await showRows(pageOf([[1, null]]));
            await doubleClick(findAll('[role=gridcell]')[1]!);
            await type(find('[role=grid] input') as HTMLInputElement, 'mine');
            await press(find('[role=grid] input'), 'Enter');
            await rowsChanged();
            recorded.respond('cell', () => ({ value: null }));
            await submit();
            await waitFor(() => expect(applied()).toEqual([[{ kind: 'update', key: { id: 1 }, values: { name: 'mine' } }]]));
        });

        test('checks again when something changed during the check', async () => {
            await edit('Ada', 'Ada L.');
            await rowsChanged();
            recorded.respond('cell', () => ({ value: 'Ada' }));
            const release = hold('cell');
            await submit();
            recorded.respond('cell', () => ({ value: 'Theirs' }));
            await rowsChanged();
            await release();

            await waitFor(() => expect(text()).toContain("changed in the meantime: name = 'Theirs'."));
            expect(applied()).toEqual([]);
        });
    });

    test('names three columns of a conflict and compares them all', async () => {
        const names = ['street', 'zip', 'city', 'country', 'phone'];
        const columns = [customers.columns[0]!, ...names.map((name) => ({ ...customers.columns[1]!, name }))];
        recorded.respond('structure', () => structureOf({ columns }));
        await showRows({ ...pageOf([[1, ...names]]), columns: columns.map(({ name, type, kind }) => ({ name, type, kind })) });

        for (const name of names) {
            await edit(name, `my ${name}`);
        }

        recorded.respond('cell', ({ column }) => ({ value: `their ${column}` }));
        await rowsChanged();
        await submit();
        await waitFor(() =>
            expect(text()).toContain("changed in the meantime: street = 'their street', zip = 'their zip', city = 'their city', 2 more columns.")
        );

        await click(byText('button', 'Compare'));
        expect(findAll('[role=dialog] h3').map((heading) => heading.textContent)).toEqual(names);
    });

    test('is saved without a question when somebody else set the boolean to the same value', async () => {
        const columns = [customers.columns[0]!, { ...customers.columns[1]!, name: 'active', kind: 'boolean' as const, type: 'BOOLEAN' }];
        recorded.respond('structure', () => structureOf({ columns }));
        await showRows({ ...pageOf([[1, 0]]), columns: columns.map(({ name, type, kind }) => ({ name, type, kind })) });
        await edit('0', 'true');
        recorded.respond('cell', () => ({ value: 1 }));
        await rowsChanged();
        await submit();
        await waitFor(() => expect(applied()).toEqual([[{ kind: 'update', key: { id: 1 }, values: { active: true } }]]));
    });

    test('draws NULL apart from a text that reads the same when two values are compared', async () => {
        const columns = [customers.columns[0]!, { ...customers.columns[1]!, nullable: true }];
        recorded.respond('structure', () => structureOf({ columns }));
        await showRows(pageOf([[1, 'x'.repeat(100)]]));
        await contextMenu(findAll('[role=gridcell]')[1]!);
        await click(byText('[role=menuitem]', /^Set NULL/));
        recorded.respond('cell', () => ({ value: `NULL${'y'.repeat(100)}` }));
        await rowsChanged();
        await submit();
        await click(await waitFor(() => byText('button', 'Compare')));

        const side = (name: string): HTMLElement => find(`[role=dialog] [aria-label="name, ${name}"]`);
        expect(side('Mine').textContent).toBe('NULL');
        expect(side('Mine').querySelector('.text-text-faint')).not.toBeNull();
        expect(side('Theirs').querySelector('.text-text-faint')).toBeNull();
    });

    describe('with a preview of a value', () => {
        const cut = pageOf([[1, { kind: 'longText', preview: 'cut', length: 5 }]]);

        test('asks about an edit that never read the whole of it, once something changed', async () => {
            recorded.respond('structure', () => structureOf({ columns: customers.columns.map((column) => ({ ...column, nullable: true })) }));
            await showRows(cut);
            await contextMenu(findAll('[role=gridcell]')[1]!);
            await click(byText('[role=menuitem]', /^Set NULL/));
            await rowsChanged();
            recorded.respond('cell', () => ({ value: 'cut-A' }));

            await submit();
            await waitFor(() => expect(text()).toContain("changed in the meantime: name = 'cut-A'."));
            expect(applied()).toEqual([]);
        });

        describe.each([
            ['the grid', '[role=grid] input', () => doubleClick(findAll('[role=gridcell]')[1]!)],
            [
                'the record view',
                `${FIELDS} input[aria-label="name"]`,
                async () => {
                    await click(byLabel('Record view'));
                    await focus(byLabel('name'));
                }
            ]
        ])('edited in %s', (_, field, open) => {
            const editPreview = async (): Promise<void> => {
                await showRows(pageOf([[1, { kind: 'longText', preview: 'long', length: 6 }]]));
                recorded.respond('cell', () => ({ value: 'long A' }));
                await open();
                await waitFor(() => expect((find(field) as HTMLInputElement).value).toBe('long A'));
                await type(find(field) as HTMLInputElement, 'mine');
                await press(find(field), 'Enter');
                await rowsChanged();
            };

            test('is saved when the whole of it is still what the edit started from', async () => {
                await editPreview();
                await submit();
                await waitFor(() => expect(applied()).toHaveLength(1));
            });

            test('is asked about when the rest of it changed', async () => {
                await editPreview();
                recorded.respond('cell', () => ({ value: 'long B' }));
                await submit();
                await waitFor(() => expect(byText('button', 'Keep mine')).toBeDefined());
                expect(applied()).toEqual([]);
            });
        });

        test('is no edit any more once the whole of it is back', async () => {
            await showRows(cut);
            recorded.respond('cell', () => ({ value: 'cut-A' }));
            await openField();
            await type(editor(), 'mine\nstill');
            await apply();
            expect(byText('button', /^Submit/)).toBeDefined();
            await type(editor(), 'cut-A');
            await apply();
            expect(findAll('button').some((button) => button.textContent!.startsWith('Submit'))).toBe(false);
        });

        test('goes along whole with a copy of its row, or there is no copy', async () => {
            await showRows(cut);
            const duplicate = async (): Promise<void> => {
                await contextMenu(findAll('[role=gridcell]')[1]!);
                await click(byText('[role=menuitem]', /^Duplicate row/));
            };

            recorded.respond('cell', () => {
                throw new Error('The value failed.');
            });
            await duplicate();
            await waitFor(() => expect(text()).toContain('The value failed.'));
            expect(cells()).toHaveLength(2);

            recorded.respond('cell', () => ({ value: 'cut-A' }));
            await duplicate();
            await waitFor(() => expect(cells()).toHaveLength(4));
            await submit();
            expect(applied()).toEqual([[{ kind: 'insert', values: expect.objectContaining({ name: 'cut-A' }) }]]);
        });

        test('can be compared from where the two part when it is too long for the message', async () => {
            const long = 'x'.repeat(1500);
            await showRows(cut);
            recorded.respond('cell', () => ({ value: `${long}original` }));
            await openField();
            await type(editor(), `${long}mine`);
            await apply();
            await rowsChanged();
            recorded.respond('cell', () => ({ value: `${long}outside` }));
            await submit();
            await click(await waitFor(() => byText('button', 'Compare')));

            const shown = (side: string): string => find(`[role=dialog] [aria-label="name, ${side}"]`).textContent!;
            expect(shown('Theirs')).toBe(`…${'x'.repeat(200)}outside`);
            expect(shown('Mine')).toBe(`…${'x'.repeat(200)}mine`);
        });

        test('is cut between two characters, never in one', async () => {
            const start = `${'x'.repeat(5)}😀${'y'.repeat(199)}`;
            await showRows(cut);
            recorded.respond('cell', () => ({ value: `${start}original` }));
            await openField();
            await type(editor(), `${start}${'z'.repeat(99_798)}😀end`);
            await apply();
            await rowsChanged();
            recorded.respond('cell', () => ({ value: `${start}outside` }));
            await submit();
            await click(await waitFor(() => byText('button', 'Compare')));

            const shown = (side: string): string => find(`[role=dialog] [aria-label="name, ${side}"]`).textContent!;
            expect(shown('Theirs')).toBe(`…😀${'y'.repeat(199)}outside`);
            expect(shown('Mine')).toBe(`…😀${'y'.repeat(199)}${'z'.repeat(99_798)}…`);
        });

        test('can be compared to its end, also when only the edit is long', async () => {
            await showRows(cut);
            recorded.respond('cell', () => ({ value: 'original' }));
            await openField();
            await type(editor(), `mine${'x'.repeat(150_000)}end`);
            await apply();
            await rowsChanged();
            recorded.respond('cell', () => ({ value: 'theirs' }));
            await submit();
            await click(await waitFor(() => byText('button', 'Compare')));

            const mine = (): string => find('[role=dialog] [aria-label="name, Mine"]').textContent!;
            expect(mine()).toHaveLength(100_001);
            await click(byText('[role=dialog] button', 'Show more'));
            expect(mine()).toEndWith('end');
            expect(findAll('[role=dialog] button').some((button) => button.textContent === 'Show more')).toBe(false);
        });

        test('counts as one edit with what was typed in it after it was applied', async () => {
            await showRows(cut);
            recorded.respond('cell', () => ({ value: 'cut-A' }));
            await openField();
            await type(editor(), 'mine\nstill');
            await apply();
            await type(editor(), 'mine\nand more');
            await refresh();
            expect(find('[role=dialog]').textContent).toContain('Discard your edit?');
        });

        test('takes no other read of it for the value an edit started from', async () => {
            recorded.respond('structure', () => structureOf({ columns: customers.columns.map((column) => ({ ...column, nullable: true })) }));
            await showRows(pageOf([[1, { kind: 'longText', preview: 'long', length: 6 }]]));
            const cell = findAll('[role=gridcell]')[1]!;
            await capture(cell);
            await contextMenu(cell);
            await click(byText('[role=menuitem]', /^Set NULL/));
            await rowsChanged();
            recorded.respond('cell', () => ({ value: 'long B' }));
            expect((await captured!.text('tsv')).text).toBe('long B');
            await submit();
            await waitFor(() => expect(byText('button', 'Keep mine')).toBeDefined());
            expect(applied()).toEqual([]);
        });

        test('reads it again after an edit of it is reverted', async () => {
            await showRows(cut);
            recorded.respond('cell', () => ({ value: 'cut-A' }));
            await openField();
            await type(editor(), 'first\nedit');
            await apply();
            recorded.respond('cell', () => ({ value: 'cut-B' }));
            await revertAll();

            await waitFor(() => expect(editor().value).toBe('cut-B'));
        });
    });

    test.each([
        ['NULL', null],
        ['DEFAULT', { kind: 'default' }]
    ])('shows an applied %s in the opened field, not what the server still holds', async (name, value) => {
        const columns = [customers.columns[0]!, { ...customers.columns[1]!, kind: 'binary' as const, type: 'BLOB', nullable: true }];
        recorded.respond('structure', () => structureOf({ columns }));
        await showRows(pageOf([[1, { kind: 'binary', hex: 'abcd', length: 2 }]], 'name', 'binary'));
        await openField();
        await click(findAll('[aria-label="More actions"]').at(-1)!);
        await click(byText('[role=menuitem]', `Set ${name}`));
        await apply();

        expect(editor().value).toBe('');
        expect(editor().placeholder).toBe(name);
        expect(recorded.of('cell')).toEqual([]);
        await submit();
        await waitFor(() => expect(applied()).toEqual([[{ kind: 'update', key: { id: 1 }, values: { name: value } }]] as never));
    });

    test('is saved after the same bytes were applied in another spelling', async () => {
        const columns = [customers.columns[0]!, { ...customers.columns[1]!, kind: 'binary' as const, type: 'BLOB' }];
        recorded.respond('structure', () => structureOf({ columns }));
        await showRows(pageOf([[1, { kind: 'binary', hex: 'abcd', length: 2 }]], 'name', 'binary'));
        await edit('1', '9');
        await openField();
        await type(editor(), 'AB CD');
        await apply();
        expect(editor().value).toBe('abcd');
        await submit();
        await waitFor(() => expect(applied()).toEqual([[{ kind: 'update', key: { id: 1 }, values: { id: 9 } }]]));
    });

    describe('with a draft in an opened field', () => {
        const long = pageOf([
            [1, 'one\ntwo'],
            [2, 'one\ntwo']
        ]);

        beforeEach(async () => {
            await showRows(long);
            await openField();
            await type(editor(), 'mine\nstill');
        });

        const kept = (): void => {
            expect(editor().value).toBe('mine\nstill');
            expect(text()).toContain(UNAPPLIED);
        };

        test.each([
            ['the next row', () => click(byLabel('Next row'))],
            ['a collapse', () => click(byLabel('Hide full value'))],
            ['closing the record view', () => click(byLabel('Close record view'))],
            ['the button of the record view', () => click(byLabel('Record view'))]
        ])('stays on screen for %s', async (_, act) => {
            await act();
            kept();
        });

        test('stays on its row while the focus of the grid goes to another', async () => {
            await perform(() => findAll('[role=gridcell]')[3]!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })));
            expect(editor().value).toBe('mine\nstill');

            await apply();
            expect(cells()[1]).toContain('mine');
        });

        test('stays when its cell is edited in the grid, and other cells still can be', async () => {
            await doubleClick(findAll('[role=gridcell]')[1]!);
            await type(find('[role=grid] input') as HTMLInputElement, 'replaced');
            await press(find('[role=grid] input'), 'Enter');
            kept();

            await edit('2', '9');
            expect(cellWith('9')).toBeDefined();
        });

        test('stays when its row is deleted, or everything is reverted', async () => {
            await click(findAll('[role=rowheader]')[0]!);
            await press(find('[role=grid]'), 'Delete');
            kept();
            expect(editor().readOnly).toBe(false);

            await edit('2', '9');
            await revertAll();
            kept();
            expect(cellWith('9')).toBeDefined();
        });

        test('stays when NULL or DEFAULT is picked in the menu of its own field', async () => {
            await click(findAll(`${FIELDS} button[aria-label="More actions"]`)[0]!);
            await click(byText('[role=menuitem]', 'Set DEFAULT'));
            expect(editor().value).toBe('mine\nstill');
        });

        test('keeps DEFAULT off in the menu around its field until it is reverted', async () => {
            await contextMenu(byLabel('Hide full value'));
            const item = (): string | null => byText('[role=menuitem]', 'Set DEFAULT').getAttribute('aria-disabled');
            expect(item()).toBe('true');

            await click(findAll(`${FIELDS} button`).find((button) => button.textContent === 'Revert')!);
            expect(item()).not.toBe('true');
        });

        test('lets go once it is reverted', async () => {
            await click(findAll(`${FIELDS} button`).find((button) => button.textContent === 'Revert')!);
            await click(byLabel('Next row'));
            await waitFor(() => expect(text()).toContain('Row 2'));
        });
    });
});
