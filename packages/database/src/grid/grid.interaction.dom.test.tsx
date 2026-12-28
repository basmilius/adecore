import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ContextMenu, setApplePlatform } from '@adecore/ui';
import { useState } from 'react';
import type { DatabaseNotice } from '../actions.ts';
import type { Value } from '../protocol/index.ts';
import type { Mounted } from '../testing/dom/harness.tsx';
import {
    byText,
    clientOver,
    click,
    contextMenu,
    doubleClick,
    find,
    findAll,
    focus,
    MOD,
    mount,
    perform,
    press,
    type,
    waitFor
} from '../testing/dom/harness.tsx';
import { fakeDatabaseTransport } from '../testing/index.ts';
import { DataGrid } from './DataGrid.tsx';
import type { GridSort } from './sort.ts';
import type { GridColumn, GridRow } from './types.ts';

const columns: GridColumn[] = [
    { name: 'id', type: 'INTEGER', kind: 'integer' },
    { name: 'name', type: 'TEXT', kind: 'text' }
];

const rows: GridRow[] = [
    { key: 'row:0', number: 1, cells: [1, 'Ada'] },
    { key: 'row:1', number: 2, cells: [2, 'Grace'] }
];

function rowHeaders(): HTMLElement[] {
    return findAll('[role=rowheader]');
}

function columnHeaders(): HTMLElement[] {
    return findAll('[role=columnheader]');
}

function selectedRows(): string[] {
    return findAll('[role=row][aria-selected=true]').map((row) => row.getAttribute('aria-rowindex') ?? '');
}

/* The menu closes on the press in a browser, so the click that follows lands on whatever lay under the pointer. */
function pressIn(element: Element): Promise<void> {
    return perform(() => {
        element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
    });
}

