import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { useState } from 'react';
import type { DatabaseFiles, DatabaseNotice } from '../actions.ts';
import type { Connection, DatabaseTransport } from '../client/types.ts';
import { DataGrid } from '../grid/DataGrid.tsx';
import type { GridColumn, GridRow } from '../grid/types.ts';
import type { DatabaseMethod, EditValue, Value } from '../protocol/index.ts';
import { StructureView } from '../structure/StructureView.tsx';
import type { Mounted, MountOptions, RecordedTransport } from '../testing/dom/harness.tsx';
import {
    MOD,
    byLabel,
    byText,
    clientOver,
    click,
    contextMenu,
    doubleClick,
    find,
    findAll,
    focus,
    mount,
    perform,
    press,
    recordTransport,
    type,
    waitFor
} from '../testing/dom/harness.tsx';
import { SHOP_PATH, shopDatabase } from '../testing/dom/shop.ts';
import { fakeDatabaseTransport } from '../testing/index.ts';
import { RecordView } from './RecordView.tsx';
import { TableView, type TableViewProps } from './TableView.tsx';

const connection: Connection = { id: 'one', name: 'Shop', config: { engine: 'sqlite', path: SHOP_PATH } };

describe('the views of a table in a DOM, when the schema changes', () => {
    let recorded: RecordedTransport;
    let client: ReturnType<typeof clientOver>;
    let mounted: Mounted;

    const notify = (change: { connectionId: string; schema?: string }): Promise<void> => perform(() => client.notifySchemaChange(change));

    beforeEach(() => {
        recorded = recordTransport(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));
        client = clientOver(recorded.transport);
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    describe('StructureView', () => {
        beforeEach(async () => {
            mounted = await mount(<StructureView connection={connection} schema="main" table="customers" />, { client });
            await waitFor(() => expect(findAll('[role=tab]')).toHaveLength(4));
        });

        test('loads the structure again for its connection and schema, and keeps it on screen meanwhile', async () => {
            expect(recorded.of('structure')).toHaveLength(1);
            await notify({ connectionId: 'one', schema: 'main' });
            expect(findAll('[role=tab]')).toHaveLength(4);
            await waitFor(() => expect(recorded.of('structure')).toHaveLength(2));
        });

        test('loads again for a change that names no schema', async () => {
            await notify({ connectionId: 'one' });
            await waitFor(() => expect(recorded.of('structure')).toHaveLength(2));
        });

        test('ignores a change of another connection or another schema', async () => {
            await notify({ connectionId: 'two', schema: 'main' });
            await notify({ connectionId: 'one', schema: 'other' });
            expect(recorded.of('structure')).toHaveLength(1);
        });
    });

    describe('TableView', () => {
        beforeEach(async () => {
            mounted = await mount(<TableView connection={connection} schema="main" table="customers" />, { client });
            await waitFor(() => expect(findAll('[role=gridcell]').length).toBeGreaterThan(0));
        });

        test('reads the structure and the page again, with no pending change', async () => {
            const structures = recorded.of('structure').length;
            const pages = recorded.of('rows').length;
            await notify({ connectionId: 'one', schema: 'main' });

            await waitFor(() => {
                expect(recorded.of('structure').length).toBeGreaterThan(structures);
                expect(recorded.of('rows').length).toBeGreaterThan(pages);
            });

            expect(findAll('[role=dialog]')).toEqual([]);
            expect(document.body.textContent).not.toContain('The table changed');
        });

        test('keeps the pending changes and offers a reload that asks before it discards them', async () => {
            await click(byLabel('Add row'));
            const rowsBefore = recorded.of('rows').length;
            await notify({ connectionId: 'one', schema: 'main' });

            expect(document.body.textContent).toContain('The table changed. Reload to see it.');
            expect(recorded.of('rows')).toHaveLength(rowsBefore);

            await click(byText('button', 'Reload'));
            expect(find('[role=dialog]').textContent).toContain('Discard your edit?');
            expect(recorded.of('rows')).toHaveLength(rowsBefore);

            await click(byText('[role=dialog] button', 'Discard and reload'));
            await waitFor(() => expect(recorded.of('rows').length).toBeGreaterThan(rowsBefore));
            expect(document.body.textContent).not.toContain('The table changed');
        });

        test('drops the pending changes when its connection points at another database', async () => {
            await click(byLabel('Add row'));
            const inserted = findAll('[role=row]').length;
            const other: Connection = { ...connection, config: { engine: 'sqlite', path: SHOP_PATH, create: true } };
            await mounted.rerender(<TableView connection={other} schema="main" table="customers" />);
            await waitFor(() => expect(findAll('[role=row]')).toHaveLength(inserted - 1));
        });

        test('ignores a change of another schema', async () => {
            const pages = recorded.of('rows').length;
            await notify({ connectionId: 'one', schema: 'other' });
            expect(recorded.of('rows')).toHaveLength(pages);
        });

        test('filters on the selected cells of a column with IN', async () => {
            const grid = find('[role=grid]');
            await focus(grid);
            await press(grid, 'ArrowDown');
            await press(grid, 'ArrowDown', { shiftKey: true });
            await contextMenu(findAll('[role=gridcell]')[2]!);

            expect(byText('[role=menuitem]', 'Filter on id IN (1, 2)')).toBeDefined();
            expect(byText('[role=menuitem]', 'Exclude id NOT IN (1, 2)')).toBeDefined();
        });
    });
});

describe('a page of a table the byte limit cut short', () => {
    let recorded: RecordedTransport;
    let client: ReturnType<typeof clientOver>;
    let mounted: Mounted;

    beforeEach(async () => {
        recorded = recordTransport(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));

        recorded.respond('rows', ({ offset }) => ({
            columns: [{ name: 'id', type: 'INTEGER', kind: 'integer' }],
            rows: [[offset + 1], [offset + 2]],
            hasMore: true,
            elapsedMs: 0
        }));

        client = clientOver(recorded.transport);
        mounted = await mount(<TableView connection={connection} schema="main" table="customers" />, { client });
        await waitFor(() => expect(findAll('[role=gridcell]').length).toBeGreaterThan(0));
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('goes back from the page on screen, past one that never loaded', async () => {
        const offsets = (): number[] => recorded.of('rows').map((request) => request.params.offset);

        const rowsAt = (offset: number) => ({
            columns: [{ name: 'id', type: 'INTEGER', kind: 'integer' as const }],
            rows: [[offset + 1], [offset + 2]],
            hasMore: true,
            elapsedMs: 0
        });

        const go = async (label: string): Promise<void> => {
            const before = offsets().length;
            await click(byLabel(label));
            await waitFor(() => expect(offsets()).toHaveLength(before + 1));
        };

        const failAt = (failing: number | null): void =>
            recorded.respond('rows', ({ offset }) => {
                if (offset === failing) {
                    throw new Error('The page failed.');
                }

                return rowsAt(offset);
            });

        await go('Next page');
        failAt(4);
        await go('Next page');
        await go('Previous page');
        expect(offsets()).toEqual([0, 2, 4, 0]);

        failAt(null);
        await go('Next page');
        await go('Next page');
        failAt(2);
        await go('Previous page');
        failAt(null);
        await go('Previous page');
        expect(offsets().slice(4)).toEqual([2, 4, 2, 2]);
    });

    test.each([
        ['First page', 0],
        ['Last page', 500]
    ])('still knows the way back after a jump to the %s that failed', async (label, target) => {
        const offsets = (): number[] => recorded.of('rows').map((request) => request.params.offset);

        for (const loaded of [2, 4]) {
            await click(byLabel('Next page'));
            await waitFor(() => expect(offsets().at(-1)).toBe(loaded));
        }

        recorded.respond('count', () => ({ count: 1000 }));

        recorded.respond('rows', () => {
            throw new Error('The page failed.');
        });

        await click(byLabel('More actions'));
        await click(byText('[role=menuitem]', new RegExp(`^${label}`)));
        await waitFor(() => expect(offsets().at(-1)).toBe(target));
        await click(byLabel('Previous page'));
        await waitFor(() => expect(offsets()).toEqual([0, 2, 4, target, 2]));
    });

    test('goes on after the rows that came, not a whole page further', async () => {
        await click(byLabel('Next page'));
        await waitFor(() => expect(recorded.of('rows').map((request) => request.params.offset)).toEqual([0, 2]));
    });

    test('goes back to where the page before it started', async () => {
        const offsets = (): number[] => recorded.of('rows').map((request) => request.params.offset);

        for (const label of ['Next page', 'Next page', 'Previous page', 'Previous page']) {
            const before = offsets().length;
            await click(byLabel(label));
            await waitFor(() => expect(offsets()).toHaveLength(before + 1));
        }

        expect(offsets()).toEqual([0, 2, 4, 2, 0]);
        expect((byLabel('Previous page') as HTMLButtonElement).disabled).toBe(true);
    });
});

describe('the record view beside a table', () => {
    let client: ReturnType<typeof clientOver>;
    let mounted: Mounted;

    const fields = (): HTMLElement => find('[role=group][aria-label="Fields of customers"]');

    const field = (name: string): HTMLInputElement => fields().querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;

    beforeEach(async () => {
        client = clientOver(recordTransport(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } })).transport);
        mounted = await mount(<TableView connection={connection} schema="main" table="customers" />, { client });
        await waitFor(() => expect(findAll('[role=gridcell]').length).toBeGreaterThan(0));
        await click(byLabel('Record view'));
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('opens beside the grid on the first row, and closes again', async () => {
        expect(findAll('[role=grid]')).toHaveLength(1);
        expect(field('name').value).toBe('Ada');
        await click(byLabel('Close record view'));
        expect(findAll('[role=group][aria-label="Fields of customers"]')).toEqual([]);
    });

    test("follows the grid's focus, and marks the field of the focused column", async () => {
        const linus = findAll('[role=gridcell]').find((cell) => cell.textContent === 'Linus')!;
        await perform(() => linus.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })));
        await waitFor(() => expect(field('name').value).toBe('Linus'));
        const marked = fields().querySelectorAll('[data-focused]');
        expect(marked).toHaveLength(1);
        expect(marked[0]!.textContent).toContain('name');
    });

    test('moves to the next row and back with its buttons', async () => {
        await click(byLabel('Next row'));
        await waitFor(() => expect(field('name').value).toBe('Linus'));
        await click(byLabel('Previous row'));
        await waitFor(() => expect(field('name').value).toBe('Ada'));
    });

    test('edits a field into the pending changes of the grid', async () => {
        const input = field('name');
        await focus(input);
        await type(input, 'Augusta');
        await press(input, 'Enter');
        await waitFor(() => expect(byText('button', /Submit/).textContent).toContain('1'));
        expect(findAll('[role=gridcell]').some((cell) => cell.textContent === 'Augusta')).toBe(true);
    });
});

