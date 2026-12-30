import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { shortcut } from '@adecore/ui';
import type { DatabaseSelection, DatabaseSelectionAction } from './actions.ts';
import type { Connection } from './client/types.ts';
import { QueryConsole } from './console/QueryConsole.tsx';
import { DataGrid } from './grid/DataGrid.tsx';
import type { GridSelection } from './selection-action.ts';
import { TableView } from './table/TableView.tsx';
import {
    byLabel,
    byText,
    click,
    clientOver,
    contextMenu,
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
} from './testing/dom/harness.tsx';
import { SHOP_PATH, shopDatabase } from './testing/dom/shop.ts';
import { fakeDatabaseTransport } from './testing/index.ts';

const connection: Connection = { id: 'one', name: 'Shop', config: { engine: 'sqlite', path: SHOP_PATH } };

const COLUMNS = [
    { name: 'id', type: 'INTEGER', kind: 'integer' as const },
    { name: 'name', type: 'TEXT', kind: 'text' as const }
];

describe("the app's action on what is selected in a database view", () => {
    let recorded: RecordedTransport;
    let client: ReturnType<typeof clientOver>;
    let mounted: Mounted | null;
    let taken: { selection: DatabaseSelection; anchor: Element }[];

    const action: DatabaseSelectionAction = {
        label: (selection) => (selection.kind === 'rows' ? `Hand over ${selection.rowCount} rows` : 'Hand over the error'),
        shortcut: shortcut('Mod+Alt+K'),
        run: (selection, anchor) => taken.push({ selection, anchor })
    };

    beforeEach(() => {
        taken = [];
        mounted = null;
        recorded = recordTransport(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));
        client = clientOver(recorded.transport);

        recorded.respond('rows', () => ({
            columns: COLUMNS,
            rows: [
                [1, 'Ada'],
                [2, 'Grace, H.'],
                [3, null]
            ],
            hasMore: false,
            elapsedMs: 0
        }));
    });

    afterEach(async () => {
        await mounted?.unmount();
        await client.dispose();
    });

    const showTable = async (selectionAction?: DatabaseSelectionAction): Promise<HTMLElement> => {
        mounted = await mount(<TableView connection={connection} schema="main" table="customers" defaultWhere="id < 9" defaultOrderBy="id DESC" />, {
            client,
            selectionAction
        });

        await waitFor(() => expect(findAll('[role=gridcell]').length).toBeGreaterThan(0));
        const grid = find('[role=grid]');
        await focus(grid);

        return grid;
    };

    test('takes the selected rows of a table with where they come from', async () => {
        const grid = await showTable(action);
        await press(grid, 'ArrowDown');
        await press(grid, 'ArrowDown', { shiftKey: true });
        await press(grid, 'ArrowRight', { shiftKey: true });
        await contextMenu(findAll('[role=gridcell]')[0]!);
        await click(byText('[role=menuitem]', /^Hand over 2 rows/));

        expect(taken).toHaveLength(1);
        const { selection } = taken[0]!;

        expect(selection).toMatchObject({
            kind: 'rows',
            connection: { id: 'one', name: 'Shop', engine: 'sqlite' },
            origin: { kind: 'table', schema: 'main', table: 'customers', where: 'id < 9' },
            columns: COLUMNS,
            rowCount: 2
        });

        expect(selection.connection).toEqual({ id: 'one', name: 'Shop', engine: 'sqlite' });

        if (selection.kind === 'rows') {
            expect(await selection.text('csv')).toEqual({ text: 'id,name\r\n1,Ada\r\n2,"Grace, H."', previews: 0 });
            expect((await selection.text('csv', { maxRows: -1 })).text).toBe('id,name');
            expect((await selection.text('csv', { maxRows: 1 })).text).toBe('id,name\r\n1,Ada');
        }
    });

    test('reads a value that was cut off from the row it was selected on, also after the page changed', async () => {
        const shown = (id: number) => ({
            columns: [
                { name: 'id', type: 'INTEGER', kind: 'integer' as const },
                { name: 'name', type: 'TEXT', kind: 'text' as const }
            ],
            rows: [[id, { kind: 'longText' as const, preview: 'Customer', length: 5000 }]],
            hasMore: false,
            elapsedMs: 0
        });
        recorded.respond('rows', () => shown(1));
        recorded.respond('cell', ({ key }) => ({ value: `Customer ${String(key.id)}` }));
        const grid = await showTable(action);
        await press(grid, 'ArrowDown');
        await press(grid, 'ArrowRight', { shiftKey: true });
        await press(grid, 'k', { ...MOD, altKey: true, code: 'KeyK' });

        recorded.respond('rows', () => shown(2));
        await click(byLabel('Refresh'));
        await waitFor(() => expect(findAll('[role=gridcell]')[0]!.textContent).toBe('2'));

        const { selection } = taken[0]!;
        expect(selection.kind === 'rows' && (await selection.text('csv')).text).toBe('id,name\r\n1,Customer 1');
    });

    test('takes the picked rows, also when they stand apart, and not one that was taken out again', async () => {
        const grid = await showTable(action);
        const pick = (row: number, init = {}): Promise<void> => click(findAll('[role=rowheader]')[row]!, init);

        await pick(0);
        await pick(2, MOD);
        await contextMenu(findAll('[role=rowheader]')[2]!);
        await click(byText('[role=menuitem]', /^Hand over 2 rows/));

        await pick(0, MOD);
        await press(grid, 'k', { ...MOD, altKey: true, code: 'KeyK' });

        await pick(0, MOD);
        await contextMenu(findAll('[role=gridcell]')[5]!);
        await click(byText('[role=menuitem]', /^Hand over 2 rows/));

        // A cell a person goes to after that is a selection of its own.
        await press(grid, 'ArrowDown');
        await press(grid, 'k', { ...MOD, altKey: true, code: 'KeyK' });

        const texts = await Promise.all(taken.map(({ selection }) => (selection.kind === 'rows' ? selection.text('csv') : null)));
        expect(texts.slice(0, 2).map((found) => found?.text)).toEqual(['id,name\r\n1,Ada\r\n3,', 'id,name\r\n3,']);
        expect(texts[2]).toEqual(texts[0]!);
        expect(taken[3]!.selection).toMatchObject({ rowCount: 1, columns: [{}] });
    });

    test('runs from its shortcut on the selection, next to the focused cell', async () => {
        const grid = await showTable(action);
        await press(grid, 'ArrowDown');
        await press(grid, 'k', { ...MOD, altKey: true, code: 'KeyK' });

        expect(taken.map(({ selection }) => selection.kind === 'rows' && selection.rowCount)).toEqual([1]);
        expect(taken[0]!.anchor.getAttribute('role')).toBe('gridcell');
    });

    test('shows why it failed', async () => {
        const failing: DatabaseSelectionAction = {
            ...action,
            run: async () => {
                throw new Error('The chat is gone.');
            }
        };
        const grid = await showTable(failing);
        await press(grid, 'ArrowDown');
        await press(grid, 'k', { ...MOD, altKey: true, code: 'KeyK' });
        expect(document.body.textContent).toContain('The chat is gone.');
    });

    test('logs why it failed in a grid without a place for notices', async () => {
        const logged = spyOn(console, 'error').mockImplementation(() => {});
        const unhandled: unknown[] = [];
        const keep = (reason: unknown): unknown => unhandled.push(reason);
        process.on('unhandledRejection', keep);

        try {
            const failure = new Error('The chat is gone.');
            mounted = await mount(
                <DataGrid
                    label="Rows"
                    columns={COLUMNS}
                    rows={[{ key: '0', number: 1, cells: [1, 'Ada'] }]}
                    selectionAction={{ label: () => 'Take', run: () => Promise.reject(failure) }}
                />
            );
            await click(findAll('[role=rowheader]')[0]!);
            await contextMenu(findAll('[role=rowheader]')[0]!);
            await click(byText('[role=menuitem]', 'Take'));

            expect(unhandled).toEqual([]);
            expect(logged.mock.calls).toContainEqual([failure]);
        } finally {
            process.off('unhandledRejection', keep);
            logged.mockRestore();
        }
    });

    test('rejects for a format that quotes when the grid does not know the engine, and loads nothing for it', async () => {
        const selections: GridSelection[] = [];
        let loads = 0;
        mounted = await mount(
            <DataGrid
                label="Rows"
                columns={COLUMNS}
                rows={[{ key: '0', number: 1, cells: [1, { kind: 'longText', preview: 'A', length: 5000 }] }]}
                loadValue={async () => {
                    loads++;

                    return 'Ada';
                }}
                selectionAction={{ label: () => 'Take', run: (selection) => selections.push(selection) }}
            />
        );
        await click(findAll('[role=rowheader]')[0]!);
        await contextMenu(findAll('[role=rowheader]')[0]!);
        await click(byText('[role=menuitem]', 'Take'));

        for (const format of ['sql', 'list'] as const) {
            await expect(selections[0]!.text(format)).rejects.toThrow('sqlTarget');
        }

        expect(loads).toBe(0);
        expect((await selections[0]!.text('csv')).text).toBe('id,name\r\n1,Ada');
    });

    test('is not offered without one', async () => {
        await showTable();
        await contextMenu(findAll('[role=gridcell]')[0]!);
        expect(findAll('[role=menuitem]').some((item) => item.textContent!.startsWith('Hand over'))).toBe(false);
    });

    const run = async (sql: string): Promise<void> => {
        mounted = await mount(<QueryConsole connection={connection} schema="main" />, { client, selectionAction: action });
        const editor = find('textarea, [role=textbox]') as HTMLTextAreaElement;
        await type(editor, sql);
        await press(editor, 'Enter', MOD);
    };

    test('takes rows of a result with the statement they come from', async () => {
        recorded.onExecute((sql) => [{ kind: 'rows', sql, columns: COLUMNS, rows: [[7, 'Lin']], hasMore: false, elapsedMs: 0 }]);
        await run('SELECT * FROM customers');
        await waitFor(() => expect(findAll('[role=gridcell]').length).toBeGreaterThan(0));
        await focus(find('[role=grid]'));
        await contextMenu(findAll('[role=gridcell]')[0]!);
        await click(byText('[role=menuitem]', /^Hand over 1 rows/));

        expect(taken[0]!.selection).toMatchObject({ kind: 'rows', origin: { kind: 'statement', sql: 'SELECT * FROM customers', schema: 'main' } });
    });

    test('keeps the schema a result was made in, and says which of its values are cut off', async () => {
        recorded.onExecute((sql) => [
            { kind: 'rows', sql, columns: COLUMNS, rows: [[7, { kind: 'longText', preview: 'Lin', length: 70_000 }]], hasMore: false, elapsedMs: 0 }
        ]);
        await run('SELECT * FROM customers');
        await waitFor(() => expect(findAll('[role=gridcell]').length).toBeGreaterThan(0));
        await mounted!.rerender(<QueryConsole connection={connection} schema="other" />);
        await contextMenu(findAll('[role=gridcell]')[1]!);
        await click(byText('[role=menuitem]', /^Hand over 1 rows/));

        const { selection } = taken[0]!;
        expect(selection).toMatchObject({ origin: { schema: 'main' } });
        expect(selection.kind === 'rows' && (await selection.text('json')).previews).toBe(1);
        expect(document.body.textContent).not.toMatch(/copied/i);
    });

    test('takes the error of a statement together with its SQL', async () => {
        recorded.onExecute((sql) => [{ kind: 'error', sql, error: { code: 'query-failed', message: 'no such table: nope', sqlState: '42P01' }, elapsedMs: 0 }]);
        await run('SELECT * FROM nope');
        await click(byText('button', 'Hand over the error'));

        expect(taken[0]!.selection).toEqual({
            kind: 'error',
            connection: { id: 'one', name: 'Shop', engine: 'sqlite' },
            schema: 'main',
            sql: 'SELECT * FROM nope',
            message: 'no such table: nope',
            sqlState: '42P01'
        });

        await perform(() => {});
    });
});