describe('DataGrid in a DOM', () => {
    let mounted: Mounted;
    let client: ReturnType<typeof clientOver>;

    test('tells once that a cell editor opened and once that it closed', async () => {
        const told: boolean[] = [];
        await mounted.rerender(<DataGrid label="Rows" columns={columns} rows={rows} editable onEditingChange={(editing) => told.push(editing)} />);
        await doubleClick(findAll('[role=gridcell]')[1]!);
        await press(find('[role=gridcell] input'), 'Escape');

        expect(told).toEqual([true, false]);
    });

    beforeEach(async () => {
        client = clientOver(fakeDatabaseTransport({ databases: {} }));
        mounted = await mount(<DataGrid label="Customers" columns={columns} rows={rows} />, { client });
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('selects a row by its number', async () => {
        await click(rowHeaders()[1]!);
        expect(selectedRows()).toEqual(['3']);
    });

    test('extends from the anchor with Shift and keeps the rows picked with Mod', async () => {
        const four: GridRow[] = [...rows, { key: 'row:2', number: 3, cells: [3, 'Edsger'] }, { key: 'row:3', number: 4, cells: [4, 'Barbara'] }];

        await mounted.unmount();
        mounted = await mount(<DataGrid label="Customers" columns={columns} rows={four} />, { client });

        await click(rowHeaders()[0]!);
        await click(rowHeaders()[2]!, MOD);
        await click(rowHeaders()[3]!, { shiftKey: true });
        expect(selectedRows()).toEqual(['2', '4', '5']);
    });

    test('does not select the row under the pointer when a click follows a press in the menu', async () => {
        await contextMenu(findAll('[role=gridcell]')[0]!);
        await pressIn(findAll('[role=menuitem]')[0]!);
        await click(rowHeaders()[1]!);
        expect(selectedRows()).toEqual([]);

        await pressIn(rowHeaders()[1]!);
        await click(rowHeaders()[1]!);
        expect(selectedRows()).toEqual(['3']);
    });

    test('does not select the column under the pointer when a click follows a press in the menu', async () => {
        await contextMenu(columnHeaders()[0]!.firstElementChild!);
        await pressIn(byText('[role=menuitem]', 'Copy column name'));
        await click(columnHeaders()[1]!);
        expect(columnHeaders().map((header) => header.getAttribute('aria-selected'))).toEqual(['false', 'false']);

        await pressIn(columnHeaders()[1]!);
        await click(columnHeaders()[1]!);
        expect(columnHeaders().map((header) => header.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    });
});

describe('DataGrid menu of an editable cell', () => {
    let mounted: Mounted;
    let client: ReturnType<typeof clientOver>;

    const menuRows = (): string[] =>
        findAll('[role=menuitem], [role=separator]').map((row) => (row.getAttribute('role') === 'separator' ? '---' : (row.textContent ?? '')));

    beforeEach(async () => {
        client = clientOver(fakeDatabaseTransport({ databases: {} }));

        mounted = await mount(
            <DataGrid
                label="Customers"
                columns={[columns[0]!, { ...columns[1]!, nullable: true, defaultValue: "'unknown'" }]}
                rows={rows}
                editable
                menu={() => <ContextMenu.Item>Duplicate row</ContextMenu.Item>}
            />,
            { client }
        );
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('sets the rows the table adds apart from what changes the value', async () => {
        await contextMenu(findAll('[role=gridcell]')[1]!);
        const items = menuRows();
        expect(items.slice(items.indexOf('Set DEFAULT'))).toEqual(['Set DEFAULT', '---', 'Duplicate row']);
    });
});

const wide: GridColumn[] = [
    { name: 'id', type: 'INTEGER', kind: 'integer' },
    { name: 'name', type: 'TEXT', kind: 'text' },
    { name: 'email', type: 'TEXT', kind: 'text' },
    { name: 'city', type: 'TEXT', kind: 'text' }
];

function widthOf(element: Element): number {
    return Number.parseFloat((element as HTMLElement).style.width);
}

describe('DataGrid with pinned columns', () => {
    let mounted: Mounted;
    let client: ReturnType<typeof clientOver>;

    beforeEach(async () => {
        client = clientOver(fakeDatabaseTransport({ databases: {} }));

        mounted = await mount(
            <DataGrid
                label="Customers"
                columns={wide}
                rows={[
                    { key: 'row:0', number: 1, cells: [1, 'Ada', 'ada@example.com', 'London'] },
                    { key: 'row:1', number: 2, cells: [2, 'Grace', 'grace@example.com', 'Arlington'] }
                ]}
                initialLayout={{ widths: { email: 201 }, hidden: [], pinned: ['email', 'name'] }}
            />,
            { client }
        );
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('stick with the gutter as one block in every row and the header, so no offset can drift', () => {
        const [header, first, second] = findAll('[role=row]');

        const blockOf = (line: Element | undefined): HTMLElement[] => [...(line!.firstElementChild as HTMLElement).children] as HTMLElement[];

        expect((header!.firstElementChild as HTMLElement).className).toContain('sticky left-0');
        expect(blockOf(header).map((part) => part.textContent)).toEqual(['', 'email', 'name']);
        expect(blockOf(first).map((part) => part.textContent)).toEqual(['1', 'ada@example.com', 'Ada']);
        expect(blockOf(second).map((part) => part.textContent)).toEqual(['2', 'grace@example.com', 'Grace']);

        // Every part of the block has the width of its column, the same in the header and the rows, and the rest follows the block.
        for (const line of [header, first, second]) {
            expect(blockOf(line).map(widthOf)).toEqual(blockOf(header).map(widthOf));
        }

        expect(widthOf(blockOf(header)[1]!)).toBe(201);
        expect(header!.children[1]?.textContent).toBe('id');
        expect(first!.children[1]?.textContent).toBe('1');

        for (const cell of [...findAll('[role=gridcell]'), ...findAll('[role=columnheader]'), ...findAll('[role=rowheader]')]) {
            expect(cell.style.left).toBe('');
        }
    });

    test('paint the gutter and the pinned columns under their own line, so nothing that scrolls shows through it', () => {
        const pinned = findAll('[role=row]').flatMap((line) => [...(line.firstElementChild as HTMLElement).children]);
        expect(pinned.length).toBe(9);

        for (const part of pinned) {
            expect(part.className).toContain('bg-clip-border');
        }

        const scrolling = findAll('[role=gridcell]').filter((cell) => !pinned.includes(cell));
        expect(scrolling.length).toBe(4);

        for (const cell of scrolling) {
            expect(cell.className).not.toContain('bg-clip-border');
        }
    });
});

const LONG = 'x'.repeat(5000);

describe('DataGrid copying a preview', () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    let written: string[];
    let mounted: Mounted | undefined;
    let client: ReturnType<typeof clientOver>;

    const mountWith = async (loadValue: ((rowKey: string, column: number) => Promise<Value | undefined>) | undefined, notices: DatabaseNotice[]) => {
        mounted = await mount(
            <DataGrid
                label="Posts"
                columns={columns}
                rows={[{ key: 'row:0', number: 1, cells: [1, { kind: 'longText', preview: LONG.slice(0, 1024), length: LONG.length }] }]}
                loadValue={loadValue}
                onNotice={(notice) => notices.push(notice)}
                sqlTarget={{ engine: 'sqlite', table: 'posts' }}
            />,
            { client }
        );
    };

    const copyBodyAsSql = async (): Promise<void> => {
        await contextMenu(findAll('[role=gridcell]')[1]!);
        await click(byText('[role=menuitem]', 'Copy as'));
        await click(await waitFor(() => byText('[role=menuitem]', 'SQL INSERT statements')));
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

        client = clientOver(fakeDatabaseTransport({ databases: {} }));
    });

    afterEach(async () => {
        await mounted?.unmount();
        await client.dispose();

        if (original) {
            Object.defineProperty(navigator, 'clipboard', original);
        } else {
            Reflect.deleteProperty(navigator, 'clipboard');
        }
    });

    test('copies the whole value it loads', async () => {
        const notices: DatabaseNotice[] = [];
        const asked: [string, number][] = [];

        await mountWith(async (rowKey, column) => {
            asked.push([rowKey, column]);

            return LONG;
        }, notices);

        await copyBodyAsSql();

        expect(await waitFor(() => written[0]!)).toBe(`INSERT INTO "posts" ("name") VALUES ('${LONG}');`);
        expect(asked).toEqual([['row:0', 1]]);
        expect(notices).toEqual([]);
    });

    test('copies the preview and says so when the whole value cannot be loaded', async () => {
        const notices: DatabaseNotice[] = [];
        await mountWith(undefined, notices);
        await copyBodyAsSql();

        expect(await waitFor(() => written[0]!)).toBe(`INSERT INTO "posts" ("name") VALUES ('${LONG.slice(0, 1024)}');`);
        expect(notices).toEqual([
            {
                tone: 'error',
                title: 'Copied a cut-off value',
                description: 'Only the start of some values was copied. Could not load the full values.'
            }
        ]);
    });
});

describe('DataGrid without a connection', () => {
    let mounted: Mounted;

    const fileColumns: GridColumn[] = [
        { name: 'city', type: '', kind: 'text' },
        { name: 'country', type: '', kind: 'text' }
    ];

    const fileRows: GridRow[] = [
        { key: '0', number: 1, cells: ['Utrecht', 'NL'] },
        { key: '1', number: 2, cells: ['Antwerp', ''] },
        { key: '2', number: 3, cells: ['Zwolle', 'NL'] }
    ];

    function FileGrid() {
        const [sorts, setSorts] = useState<readonly GridSort[]>([]);
        const sorted = sorts.length === 0 ? fileRows : [...fileRows].sort((left, right) => compareRows(left, right, sorts[0]!));

        return <DataGrid label="cities.csv" columns={fileColumns} rows={sorted} sorts={sorts} onSortsChange={setSorts} />;
    }

    const compareRows = (left: GridRow, right: GridRow, sort: GridSort): number => {
        const column = fileColumns.findIndex((candidate) => candidate.name === sort.column);
        const order = String(left.cells[column]).localeCompare(String(right.cells[column]));

        return sort.direction === 'asc' ? order : -order;
    };

    const cities = (): string[] =>
        findAll('[role=row]').flatMap((row) =>
            findAll('[role=gridcell]', row)
                .slice(0, 1)
                .map((cell) => cell.textContent ?? '')
        );

    beforeEach(async () => {
        mounted = await mount(<FileGrid />);
    });

    afterEach(async () => {
        await mounted.unmount();
    });

    test('sorts from a header menu through the rows the app orders', async () => {
        expect(cities()).toEqual(['Utrecht', 'Antwerp', 'Zwolle']);

        await contextMenu(columnHeaders()[0]!.firstElementChild!);
        await click(byText('[role=menuitem]', 'Sort descending'));
        expect(cities()).toEqual(['Zwolle', 'Utrecht', 'Antwerp']);
        expect(columnHeaders()[0]!.getAttribute('aria-sort')).toBe('descending');

        await contextMenu(columnHeaders()[0]!.firstElementChild!);
        await click(byText('[role=menuitem]', 'Clear sorting'));
        expect(cities()).toEqual(['Utrecht', 'Antwerp', 'Zwolle']);
    });
});

describe('DataGrid writing to a block of cells', () => {
    let mounted: Mounted;
    let client: ReturnType<typeof clientOver>;
    let commits: string[];

    const paste = (text: string): Promise<void> =>
        perform(() => {
            const event = new Event('paste', { bubbles: true, cancelable: true });
            Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => (type === 'text/plain' ? text : '') } });
            find('[role=grid]').dispatchEvent(event);
        });

    const editor = (): HTMLInputElement => find('[role=grid] input') as HTMLInputElement;

    /* The name column of every row, as a block from the first row down. */
    const selectNames = async (): Promise<void> => {
        const grid = find('[role=grid]');
        await focus(grid);
        await press(grid, 'ArrowDown');
        await press(grid, 'ArrowRight');
        await press(grid, 'ArrowDown', { shiftKey: true });
        await press(grid, 'ArrowDown', { shiftKey: true });
    };

    beforeEach(async () => {
        client = clientOver(fakeDatabaseTransport({ databases: {} }));
        commits = [];

        mounted = await mount(
            <DataGrid
                label="Customers"
                columns={[columns[0]!, { ...columns[1]!, nullable: true }]}
                rows={[...rows, { key: 'row:2', number: 3, cells: [3, 'Edsger'] }]}
                editable
                onCommit={(rowKey, column, value) => commits.push(`${rowKey}/${column}=${JSON.stringify(value)}`)}
            />,
            { client }
        );
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('spreads a pasted list over the selected rows', async () => {
        await selectNames();
        await paste('Alan\nBarbara\nClaude\n');
        expect(commits).toEqual(['row:0/1="Alan"', 'row:1/1="Barbara"', 'row:2/1="Claude"']);
    });

    test('fills the selected cells with one pasted value', async () => {
        await selectNames();
        await paste('Anon');
        expect(commits).toEqual(['row:0/1="Anon"', 'row:1/1="Anon"', 'row:2/1="Anon"']);
    });

    test('writes an edit to every selected cell on Mod+Enter, and to one cell on Enter', async () => {
        await selectNames();
        await press(find('[role=grid]'), 'Enter');
        await type(editor(), 'Same');
        await press(find('[role=grid] input'), 'Enter', MOD);
        expect(commits).toEqual(['row:0/1="Same"', 'row:1/1="Same"', 'row:2/1="Same"']);

        commits = [];
        await press(find('[role=grid]'), 'Enter');
        await type(editor(), 'One');
        await press(find('[role=grid] input'), 'Enter');
        expect(commits).toEqual(['row:2/1="One"']);
    });

    test('edits the block from the menu and sets it to NULL', async () => {
        await selectNames();
        await contextMenu(findAll('[role=gridcell]')[3]!);
        expect(byText('[role=menuitem]', /^Edit 3 cells…/)).toBeDefined();

        await click(byText('[role=menuitem]', 'Set NULL'));
        expect(commits).toEqual(['row:0/1=null', 'row:1/1=null', 'row:2/1=null']);
    });

    test('keeps the text typed so far when a double click selects a word in the editor', async () => {
        await doubleClick(findAll('[role=gridcell]')[1]!);
        await type(editor(), 'hello world');
        await doubleClick(editor());
        expect(editor().value).toBe('hello world');

        await press(editor(), 'Enter');
        expect(commits).toEqual(['row:0/1="hello world"']);
    });

    test('sets a picked column to NULL from the menu of a cell in it', async () => {
        await click(columnHeaders()[1]!);
        await contextMenu(findAll('[role=gridcell]')[3]!);
        expect(byText('[role=menuitem]', /^Edit 3 cells…/)).toBeDefined();

        await click(byText('[role=menuitem]', 'Set NULL'));
        expect(commits).toEqual(['row:0/1=null', 'row:1/1=null', 'row:2/1=null']);
    });

    test('drops a picked column when the menu opens on a cell outside it, also on the focused one', async () => {
        const grid = find('[role=grid]');
        await focus(grid);
        await press(grid, 'ArrowDown');
        await click(columnHeaders()[1]!);
        expect(columnHeaders()[1]!.getAttribute('aria-selected')).toBe('true');

        await contextMenu(findAll('[role=gridcell]')[0]!);
        expect(columnHeaders()[1]!.getAttribute('aria-selected')).toBe('false');
    });

    test('keeps the block under a Ctrl+click on macOS, which opens the menu', async () => {
        const previous = setApplePlatform(() => true);

        try {
            await selectNames();

            await perform(() => {
                findAll('[role=gridcell]')[3]!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, ctrlKey: true }));
            });

            expect(findAll('[role=gridcell][data-ranged]')).toHaveLength(3);
        } finally {
            setApplePlatform(previous);
        }
    });
});

describe('DataGrid editing a preview', () => {
    test('cancels the edit when the whole value fails to load', async () => {
        const mounted = await mount(
            <DataGrid
                label="Posts"
                columns={columns}
                rows={[{ key: 'row:0', number: 1, cells: [1, { kind: 'longText', preview: LONG.slice(0, 1024), length: LONG.length }] }]}
                editable
                loadValue={() => Promise.reject(new Error('offline'))}
            />
        );

        try {
            await doubleClick(findAll('[role=gridcell]')[1]!);
            expect(findAll('[aria-label^="Loading full value"]')).toEqual([]);
            expect(findAll('[role=gridcell]')[1]!.textContent).toStartWith('xxx');
        } finally {
            await mounted.unmount();
        }
    });
});

describe('DataGrid picking the members of a set', () => {
    let mounted: Mounted;
    let commits: string[];

    const openPicker = async (): Promise<void> => {
        await doubleClick(findAll('[role=gridcell]')[0]!);
        await waitFor(() => find('[role=menu]'));
    };

    beforeEach(async () => {
        commits = [];

        mounted = await mount(
            <DataGrid
                label="Tags"
                columns={[{ name: 'tags', type: "set('a','b')", kind: 'text', nullable: true }]}
                rows={[{ key: 'row:0', number: 1, cells: [null] }]}
                editable
                onCommit={(rowKey, column, value) => commits.push(`${rowKey}/${column}=${JSON.stringify(value)}`)}
            />
        );
    });

    afterEach(async () => {
        await mounted.unmount();
    });

    test('leaves NULL alone when the menu closes untouched', async () => {
        await openPicker();
        await press(find('[role=menu]'), 'Escape');
        expect(findAll('[role=menu]')).toEqual([]);
        expect(commits).toEqual([]);
    });

    test('writes the members once one was toggled, and an empty set when none is left', async () => {
        await openPicker();
        await click(byText('[role=menuitemcheckbox]', 'b'));
        await press(find('[role=menu]'), 'Escape');

        await openPicker();
        await click(byText('[role=menuitemcheckbox]', 'b'));
        await click(byText('[role=menuitemcheckbox]', 'b'));
        await press(find('[role=menu]'), 'Escape');
        expect(commits).toEqual(['row:0/0="b"', 'row:0/0=""']);
    });
});