describe('the notices of a TableView', () => {
    let client: ReturnType<typeof clientOver>;
    let mounted: Mounted;
    const files: DatabaseFiles = { save: () => Promise.resolve('/tmp/customers.csv'), open: () => Promise.resolve(null) };

    beforeEach(() => {
        client = clientOver(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('hand a failed export to the app, and leave the strip over the table empty', async () => {
        const notices: DatabaseNotice[] = [];
        mounted = await mount(<TableView connection={connection} schema="main" table="customers" />, { client, notices, files });
        await waitFor(() => expect(findAll('[role=gridcell]').length).toBeGreaterThan(0));
        await click(byLabel('More actions'));
        await click(byText('[role=menuitem]', 'Export'));
        await click(byText('[role=menuitem]', /CSV/));
        await waitFor(() => expect(notices).toHaveLength(1));

        expect(notices[0]).toEqual({ tone: 'error', title: 'Could not export', description: 'The fake database has no files to export to.' });
        expect(document.body.textContent).not.toContain('The fake database has no files to export to.');
    });
});

/* Keeps the requests of one method waiting until `release`, as a slow server does. */
function holdMethod(inner: DatabaseTransport, method: DatabaseMethod): { readonly transport: DatabaseTransport; release(): Promise<void> } {
    const gate = Promise.withResolvers<void>();

    return {
        transport: async (request) => {
            if (request.method === method) {
                await gate.promise;
            }

            return inner(request);
        },
        release: () => perform(gate.resolve)
    };
}

describe('the pending changes and the selection of a TableView', () => {
    let recorded: RecordedTransport;
    let client: ReturnType<typeof clientOver>;
    let mounted: Mounted;

    const cellWith = (text: string): HTMLElement => findAll('[role=gridcell]').find((cell) => cell.textContent === text)!;

    const show = async (transport: DatabaseTransport, extra: Partial<TableViewProps> = {}, options: Partial<MountOptions> = {}): Promise<void> => {
        client = clientOver(transport);
        mounted = await mount(<TableView connection={connection} schema="main" table="customers" {...extra} />, { client, ...options });
        await waitFor(() => expect(cellWith('person 1')).toBeDefined());
    };

    const startEdit = async (from: string, to: string): Promise<HTMLInputElement> => {
        await doubleClick(cellWith(from));
        const input = find('[role=gridcell] input') as HTMLInputElement;
        await type(input, to);

        return input;
    };

    const edit = async (from: string, to: string): Promise<void> => {
        await press(await startEdit(from, to), 'Enter');
    };

    const pickFromMore = async (item: string | RegExp): Promise<void> => {
        await click(byLabel('More actions'));
        await click(byText('[role=menuitem]', item));
    };

    beforeEach(() => {
        recorded = recordTransport(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));

        recorded.respond('rows', ({ offset }) => ({
            columns: [
                { name: 'id', type: 'INTEGER', kind: 'integer' },
                { name: 'name', type: 'TEXT', kind: 'text' }
            ],
            rows: [1, 2, 3].map((row) => [offset + row, `person ${offset + row}`]),
            hasMore: true,
            elapsedMs: 0
        }));

        recorded.respond('count', () => ({ count: 1003 }));
        recorded.respond('apply', ({ changes }) => ({ affected: changes.length }));
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('ask before the last page replaces an edit made while the rows were counted', async () => {
        const count = holdMethod(recorded.transport, 'count');
        await show(count.transport);
        await pickFromMore(/^Last page/);
        await edit('person 1', 'Ada');
        await count.release();

        expect(find('[role=dialog]').textContent).toContain('Discard your edit?');
        expect(recorded.of('rows').map((request) => request.params.offset)).toEqual([0]);

        await click(byText('[role=dialog] button', 'Discard changes'));
        await waitFor(() => expect(cellWith('person 1001')).toBeDefined());
        expect(findAll('button').some((button) => button.textContent!.startsWith('Submit'))).toBe(false);
    });

    test('go to the last page of a new count when the table changed while the dialog asked about them', async () => {
        await show(recorded.transport);
        await edit('person 1', 'Ada');
        await pickFromMore(/^Last page/);
        recorded.respond('count', () => ({ count: 2003 }));
        await perform(() => client.notifyRowsChange({ connectionId: 'one', schema: 'main', table: 'customers' }));
        await click(byText('[role=dialog] button', 'Discard changes'));

        await waitFor(() => expect(cellWith('person 2001')).toBeDefined());
        expect(recorded.of('rows').map((request) => request.params.offset)).toEqual([0, 2000]);
    });

    test('stay while a person types in a cell, and leave the jump to a last page that was still being counted', async () => {
        const count = holdMethod(recorded.transport, 'count');
        await show(count.transport);
        await pickFromMore(/^Last page/);
        await startEdit('person 1', 'Ada');
        await count.release();

        expect((find('[role=gridcell] input') as HTMLInputElement).value).toBe('Ada');
        expect(recorded.of('rows').map((request) => request.params.offset)).toEqual([0]);
    });

    test('stay while a person types in a cell as an import finishes, and offer a reload', async () => {
        recorded.respond('sample', () => ({ columns: ['name'], rows: [['Ada']] }));
        recorded.respond('import', () => ({ rows: 1, elapsedMs: 0 }));
        const imported = holdMethod(recorded.transport, 'import');
        await show(imported.transport, {}, { files: { save: () => Promise.resolve(null), open: () => Promise.resolve('/tmp/people.csv') } });

        await pickFromMore('Import from file');
        await click(await waitFor(() => byText('[role=dialog] button', 'Import')));
        await startEdit('person 1', 'Ada');
        await imported.release();

        await waitFor(() => expect(document.body.textContent).toContain('The table changed. Reload to see it.'));
        expect((find('[role=gridcell] input') as HTMLInputElement).value).toBe('Ada');
    });

    test('take no edits and no new rows while a submit runs', async () => {
        const apply = holdMethod(recorded.transport, 'apply');
        await show(apply.transport);
        await edit('person 1', 'Ada');
        await click(byText('button', /^Submit/));

        await doubleClick(cellWith('person 2'));
        expect(findAll('[role=gridcell] input')).toEqual([]);
        await click(byLabel('Add row'));
        expect(findAll('[role=row]')).toHaveLength(4);

        await apply.release();
        await waitFor(() => expect(recorded.of('rows')).toHaveLength(2));
        expect(recorded.of('apply').map((request) => request.params.changes)).toEqual([[{ kind: 'update', key: { id: 1 }, values: { name: 'Ada' } }]]);
        await waitFor(() => expect(find('[role=grid]').parentElement!.closest('[aria-busy]')!.getAttribute('aria-busy')).toBe('false'));
        await edit('person 2', 'Grace');
        expect(cellWith('Grace')).toBeDefined();
    });

    test('leave Import off while a submit runs', async () => {
        const apply = holdMethod(recorded.transport, 'apply');
        await show(apply.transport, {}, { files: { open: async () => null, save: async () => null } });
        await edit('person 1', 'Ada');
        await click(byText('button', /^Submit/));
        await click(byLabel('More actions'));
        const importItem = (): string | null => byText('[role=menuitem]', 'Import from file').getAttribute('aria-disabled');
        expect(importItem()).toBe('true');

        await apply.release();
        await waitFor(() => expect(importItem()).not.toBe('true'));
    });

    const selectedRows = (): HTMLElement[] => findAll('[role=row][aria-selected=true]');

    test('keep no selection once the page size replaces the page', async () => {
        await show(recorded.transport);
        await click(byLabel('Next page'));
        await waitFor(() => expect(cellWith('person 4')).toBeDefined());
        await click(findAll('[role=rowheader]')[1]!);
        expect(selectedRows()).toHaveLength(1);

        await pickFromMore('Rows per page');
        await click(byText('[role=menuitemradio]', '1,000 rows'));
        await waitFor(() => expect(cellWith('person 1')).toBeDefined());
        expect(selectedRows()).toEqual([]);
    });

    test('keep no selection once a refresh replaces the page', async () => {
        await show(recorded.transport);
        await click(findAll('[role=rowheader]')[1]!);
        expect(selectedRows()).toHaveLength(1);

        await click(byLabel('Refresh'));
        await waitFor(() => expect(recorded.of('rows')).toHaveLength(2));
        await waitFor(() => expect(selectedRows()).toEqual([]));
    });

    test('tell the app they are gone when the view starts over or closes', async () => {
        const reported: boolean[] = [];
        const onDirtyChange = (dirty: boolean): number => reported.push(dirty);
        await show(recorded.transport, { onDirtyChange });
        await click(byLabel('Add row'));
        expect(reported).toEqual([true]);

        await mounted.rerender(<TableView connection={connection} schema="main" table="customers" defaultWhere="id > 1" onDirtyChange={onDirtyChange} />);
        expect(reported).toEqual([true, false]);

        await waitFor(() => expect(cellWith('person 1')).toBeDefined());
        await click(byLabel('Add row'));
        await mounted.rerender(null);
        expect(reported).toEqual([true, false, true, false]);
    });

    test('keep their rows when an import finishes under them, and offer a reload', async () => {
        const picked = Promise.withResolvers<string | null>();
        recorded.respond('sample', () => ({ columns: ['name'], rows: [['Ada']] }));
        recorded.respond('import', () => ({ rows: 1, elapsedMs: 0 }));
        await show(recorded.transport, {}, { files: { save: () => Promise.resolve(null), open: () => picked.promise } });

        await pickFromMore('Import from file');
        await edit('person 1', 'Ada');
        await perform(() => picked.resolve('/tmp/people.csv'));
        await click(byText('[role=dialog] button', 'Import'));

        await waitFor(() => expect(document.body.textContent).toContain('The table changed. Reload to see it.'));
        expect(recorded.of('import')).toHaveLength(1);
        expect(recorded.of('rows')).toHaveLength(1);
        expect(cellWith('Ada')).toBeDefined();
    });
});

describe('exports and imports of a TableView', () => {
    let recorded: RecordedTransport;
    let client: ReturnType<typeof clientOver>;
    let mounted: Mounted;

    const show = async (transport: DatabaseTransport, files: DatabaseFiles, notices?: DatabaseNotice[]): Promise<void> => {
        client = clientOver(transport);
        mounted = await mount(<TableView connection={connection} schema="main" table="customers" />, { client, files, notices });
        await waitFor(() => expect(findAll('[role=gridcell]').length).toBeGreaterThan(0));
    };

    const exportAs = async (format: RegExp): Promise<void> => {
        await click(byLabel('More actions'));
        await click(byText('[role=menuitem]', 'Export'));
        await click(byText('[role=menuitem]', format));
    };

    beforeEach(() => {
        recorded = recordTransport(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));
        recorded.respond('export', () => ({ rows: 2, bytes: 10, elapsedMs: 0 }));
        recorded.respond('sample', () => ({ columns: ['name'], rows: [['Ada']] }));
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('run one export at a time, counted from the dialog that picks its file', async () => {
        const dialogs: ReturnType<typeof Promise.withResolvers<string | null>>[] = [];

        const save = (): Promise<string | null> => {
            const dialog = Promise.withResolvers<string | null>();
            dialogs.push(dialog);

            return dialog.promise;
        };

        await show(recorded.transport, { save, open: () => Promise.resolve(null) });
        await exportAs(/CSV/);
        await exportAs(/JSON/);
        expect(dialogs).toHaveLength(1);

        await perform(() => dialogs[0]!.resolve(null));
        await exportAs(/JSON/);
        await perform(() => dialogs[1]!.resolve('/tmp/customers.json'));
        await waitFor(() => expect(recorded.of('export').map((request) => request.params.format)).toEqual(['json']));
    });

    test('tell why the dialog that picks a file to import did not open', async () => {
        const notices: DatabaseNotice[] = [];
        await show(recorded.transport, { save: () => Promise.resolve(null), open: () => Promise.reject(new Error('no window')) }, notices);
        await click(byLabel('More actions'));
        await click(byText('[role=menuitem]', 'Import from file'));
        await waitFor(() => expect(notices).toEqual([{ tone: 'error', title: 'Could not read the file', description: 'no window' }]));
    });

    test('say nothing about a file whose reading ended because the view closed', async () => {
        const notices: DatabaseNotice[] = [];
        const sample = holdMethod(recorded.transport, 'sample');
        await show(sample.transport, { save: () => Promise.resolve(null), open: () => Promise.resolve('/tmp/people.csv') }, notices);
        await click(byLabel('More actions'));
        await click(byText('[role=menuitem]', 'Import from file'));

        await mounted.rerender(null);
        await sample.release();
        expect(notices).toEqual([]);
    });
});

describe('a field of the record view', () => {
    const columns: GridColumn[] = [
        { name: 'id', type: 'int', kind: 'integer' },
        { name: 'body', type: 'text', kind: 'text' },
        { name: 'status', type: "enum('draft','live')", kind: 'text' }
    ];

    const rowOf = (index: number): GridRow => ({
        key: `row:${index}`,
        number: index + 1,
        cells: [index, { kind: 'longText', preview: `cut ${index}`, length: 5000 }, { kind: 'default' }]
    });

    const rows = [rowOf(0), rowOf(1)];

    let mounted: Mounted;
    let client: ReturnType<typeof clientOver>;
    let commits: [string, number, EditValue][];
    let notices: DatabaseNotice[];
    let loads: Map<string, ReturnType<typeof Promise.withResolvers<Value | undefined>>>;

    function Record() {
        const [index, setIndex] = useState(0);

        return (
            <RecordView
                label="Fields"
                columns={columns}
                rows={rows}
                index={index}
                onIndexChange={setIndex}
                focusedColumn={null}
                editable
                onCommit={(rowKey, column, value) => commits.push([rowKey, column, value])}
                loadValue={(rowKey) => {
                    const load = Promise.withResolvers<Value | undefined>();
                    loads.set(rowKey, load);

                    return load.promise;
                }}
                onNotice={(notice) => notices.push(notice)}
                onClose={() => {}}
            />
        );
    }

    const body = (): HTMLInputElement => byLabel('body') as HTMLInputElement;

    const answer = (rowKey: string, value: Value | undefined): Promise<void> => perform(() => loads.get(rowKey)!.resolve(value));

    beforeEach(async () => {
        commits = [];
        notices = [];
        loads = new Map();
        client = clientOver(fakeDatabaseTransport({ databases: {} }));
        mounted = await mount(<Record />, { client });
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('starts the edit of the row it moves to, and ignores the value of the row it left', async () => {
        await focus(body());
        await press(body(), 'ArrowDown', MOD);
        expect([...loads.keys()]).toEqual(['row:0', 'row:1']);

        await answer('row:0', 'whole 0');
        expect(body().value).not.toBe('whole 0');
        await answer('row:1', 'whole 1');
        expect(body().value).toBe('whole 1');
        expect(body().readOnly).toBe(false);

        await type(body(), 'new 1');
        await press(body(), 'Enter');
        expect(commits).toEqual([['row:1', 1, 'new 1']]);
    });

    test('goes on taking text after Enter without a change and after Escape', async () => {
        await focus(body());
        await answer('row:0', 'whole 0');
        await press(body(), 'Enter');
        expect(body().readOnly).toBe(false);

        await type(body(), 'typed');
        await press(body(), 'Escape');
        expect(body().value).toBe('whole 0');
        expect(body().readOnly).toBe(false);
        expect(commits).toEqual([]);
    });

    test('shows DEFAULT for an enum that takes it, and sets NULL over it', async () => {
        expect(byLabel('status').textContent).toBe('DEFAULT');
        await click(byLabel('status'));
        await click(byText('[role=menuitem]', 'Set NULL'));
        expect(commits).toEqual([['row:0', 2, null]]);
    });

    describe('that is copied', () => {
        const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        let written: string[];

        const copy = async (): Promise<void> => {
            await contextMenu(byText('span', 'body'));
            await click(byText('[role=menuitem]', /^Copy/));
        };

        beforeEach(() => {
            written = [];

            Object.defineProperty(navigator, 'clipboard', {
                value: {
                    writeText: async (text: string) => {
                        written.push(text);
                    }
                },
                configurable: true
            });
        });

        afterEach(() => {
            if (original) {
                Object.defineProperty(navigator, 'clipboard', original);
            } else {
                Reflect.deleteProperty(navigator, 'clipboard');
            }
        });

        test('copies the whole value of a cut-off one', async () => {
            await copy();
            await answer('row:0', 'whole 0');
            expect(written).toEqual(['whole 0']);
            expect(notices).toEqual([]);
        });

        test('says so when the whole value cannot be had', async () => {
            await copy();
            await answer('row:0', undefined);
            expect(written).toEqual(['cut 0']);
            expect(notices.map((notice) => notice.title)).toEqual(['Copied a cut-off value']);
        });
    });
});

test('an enum cell of the grid sets NULL over its DEFAULT', async () => {
    const commits: EditValue[] = [];

    const mounted = await mount(
        <DataGrid
            label="Posts"
            columns={[{ name: 'status', type: "enum('draft','live')", kind: 'text' }]}
            rows={[{ key: 'new:1', number: null, cells: [{ kind: 'default' }], state: 'inserted' }]}
            editable
            onCommit={(_rowKey, _column, value) => commits.push(value)}
        />
    );

    await doubleClick(find('[role=gridcell]'));
    expect(byLabel('status').textContent).toBe('DEFAULT');
    await click(byText('[role=menuitem]', 'Set NULL'));
    expect(commits).toEqual([null]);
    await mounted.unmount();
});
