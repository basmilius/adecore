import { describe, expect, test } from 'bun:test';
import { setFormatSource } from '@adecore/ui/format';
import { fakeFormatSource } from '@adecore/ui/testing';
import type { Aggregates } from '../grid/aggregates.ts';
import { render } from '../testing/markup.tsx';
import type { Chip, CommandColumn } from './command-field.ts';
import { pageBounds } from './paging.ts';
import { TableStatusBar, type SelectionFigures } from './TableStatusBar.tsx';
import { TableToolbar, type TableToolbarProps } from './TableToolbar.tsx';

function textOf(markup: string): string {
    return markup.replace(/<[^>]*>/g, '');
}

function noop() {}

function statusBar(offset: number, rows: number, hasMore: boolean, counted: number | null, selection?: SelectionFigures | null) {
    return (
        <TableStatusBar
            elapsedMs={12.34}
            bounds={pageBounds(offset, rows, hasMore, counted)}
            counting={false}
            selection={selection}
            onCount={noop}
            onPrevious={noop}
            onNext={noop}
        />
    );
}

const columns: CommandColumn[] = [
    { name: 'id', type: 'INTEGER' },
    { name: 'quantity', type: 'INTEGER' },
    { name: 'created_at', type: 'TEXT' }
];

const toolbarProps: TableToolbarProps = {
    refreshing: false,
    readOnlyReason: null,
    hasSelection: true,
    canRevertSelection: true,
    recordViewOpen: false,
    pendingCount: 0,
    submitting: false,
    engine: 'sqlite',
    chips: [],
    columns,
    pageSize: 500,
    bounds: pageBounds(0, 500, true, null),
    onChipsChange: noop,
    onJumpToColumn: noop,
    onRefresh: noop,
    onAddRow: noop,
    onDeleteRows: noop,
    onCloneRows: noop,
    onRevertRows: noop,
    onToggleRecordView: noop,
    onPageSizeChange: noop,
    onFirstPage: noop,
    onLastPage: noop,
    onSubmit: noop,
    onRevert: noop
};

describe('TableStatusBar', () => {
    test('shows the range and an open ended total as a button that counts', () => {
        const markup = render(statusBar(0, 500, true, null));
        expect(markup).toContain('Rows 1 to 500');
        expect(markup).toContain('>of<');
        expect(markup).toMatch(/<button[^>]*aria-label="Count rows"[^>]*>501\+<\/button>/);
        expect(markup).toContain('12.3 ms');
    });

    test('shows the exact total once it is counted, without the count button', () => {
        const markup = render(statusBar(0, 500, true, 1234));
        expect(markup).toContain('of 1,234');
        expect(markup).not.toContain('Count rows');
    });

    test('knows the total on the last page', () => {
        const markup = render(statusBar(500, 120, false, null));
        expect(markup).toContain('Rows 501 to 620');
        expect(markup).toContain('of 620');
        expect(markup).not.toContain('Count rows');
    });

    test('says there are no rows', () => {
        const markup = render(statusBar(0, 0, false, null));
        expect(markup).toContain('No rows');
        expect(markup).not.toContain('Count rows');
    });

    test('has no previous page on the first page and no next page on the last', () => {
        expect(render(statusBar(0, 500, true, null))).toMatch(/aria-label="Previous page"[^>]* disabled=""/);
        expect(render(statusBar(500, 120, false, null))).toMatch(/aria-label="Next page"[^>]* disabled=""/);
        expect(render(statusBar(500, 500, true, 1234))).not.toMatch(/aria-label="Previous page"[^>]* disabled=""/);
    });
});

