import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { Connection, RowsChange, SchemaChange } from '../client/types.ts';
import {
    byLabel,
    byText,
    click,
    contextMenu,
    clientOver,
    doubleClick,
    find,
    findAll,
    focus,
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
const here = { connectionId: 'one', schema: 'main', table: 'customers' };
const by = { name: 'Order totals' };

describe('a table that changes outside the view', () => {
    let recorded: RecordedTransport;
    let client: ReturnType<typeof clientOver>;
    let mounted: Mounted;
    /* Holds back every page that is asked for while it is set. */
    let held: Promise<void> | null = null;
    /* The same for every cell that is read again. */
    let heldCells: Promise<void> | null = null;

    const rowsChanged = (change: RowsChange = { ...here, by }): Promise<void> => perform(() => client.notifyRowsChange(change));
    const shapeChanged = (change: SchemaChange = { ...here, by }): Promise<void> => perform(() => client.notifySchemaChange(change));
    const page = (): string => document.body.textContent ?? '';
    const reads = (): number => recorded.of('rows').length;
    const cellWith = (text: string): HTMLElement => findAll('[role=gridcell]').find((cell) => cell.textContent === text)!;

    const edit = async (from: string, to: string): Promise<void> => {
        await doubleClick(cellWith(from));
        const field = find('[role=grid] input, [role=grid] textarea') as HTMLInputElement;
        await type(field, to);
        await press(field, 'Enter');
    };

    const submit = (): Promise<void> => click(findAll('button').find((button) => button.textContent!.startsWith('Submit'))!);

    beforeEach(async () => {
        setSystemTime(new Date(2026, 0, 5, 14, 2));
        recorded = recordTransport(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));
        client = clientOver(async (request) => {
            const answer = await recorded.transport(request);

            if (request.method === 'rows') {
                await held;
            } else if (request.method === 'cell') {
                await heldCells;
            }

            return answer;
        });
        mounted = await mount(<TableView connection={connection} schema="main" table="customers" />, { client });
        await waitFor(() => expect(findAll('[role=gridcell]').length).toBeGreaterThan(0));
    });

    afterEach(async () => {
        setSystemTime();
        held = null;
        heldCells = null;
        await mounted.unmount();
        await client.dispose();
    });

    test('says who changed the rows and loads them only when asked', async () => {
        const before = reads();
        await rowsChanged();

        expect(page()).toContain('Order totals changed rows here.');
        expect(reads()).toBe(before);

        await click(byText('button', 'Reload'));
        await waitFor(() => expect(reads()).toBe(before + 1));
        await waitFor(() => expect(page()).not.toContain('changed rows here'));
        expect(findAll('[role=dialog]')).toEqual([]);
    });

    test('counts changes that follow each other in one message, and names nobody once there are two', async () => {
        await rowsChanged();
        setSystemTime(new Date(2026, 0, 5, 14, 30));
        await rowsChanged();
        expect(page()).toMatch(/Order totals changed rows here 2 times since 0?2:02 PM\.|Order totals changed rows here 2 times since 14:02\./);

        await rowsChanged({ ...here, by: { name: 'Nightly import' } });
        expect(page()).toContain('The table changed. Reload to see it.');
        expect(page()).not.toContain('Order totals');
    });

    test.each([
        ['names nobody for two authors with the same name', { id: 'b', name: 'Order totals' }, 'The table changed.'],
        ['goes on naming one author under a new name', { id: 'a', name: 'Invoices' }, 'Invoices changed rows here 2 times']
    ])('%s', async (_, next, message) => {
        await rowsChanged({ ...here, by: { id: 'a', name: 'Order totals' } });
        await rowsChanged({ ...here, by: next });
        expect(page()).toContain(message);
    });

    test('keeps an edit made in the same moment as the shape changes', async () => {
        const before = reads();

        await perform(() => {
            byLabel('Add row').click();
            client.notifySchemaChange({ ...here, by });
        });

        expect(reads()).toBe(before);
        expect(page()).toContain('Order totals changed this table. Your edit is still here.');
    });

    test('calls no page updated that a person asked for with a new filter', async () => {
        let release = (): void => undefined;
        held = new Promise((resolve) => (release = resolve));
        await shapeChanged();
        recorded.respond('rows', () => ({ columns: [{ name: 'id', type: 'INTEGER', kind: 'integer' }], rows: [[7]], hasMore: false, elapsedMs: 0 }));
        const command = findAll('input')[0] as HTMLInputElement;
        await focus(command);
        await type(command, 'id > 6');
        await press(command, 'Enter');
        held = null;
        await perform(release);

        await waitFor(() => expect(cellWith('7')).toBeDefined());
        expect(find('footer').textContent).not.toContain('Updated by');
    });

    test('reads a page again that was still on its way, without a message', async () => {
        const before = reads();
        let release = (): void => undefined;
        held = new Promise((resolve) => (release = resolve));
        await click(byLabel('Refresh'));
        await rowsChanged();
        held = null;
        await perform(release);

        await waitFor(() => expect(reads()).toBe(before + 2));
        expect(page()).not.toContain('Order totals');
    });

    test('leaves a change of another table, schema or connection alone', async () => {
        const before = reads();
        await rowsChanged({ ...here, table: 'orders', by });
        await rowsChanged({ ...here, schema: 'other', by });
        await rowsChanged({ ...here, connectionId: 'two', by });
        await shapeChanged({ ...here, table: 'orders', by });

        expect(page()).not.toContain('Order totals');
        expect(reads()).toBe(before);
    });

    test('says a change without a table is one of the database', async () => {
        await rowsChanged({ connectionId: 'one', by });
        expect(page()).toContain('Order totals changed this database.');
    });

    test('opens what the author did from their name', async () => {
        let opened = 0;
        await rowsChanged({ ...here, by: { name: 'Order <b>totals</b>', open: () => void opened++ } });
        await click(byText('button', 'Order <b>totals</b>'));
        expect(opened).toBe(1);
    });

    test('shows a new shape at once without edits, and the status bar says whose it is', async () => {
        const before = reads();
        await shapeChanged();
        await waitFor(() => expect(reads()).toBe(before + 1));
        await waitFor(() => expect(find('footer').textContent).toContain('Updated by Order totals'));
        expect(page()).not.toContain('changed this table');

        await click(byLabel('Refresh'));
        await waitFor(() => expect(find('footer').textContent).not.toContain('Updated by'));
    });

    test('calls the page updated only once the new shape is there', async () => {
        recorded.respond('rows', () => {
            throw new Error('The rows failed.');
        });
        await shapeChanged();
        await waitFor(() => expect(page()).toContain('The rows failed.'));
        expect(page()).toContain('Order totals changed this table.');
        expect(find('footer').textContent).not.toContain('Updated by');

        // The page a person asks for next is theirs.
        recorded.respond('rows', () => ({ columns: [{ name: 'id', type: 'INTEGER', kind: 'integer' }], rows: [[7]], hasMore: false, elapsedMs: 0 }));
        const command = findAll('input')[0] as HTMLInputElement;
        await focus(command);
        await type(command, 'id > 6');
        await press(command, 'Enter');
        await waitFor(() => expect(cellWith('7')).toBeDefined());
        expect(find('footer').textContent).not.toContain('Updated by');
    });

    test('keeps the edits, counts them, and asks before a reload throws them away', async () => {
        await edit('Ada', 'Ada L.');
        await click(byLabel('Add row'));
        const before = reads();
        await shapeChanged();
        expect(page()).toContain('Order totals changed this table. Your 2 edits are still here.');

        await click(byText('button', 'Reload'));
        expect(find('[role=dialog]').textContent).toContain('Discard your 2 edits?');
        expect(reads()).toBe(before);

        await click(byText('[role=dialog] button', 'Discard and reload'));
        await waitFor(() => expect(reads()).toBe(before + 1));
        expect(page()).not.toContain('Order totals changed');
    });

    test('keeps a cell that is being typed in when the shape changes', async () => {
        await doubleClick(cellWith('Ada'));
        await type(find('[role=grid] input, [role=grid] textarea') as HTMLInputElement, 'Ada L.');
        const before = reads();
        await shapeChanged();

        expect((find('[role=grid] input, [role=grid] textarea') as HTMLInputElement).value).toBe('Ada L.');
        expect(reads()).toBe(before);
        expect(page()).toContain('Order totals changed this table.');
    });

    test('keeps a field of the record view that is being typed in when the shape changes', async () => {
        await click(byLabel('Record view'));
        const field = (): HTMLInputElement => find('[role=group][aria-label="Fields of customers"] input[aria-label="name"]') as HTMLInputElement;
        await focus(field());
        await type(field(), 'Ada L.');
        const before = reads();
        await shapeChanged();

        expect(field().value).toBe('Ada L.');
        expect(reads()).toBe(before);
    });

    describe('with text typed in a field that is opened up', () => {
        // Two rows that read the same, so only their keys tell them apart.
        const longRows = (...ids: number[]): void =>
            recorded.respond('rows', () => ({
                columns: [
                    { name: 'id', type: 'INTEGER', kind: 'integer' },
                    { name: 'name', type: 'TEXT', kind: 'text' }
                ],
                rows: ids.map((id) => [id, 'one\ntwo']),
                hasMore: false,
                elapsedMs: 0
            }));

        const editor = (): HTMLTextAreaElement => find('[role=group][aria-label="Fields of customers"] textarea') as HTMLTextAreaElement;

        beforeEach(async () => {
            recorded.respond('apply', ({ changes }) => ({ affected: changes.length }));
            longRows(1, 2);
            await click(byLabel('Refresh'));
            await waitFor(() => expect(findAll('[role=gridcell]').some((cell) => cell.textContent!.includes('two'))).toBe(true));
            await click(byLabel('Record view'));
            await click(byLabel('Show full value'));
            await type(editor(), 'mine');
        });

        test('keeps it when the shape changes, and asks before a reload throws it away', async () => {
            const before = reads();
            await shapeChanged();
            expect(editor().value).toBe('mine');
            expect(reads()).toBe(before);

            await click(byText('button', 'Reload'));
            expect(find('[role=dialog]').textContent).toContain('Discard your edit?');
            expect(reads()).toBe(before);
        });

        test('is thrown away with the page, also when the same row comes back unchanged', async () => {
            await click(byLabel('Refresh'));
            await click(byText('[role=dialog] button', 'Discard and reload'));
            await waitFor(() => expect(editor().value).toBe('one\ntwo'));
        });

        const discardAndReload = async (): Promise<void> => {
            await click(byLabel('Refresh'));
            await click(byText('[role=dialog] button', 'Discard and reload'));
        };

        test('is gone once it is discarded, so a change during the reload is read as well', async () => {
            let release = (): void => undefined;
            held = new Promise((resolve) => (release = resolve));
            const before = reads();
            await discardAndReload();
            expect(editor().value).toBe('one\ntwo');

            await rowsChanged();
            held = null;
            await perform(release);
            await waitFor(() => expect(reads()).toBe(before + 2));
            expect(page()).not.toContain('Order totals');
        });

        test('is gone too when the reload fails, which leaves the old page read only until another one is there', async () => {
            await rowsChanged();
            recorded.respond('rows', () => {
                throw new Error('The server went away.');
            });
            await discardAndReload();
            await waitFor(() => expect(page()).toContain('The server went away.'));
            expect(editor().value).toBe('one\ntwo');
            expect(page()).toContain('Order totals changed rows here.');

            expect(editor().readOnly).toBe(true);
            expect(byLabel('Add row').getAttribute('aria-disabled')).toBe('true');

            longRows(1, 2);
            await click(byText('button', 'Try again'));
            await waitFor(() => expect(editor().readOnly).toBe(false));
            expect(page()).not.toContain('Order totals');
        });

        test('stays when the table goes on over another session', async () => {
            recorded.respond('rows', () => ({
                columns: [
                    { name: 'id', type: 'INTEGER', kind: 'integer' },
                    { name: 'name', type: 'TEXT', kind: 'text' }
                ],
                rows: [[1, { kind: 'longText', preview: 'cut', length: 5000 }]],
                hasMore: false,
                elapsedMs: 0
            }));
            recorded.respond('cell', () => ({ value: 'all of it' }));
            await discardAndReload();
            await waitFor(() => expect(editor().value).toBe('all of it'));
            await type(editor(), 'mine');

            recorded.respond('cell', () => ({ value: 'something else' }));
            await perform(() => client.disconnect(connection.id));
            await mounted.rerender(<TableView connection={{ ...connection }} schema="main" table="customers" />);
            expect(editor().value).toBe('mine');
        });

        test('stays when a conflict is settled before it is applied', async () => {
            await type(editor(), 'mine\non two lines');
            await click(byText('button', 'Apply'));
            await rowsChanged();
            recorded.respond('cell', () => ({ value: 'theirs' }));
            await submit();
            await waitFor(() => expect(byText('button', 'Use theirs')).toBeDefined());

            await type(editor(), 'mine too');
            await click(byText('button', 'Use theirs'));
            expect(editor().value).toBe('mine too');
            expect(page()).toContain('Apply or revert the text in the opened field first.');
            expect(recorded.of('apply')).toEqual([]);
        });

        test('is checked against the whole value it started from in a cell that was cut off', async () => {
            recorded.respond('rows', () => ({
                columns: [
                    { name: 'id', type: 'INTEGER', kind: 'integer' },
                    { name: 'name', type: 'TEXT', kind: 'text' }
                ],
                rows: [[1, { kind: 'longText', preview: 'all', length: 603 }]],
                hasMore: false,
                elapsedMs: 0
            }));
            const ending = (end: string): string => `all${' of'.repeat(199)} ${end}`;
            recorded.respond('cell', () => ({ value: ending('it') }));
            await discardAndReload();
            await waitFor(() => expect(editor().value).toBe(ending('it')));
            await type(editor(), 'mine');
            await click(byText('button', 'Apply'));
            await rowsChanged();

            recorded.respond('cell', () => ({ value: ending('me') }));
            await submit();
            await waitFor(() => expect(page()).toContain("changed in the meantime: name = 'all of of"));
            expect(page()).toContain('…');
            expect(recorded.of('apply')).toEqual([]);

            await click(byText('button', 'Keep mine'));
            await waitFor(() => expect(recorded.of('apply')).toHaveLength(1));
        });

        test('stops a submit of another edit until it is applied', async () => {
            await edit('2', '3');
            await submit();
            expect(page()).toContain('Apply or revert the text in the opened field first.');
            expect(editor().value).toBe('mine');
            expect(recorded.of('apply')).toEqual([]);

            await click(byText('button', 'Apply'));
            await submit();
            await waitFor(() => expect(recorded.of('apply')).toHaveLength(1));
            expect(recorded.of('apply')[0]!.params.changes).toHaveLength(2);
        });

        test('leaves nothing of a column behind once another stands in its place', async () => {
            const cut = (column: string): void =>
                recorded.respond('rows', () => ({
                    columns: [
                        { name: 'id', type: 'INTEGER', kind: 'integer' },
                        { name: column, type: 'TEXT', kind: 'text' }
                    ],
                    rows: [[1, { kind: 'longText', preview: 'cut', length: 5000 }]],
                    hasMore: false,
                    elapsedMs: 0
                }));
            recorded.respond('cell', ({ column }) => ({ value: `all of ${column}` }));
            cut('name');
            await click(byLabel('Refresh'));
            await click(byText('[role=dialog] button', 'Discard and reload'));
            await waitFor(() => expect(editor().value).toBe('all of name'));

            let release = (): void => undefined;
            heldCells = new Promise((resolve) => (release = resolve));
            cut('address');
            await shapeChanged();
            await waitFor(() => expect(findAll('[role=columnheader]').some((header) => header.textContent!.includes('address'))).toBe(true));
            expect(findAll('[role=group][aria-label="Fields of customers"] textarea')).toEqual([]);

            // Another column is not the one that was opened up.
            await click(byLabel('Show full value'));
            expect(findAll('[role=group][aria-label="Fields of customers"] textarea')).toEqual([]);

            heldCells = null;
            await perform(release);
            await waitFor(() => expect(editor().value).toBe('all of address'));
        });

        test('never hands it to another row that comes to stand in its place', async () => {
            await click(byLabel('Refresh'));
            longRows(2, 1);
            await click(byText('[role=dialog] button', 'Discard and reload'));
            await waitFor(() => expect(editor().value).toBe('one\ntwo'));
        });
    });

    describe('with an edit in a cell somebody else changed too', () => {
        // What another session did to the first row while its page stood here.
        const theirs = (name: string): void => recorded.respond('cell', ({ key }) => ({ value: key.id === 1 ? name : 'Linus' }));

        beforeEach(async () => {
            recorded.respond('apply', ({ changes }) => ({ affected: changes.length }));
            await edit('Ada', 'Mine');
            await edit('Linus', 'Also mine');
            theirs('Theirs');
        });

        const applied = () => recorded.of('apply').map((request) => request.params.changes);

        test('saves nothing and shows what the row holds now', async () => {
            await rowsChanged();
            await submit();
            await waitFor(() => expect(page()).toContain("Nothing was saved. Row id = 1 changed in the meantime: name = 'Theirs'."));
            expect(applied()).toEqual([]);
        });

        test('Use theirs drops that edit and saves the others', async () => {
            await rowsChanged();
            await submit();
            await waitFor(() => expect(byText('button', 'Use theirs')).toBeDefined());
            await click(byText('button', 'Use theirs'));

            await waitFor(() => expect(applied()).toEqual([[{ kind: 'update', key: { id: 2 }, values: { name: 'Also mine' } }]]));
            await waitFor(() => expect(page()).not.toContain('Order totals'));
        });

        test('Keep mine saves every edit', async () => {
            await rowsChanged();
            await submit();
            await waitFor(() => expect(byText('button', 'Keep mine')).toBeDefined());
            await click(byText('button', 'Keep mine'));

            await waitFor(() => expect(applied()[0]).toHaveLength(2));
        });

        test('asks about a row that changed after the first answer, and not again about the answered one', async () => {
            await rowsChanged();
            await submit();
            await waitFor(() => expect(byText('button', 'Keep mine')).toBeDefined());

            recorded.respond('cell', ({ key }) => ({ value: key.id === 1 ? 'Theirs' : 'Theirs too' }));
            await rowsChanged();
            await click(byText('button', 'Keep mine'));
            await waitFor(() => expect(page()).toContain("Row id = 2 changed in the meantime: name = 'Theirs too'."));
            expect(applied()).toEqual([]);

            await click(byText('button', 'Use theirs'));
            await waitFor(() => expect(applied()).toEqual([[{ kind: 'update', key: { id: 1 }, values: { name: 'Mine' } }]]));
        });

        test('asks again about a row that changed once more after the answer', async () => {
            await rowsChanged();
            await submit();
            await waitFor(() => expect(byText('button', 'Keep mine')).toBeDefined());

            theirs('Theirs again');
            await click(byText('button', 'Keep mine'));
            await waitFor(() => expect(page()).toContain("Row id = 1 changed in the meantime: name = 'Theirs again'."));
            expect(applied()).toEqual([]);
        });

        test('saves nothing once the edits are discarded while the cells are read again', async () => {
            let release = (): void => undefined;
            heldCells = new Promise((resolve) => (release = resolve));
            theirs('Ada');
            await rowsChanged();
            await submit();
            const before = reads();
            await click(byText('button', 'Reload'));
            await click(byText('[role=dialog] button', 'Discard and reload'));
            heldCells = null;
            await perform(release);

            await waitFor(() => expect(reads()).toBeGreaterThan(before));
            await waitFor(() => expect(cellWith('Ada')).toBeDefined());
            expect(applied()).toEqual([]);
        });

        test('shows no conflict that was found while the table changed once more', async () => {
            let checks = 0;
            await rowsChanged();

            recorded.respond('cell', ({ key }) => {
                checks += key.id === 1 ? 1 : 0;
                client.notifyRowsChange({ ...here, by });

                return { value: key.id === 1 ? `Theirs ${checks}` : 'Linus' };
            });

            await submit();
            await waitFor(() => expect(byText('button', 'Overwrite')).toBeDefined());
            expect(checks).toBe(3);
            expect(page()).not.toContain('Theirs');
            expect(findAll('button').some((button) => button.textContent === 'Use theirs')).toBe(false);
            expect(cellWith('Mine')).toBeDefined();
            expect(applied()).toEqual([]);
        });

        describe('of a table that never stops changing', () => {
            let checks = 0;

            beforeEach(async () => {
                checks = 0;
                await rowsChanged();

                recorded.respond('cell', ({ key }) => {
                    // Each check reads both rows, and the table changes again during every one of them.
                    checks += key.id === 1 ? 1 : 0;
                    client.notifyRowsChange({ ...here, by });

                    if (checks > 10) {
                        throw new Error('The check never ends.');
                    }

                    return { value: key.id === 1 ? 'Ada' : 'Linus' };
                });

                await submit();
                await waitFor(() => expect(byText('button', 'Overwrite')).toBeDefined());
            });

            test('is kept after three checks, and nothing is sent', () => {
                expect(checks).toBe(3);
                expect(applied()).toEqual([]);
                expect(page()).toContain('Nothing was saved. The table keeps changing. Overwrite saves all your edits over newer ones.');
                expect(cellWith('Mine')).toBeDefined();
                expect(cellWith('Also mine')).toBeDefined();
            });

            test('is checked again on Try again, which finds what somebody else put there', async () => {
                theirs('Theirs');
                await click(byText('button', 'Try again'));
                await waitFor(() => expect(page()).toContain("name = 'Theirs'."));
                expect(applied()).toEqual([]);
            });

            test('is sent without a check on Overwrite', async () => {
                await click(byText('button', 'Overwrite'));
                await waitFor(() => expect(applied()).toHaveLength(1));
                expect(applied()[0]).toHaveLength(2);
                expect(checks).toBe(3);
            });

            test('is told that Overwrite deletes a row too', async () => {
                await contextMenu(findAll('[role=rowheader]').at(-1)!);
                await click(byText('[role=menuitem]', /^Delete row/));
                await submit();
                await waitFor(() => expect(page()).toContain('Overwrite saves all your edits over newer ones and deletes 1 row.'));
                await click(byText('button', 'Overwrite'));
                await waitFor(() => expect(applied()).toHaveLength(1));
                expect(applied()[0]!.map((change) => change.kind)).toEqual(['update', 'delete']);
            });

            test('is asked about no more once the edits are other ones', async () => {
                await edit('Mine', 'Changed again');
                expect(findAll('button').some((button) => button.textContent === 'Overwrite')).toBe(false);
            });
        });

        test('reads no cell again when nobody said the table changed', async () => {
            await submit();
            await waitFor(() => expect(applied()).toHaveLength(1));
            expect(recorded.of('cell')).toEqual([]);
        });
    });
});