describe('TableStatusBar selection', () => {
    const numeric: Aggregates = {
        count: 20,
        numeric: { sum: 39, average: 1.95, minimumText: '1', maximumText: '3' }
    };

    test('shows nothing about a selection while there is none', () => {
        expect(render(statusBar(0, 10, false, null))).not.toContain('data-selection');
        expect(render(statusBar(0, 10, false, null, null))).not.toContain('Sum');
    });

    test('shows the column, the cell count and each figure of the numbers after its label', () => {
        const markup = render(statusBar(0, 20, false, null, { columns: ['quantity'], aggregates: numeric }));
        expect(markup).toContain('>quantity<');
        expect(markup).toContain('20 cells');
        expect(textOf(markup)).toContain('Sum 39Avg 1.95Min 1Max 3');
    });

    test('names several columns by their number', () => {
        expect(render(statusBar(0, 20, false, null, { columns: ['a', 'b', 'c'], aggregates: numeric }))).toContain('3 columns');
    });

    test('writes the extremes as the cells wrote them, or in the region notation, and rounds the computed figures', () => {
        const source = fakeFormatSource();
        source.set({ region: 'nl-NL' });
        const previous = setFormatSource(source);

        const exact: Aggregates = {
            count: 3,
            numeric: { sum: 12901.255, average: 4300.4183, minimumText: '0.50', maximumText: '12900.50' }
        };

        const renderIn = (numberNotation: 'database' | 'region'): string =>
            render(statusBar(0, 3, false, null, { columns: ['price'], aggregates: exact }), { numberNotation });

        const database = renderIn('database');
        const region = renderIn('region');
        setFormatSource(previous);
        expect(database).toContain('>12.901,26<');
        expect(database).toContain('>0.50<');
        expect(database).toContain('>12900.50<');
        expect(region).toContain('>0,50<');
        expect(region).toContain('>12.900,50<');
    });

    test('shows only the count when the selection holds no numbers', () => {
        const markup = render(statusBar(0, 4, false, null, { columns: ['name'], aggregates: { count: 4, numeric: null } }));
        expect(markup).toContain('4 cells');
        expect(markup).not.toContain('Sum');
    });
});

describe('TableToolbar', () => {
    test('is the command field with refresh, add row and a menu for the rest', () => {
        const markup = render(<TableToolbar {...toolbarProps} />);
        expect(markup).toContain('role="combobox"');
        expect(markup).toContain('placeholder="Filter, sort or jump to a column"');
        expect(markup).toContain('aria-label="Refresh"');
        expect(markup).toContain('aria-label="Add row"');
        expect(markup).toContain('aria-label="More actions"');
    });

    test('shows the key that focuses the command field as one cap per key', () => {
        const caps = [...render(<TableToolbar {...toolbarProps} />).matchAll(/<kbd[^>]*>([^<]*)<\/kbd>/g)];
        expect(caps.map((cap) => cap[1])).toSatisfy((keys: string[]) => keys.join(' ') === '⌘ F' || keys.join(' ') === 'Ctrl F');
    });

    test('draws a filter as a chip with its condition and a sort as an arrow and its column', () => {
        const chips: Chip[] = [
            { kind: 'filter', text: 'quantity > 1', sql: '"quantity" > 1' },
            { kind: 'sort', column: 'created_at', direction: 'desc' }
        ];

        const markup = render(<TableToolbar {...toolbarProps} chips={chips} />);
        expect(markup).toContain('>quantity &gt; 1</button>');
        expect(markup).toContain('lucide-arrow-down');
        expect(markup).toContain('>created_at</span>');
        expect(markup).toContain('aria-label="Remove filter"');
        expect(markup).toContain('aria-label="Remove sort"');
        expect(markup).not.toContain('placeholder=');
    });

    test('shows a raw ORDER BY as text without a button to edit it', () => {
        const markup = render(<TableToolbar {...toolbarProps} chips={[{ kind: 'order', text: 'name NULLS LAST' }]} />);
        expect(markup).toContain('name NULLS LAST');
        expect(markup).not.toContain('aria-label="Edit filter');
    });

    test('offers Submit with the count and Revert while changes are pending', () => {
        const markup = render(<TableToolbar {...toolbarProps} pendingCount={3} />);
        expect(markup).toContain('Submit (3)');
        expect(markup).toContain('>Revert<');
        expect(render(<TableToolbar {...toolbarProps} />)).not.toContain('Submit');
    });

    test('disables adding a row when a reason says the table is read only', () => {
        const markup = render(<TableToolbar {...toolbarProps} readOnlyReason="A view cannot be edited." />);
        expect(markup).toMatch(/aria-label="Add row" aria-disabled="true"/);
        expect(markup).not.toMatch(/aria-label="Refresh" aria-disabled/);
        expect(render(<TableToolbar {...toolbarProps} />)).not.toMatch(/aria-label="Add row" aria-disabled/);
    });

    test('opens and closes the record view from the row', () => {
        expect(render(<TableToolbar {...toolbarProps} />)).toMatch(/aria-label="Record view"[^>]*aria-pressed="false"/);
        expect(render(<TableToolbar {...toolbarProps} recordViewOpen />)).toMatch(/aria-label="Record view"[^>]*aria-pressed="true"/);
    });
});
