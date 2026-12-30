import {
    ContextMenu,
    copyText,
    EDIT_SHORTCUTS,
    Icon,
    isApplePlatform,
    isModHeld,
    Kbd,
    KEY_SHORTCUTS,
    matchesShortcut,
    NO_LIST_SELECTION,
    ScrollArea,
    selectInList,
    selectionGestureOf,
    useContentSize,
    type ListSelection,
    type SelectionGesture
} from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import { Ban, Copy, PencilLine, RotateCcw } from 'lucide-react';
import {
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    type ClipboardEvent,
    type KeyboardEvent,
    type MouseEvent,
    type PointerEvent,
    type ReactNode,
    type Ref
} from 'react';
import { useTranslation } from 'react-i18next';
import type { DatabaseNotice } from '../actions.ts';
import { assignRef } from '../assign-ref.ts';
import { useNumberNotation } from '../client-context.ts';
import { type NumberNotation } from '../number-notation.ts';
import type { EditValue, Value } from '../protocol/index.ts';
import { runSelectionAction } from '../run-selection-action.ts';
import type { CopyFormat, GridSelection, SelectionAction } from '../selection-action.ts';
import type { SqlTarget } from '../sql.ts';
import { useDatabaseResources } from '../use-database-resources.ts';
import { usePopupPress } from '../use-popup-press.ts';
import { useReportDirty } from '../use-report-dirty.ts';
import { useStableCallback } from '../use-stable-callback.ts';
import { blockSize, type RangeBlock } from './aggregates.ts';
import { cellIdOf } from './cell-id.ts';
import { fullRect, rectBetween } from './cell-range.ts';
import type { EditMove } from './CellEditor.tsx';
import { captureLayout, restoreLayout, sameLayout, type GridLayout } from './column-layout.ts';
import { NO_COLUMN_SELECTION, selectColumn, shownSelection, type ColumnSelection } from './column-selection.ts';
import { displayOrder, hideColumn, pinnedCount, showAllColumns, togglePin, type ColumnView } from './column-view.ts';
import { copyFormatsFor, formatCopy } from './copy-formats.ts';
import { CopyAsMenu } from './CopyAsMenu.tsx';
import { columnNotation, cellView, copyTextOf, isPreview, type CellView } from './display.ts';
import { draftOf, parseDraft } from './edit-value.ts';
import { parseEnumType } from './enum-type.ts';
import { GridHeaderCell, type HeaderActions } from './GridHeaderCell.tsx';
import { GridRowView, PINNED_GROUP, type CellEdit, type RowActions, type RowLook } from './GridRowView.tsx';
import {
    clampColumnWidth,
    columnOffsets,
    estimateColumnWidth,
    fitColumnWidth,
    FALLBACK_VIEWPORT_HEIGHT,
    growWidths,
    gutterWidth,
    drawnRange,
    HEADER_HEIGHT,
    ROW_HEIGHT,
    SAMPLE_ROWS,
    scrollBlock,
    scrollToReveal
} from './layout.ts';
import { moveFocus, type CellPosition, type NavigationKey } from './navigation.ts';
import { pasteWrites } from './paste.ts';
import { sortStateOf, type GridSort } from './sort.ts';
import type { ColumnRequest, FocusedCell, FocusRequest, GridColumn, GridMenuContext, GridRow } from './types.ts';
import { loadWholeCells, previewsNotice, type WholeCells } from './whole-cells.ts';

export interface DataGridProps {
    columns: readonly GridColumn[];
    rows: readonly GridRow[];
    label: string;
    /* Lets a cell be edited in place; the rows that are `locked` stay as they are. */
    editable?: boolean;
    /* The selected rows by key. Without it the grid keeps the selection itself. */
    selectedKeys?: ReadonlySet<string>;
    onSelectedKeysChange?(keys: ReadonlySet<string>): void;
    /* A cell was edited, or set to NULL or DEFAULT from its menu. `read` is the whole value the edit started from when the cell is a preview; without it nothing was read. */
    onCommit?(rowKey: string, column: number, value: EditValue, read?: Value): void;
    /* The whole value of a cell that is only a preview, which editing and copying need. Resolves `undefined` when it cannot be had, which cancels the edit. */
    loadValue?(rowKey: string, column: number): Promise<Value | undefined>;
    /* A copy that kept some values cut off, or a `selectionAction` that failed, which the grid has no place of its own to say. */
    onNotice?(notice: DatabaseNotice): void;
    /* The sorted columns by name, in order. Only shown unless `onSortsChange` is given, which is what makes the headers sort. */
    sorts?: readonly GridSort[];
    /* A header's menu picked a sort. The grid draws `rows` in the order given, so the handler orders them and passes `sorts` back. */
    onSortsChange?(sorts: readonly GridSort[]): void;
    onFocusedCellChange?(cell: FocusedCell | null): void;
    /* A cell editor opened or closed. What is typed in it reaches `onCommit` only once it closes, and is lost when `editable` goes off first. */
    onEditingChange?(editing: boolean): void;
    /* Delete or Backspace with rows selected. */
    onDeleteSelected?(): void;
    /* The table the rows come from, which "Copy as SQL INSERT" writes statements for, and whose engine quotes a list. Without it neither format is offered, and `text` of a selection rejects for both. */
    sqlTarget?: SqlTarget;
    /* Something the app does with the selected cells, drawn under Copy as. */
    selectionAction?: SelectionAction<GridSelection>;
    /* Items that filter or sort by the cell under the pointer, drawn under Copy as. Not drawn for a row number. */
    queryMenu?(context: GridMenuContext): ReactNode;
    /* Items for the end of the context menu of a cell or a row number, after the grid's own. */
    menu?(context: GridMenuContext): ReactNode;
    /* Mod+D on the selected rows, or on the row with the focus when none is selected. */
    onDuplicateRows?(rowKeys: readonly string[]): void;
    /* Runs on a Mod+click on a cell `canFollow` allows. */
    onFollow?(cell: FocusedCell): void;
    /* Without it every cell can be followed. */
    canFollow?(cell: FocusedCell): boolean;
    /* The block of cells the range covers, or `null` when no cell has focus. Told again when the block changes. */
    onRangeChange?(block: RangeBlock | null): void;
    /* The widths, hidden columns and pins to start from, by column name. Read when the columns first appear. */
    initialLayout?: GridLayout;
    /* A person resized, hid or pinned a column. */
    onLayoutChange?(layout: GridLayout): void;
    /* Puts the focus on a cell, whenever the object changes. */
    focusRequest?: FocusRequest | null;
    /* Changes with every page the rows come from. An open menu names its row by its place in the page, so it closes then. */
    pageVersion?: number;
    /* Picks a column and brings it into view, whenever the object changes. */
    columnRequest?: ColumnRequest | null;
    /* Drawn under the header while there are no rows. */
    empty?: ReactNode;
    className?: string;
    ref?: Ref<HTMLDivElement>;
}

/* What a copy takes: rows that need not stand together, and columns by index in the order drawn. */
interface Taken {
    readonly rows: readonly GridRow[];
    readonly columns: readonly number[];
}

interface MenuTarget {
    readonly row: number;
    /* `null` for the row number. */
    readonly column: number | null;
}

/* What the person did to the columns, kept while the same columns come back with new rows. */
interface Layout {
    signature: string;
    rows: readonly GridRow[];
    notation: NumberNotation;
    estimated: readonly number[];
    resized: Readonly<Record<number, number>>;
    view: ColumnView;
}

const NO_KEYS: ReadonlySet<string> = new Set();
const NO_SORTS: readonly GridSort[] = [];

function takesNull(column: GridColumn): boolean {
    return column.nullable !== false;
}

function takesDefault(column: GridColumn): boolean {
    return (column.defaultValue ?? null) !== null || column.autoIncrement === true;
}

function signatureOf(columns: readonly GridColumn[]): string {
    return columns.map((column) => column.name).join('\u0000');
}

function textOf(view: CellView): string {
    return view.suffix === undefined ? view.text : `${view.text} ${view.suffix}`;
}

function columnTexts(column: GridColumn, index: number, rows: readonly GridRow[], notation: NumberNotation): string[] {
    return rows.map((row) => textOf(cellView(row.cells[index] ?? null, column.kind, columnNotation(column, notation))));
}

function estimateWidths(columns: readonly GridColumn[], rows: readonly GridRow[], notation: NumberNotation): number[] {
    return columns.map((column, index) =>
        estimateColumnWidth(column.name, columnTexts(column, index, rows.slice(0, SAMPLE_ROWS), notation), column.primaryKey === true)
    );
}

/*
 * The table of the table view and of the console, and of any rows an app has on its own. It needs no
 * `DatabaseProvider`, only the `UIProvider` of `@adecore/ui`. Only the rows in view are drawn, at a fixed
 * height, inside a box as tall as all of them; the header and the row-number gutter stick to the edges
 * of the scroll box. Focus stays on that box and points at the cell with `aria-activedescendant`, so
 * a cell scrolled out of the window loses nothing.
 */
export function DataGrid({
    columns,
    rows,
    label,
    editable = false,
    selectedKeys,
    onSelectedKeysChange,
    onCommit,
    loadValue,
    onNotice,
    sorts,
    onSortsChange,
    onFocusedCellChange,
    onEditingChange,
    onDeleteSelected,
    sqlTarget,
    selectionAction,
    queryMenu,
    menu,
    onDuplicateRows,
    onFollow,
    canFollow,
    onRangeChange,
    initialLayout,
    onLayoutChange,
    focusRequest,
    columnRequest,
    pageVersion = 0,
    empty,
    className,
    ref
}: DataGridProps) {
    // A grid drawn without a `DatabaseProvider`, such as one over the rows of a file, still reads its words.
    useDatabaseResources();
    const { t } = useTranslation('database');
    const gridId = useId();
    const scroller = useRef<HTMLDivElement | null>(null);
    // The selected keys live in `selection`, which a caller may own; this keeps only where the next ⇧-click extends from, and in which page: rows of another one may have the same keys.
    const rowPick = useRef<Pick<ListSelection, 'anchor' | 'range'> & { readonly page: string }>({ ...NO_LIST_SELECTION, page: '' });
    const pressedInPopup = usePopupPress();
    const notation = useNumberNotation();
    // Set once an edit commits or cancels, so the blur that follows the input's removal does not commit it again.
    const settled = useRef(true);
    const editFromMenu = useRef(false);
    const dragging = useRef(false);
    const dragOrigin = useRef<CellPosition | null>(null);
    const reportFocus = useRef(onFocusedCellChange);
    const reportRange = useRef(onRangeChange);
    const reportLayout = useRef(onLayoutChange);
    const [measure, size] = useContentSize();
    const [scrolledBlock, setScrolledBlock] = useState(0);
    const [focused, setFocused] = useState<CellPosition | null>(null);
    const [rangeAnchor, setRangeAnchor] = useState<CellPosition | null>(null);
    const [columnSelection, setColumnSelection] = useState<ColumnSelection>(NO_COLUMN_SELECTION);
    // Whether a person last picked rows, which need not stand together, or cells. It decides what a copy takes.
    const [rowsPicked, setRowsPicked] = useState(false);
    const [menuTarget, setMenuTarget] = useState<MenuTarget | null>(null);
    const [menuVersion, setMenuVersion] = useState(pageVersion);
    const [editing, setEditing] = useState<CellEdit | null>(null);
    const [ownSelection, setOwnSelection] = useState<ReadonlySet<string>>(NO_KEYS);

    const [layout, setLayout] = useState<Layout>(() => ({
        signature: signatureOf(columns),
        rows,
        notation,
        estimated: estimateWidths(columns, rows, notation),
        ...restoreLayout(columns, initialLayout)
    }));

    if (menuVersion !== pageVersion) {
        setMenuVersion(pageVersion);
        setMenuTarget(null);
        setEditing(null);
    }

    const reportedLayout = useRef<GridLayout>(captureLayout(columns, layout));

    const signature = signatureOf(columns);
    let current = layout;

    if (layout.signature !== signature || layout.rows !== rows || layout.notation !== notation) {
        const same = layout.signature === signature;
        const estimated = estimateWidths(columns, rows, notation);

        current = {
            signature,
            rows,
            notation,
            estimated: same ? growWidths(layout.estimated, estimated) : estimated,
            ...(same ? { resized: layout.resized, view: layout.view } : restoreLayout(columns, initialLayout))
        };

        setLayout(current);

        // Cells and columns are picked by position, and another set of columns puts another one there.
        if (!same) {
            setFocused(null);
            setRangeAnchor(null);
            setColumnSelection(NO_COLUMN_SELECTION);
        }
    }

    // Kept by identity while nothing about the columns changes, since every drawn row compares them.
    const order = useMemo(() => displayOrder(columns.length, current.view), [columns.length, current.view]);
    const pinnedShown = pinnedCount(columns.length, current.view);
    const displayOf = useMemo(() => new Map(order.map((index, position) => [index, position])), [order]);

    const widths = useMemo(
        () => columns.map((_, index) => current.resized[index] ?? current.estimated[index] ?? clampColumnWidth(0)),
        [columns, current.resized, current.estimated]
    );

    const shownWidths = useMemo(() => order.map((index) => widths[index]!), [order, widths]);
    const offsets = columnOffsets(shownWidths);
    const gutter = gutterWidth(rows.length);
    const totalWidth = gutter + shownWidths.reduce((sum, width) => sum + width, 0);
    const pinnedWidth = shownWidths.slice(0, pinnedShown).reduce((sum, width) => sum + width, 0);
    const viewportHeight = size.height > 0 ? size.height : FALLBACK_VIEWPORT_HEIGHT;
    const range = drawnRange(scrolledBlock, viewportHeight, rows.length);
    const selection = selectedKeys ?? ownSelection;

    const isShown = (position: CellPosition | null): position is CellPosition =>
        position !== null && position.row < rows.length && displayOf.has(position.column);

    const focusCell = isShown(focused) ? focused : null;
    const anchorCell = isShown(rangeAnchor) ? rangeAnchor : null;

    const toDisplay = (position: CellPosition): CellPosition => ({ row: position.row, column: displayOf.get(position.column)! });

    const fromDisplay = (position: CellPosition): CellPosition => ({ row: position.row, column: order[position.column]! });

    const rect = focusCell === null ? null : rectBetween(toDisplay(anchorCell ?? focusCell), toDisplay(focusCell));
    const page = Math.max(1, Math.floor((viewportHeight - HEADER_HEIGHT) / ROW_HEIGHT));
    const sortable = onSortsChange !== undefined;
    const sortList = sorts ?? NO_SORTS;
    const focusedRowKey = focusCell === null ? null : (rows[focusCell.row]?.key ?? null);
    const focusedColumn = focusCell?.column ?? -1;
    const pickedColumns = useMemo(() => shownSelection(columnSelection, order), [columnSelection, order]);
    const pickedSet = useMemo(() => new Set(pickedColumns), [pickedColumns]);
    const columnBlock: RangeBlock | null = pickedColumns.length > 0 && rows.length > 0 ? { top: 0, bottom: rows.length - 1, columns: pickedColumns } : null;
    const cellBlock: RangeBlock | null = rect === null ? null : { top: rect.top, bottom: rect.bottom, columns: order.slice(rect.left, rect.right + 1) };
    const block = columnBlock ?? cellBlock;
    const blockKey = block === null ? '' : `${block.top}:${block.bottom}:${block.columns.join(',')}`;

    // An edit names its row by position, so it ends once edits stop, such as while the rows are replaced.
    if (editing !== null && !editable) {
        setEditing(null);
    }

    useReportDirty(editing !== null, onEditingChange);

    const headerId = (column: number): string => `${gridId}-h-${column}`;

    const enumTypes = useMemo(() => columns.map((column) => parseEnumType(column.type)), [columns]);

    useEffect(() => {
        reportFocus.current = onFocusedCellChange;
        reportRange.current = onRangeChange;
        reportLayout.current = onLayoutChange;
    });

    useEffect(() => {
        const captured = captureLayout(columns, current);

        if (!sameLayout(captured, reportedLayout.current)) {
            reportedLayout.current = captured;
            reportLayout.current?.(captured);
        }
    }, [columns, current]);

    useEffect(() => {
        reportFocus.current?.(focusedRowKey === null ? null : { rowKey: focusedRowKey, column: focusedColumn });
    }, [focusedRowKey, focusedColumn]);

    useEffect(() => {
        if (blockKey === '') {
            reportRange.current?.(null);

            return;
        }

        const [top, bottom, list] = blockKey.split(':');
        reportRange.current?.({ top: Number(top), bottom: Number(bottom), columns: list!.split(',').map(Number) });
    }, [blockKey]);

    useEffect(() => {
        const stop = (): void => {
            dragging.current = false;
        };

        window.addEventListener('pointerup', stop);
        window.addEventListener('pointercancel', stop);

        return () => {
            window.removeEventListener('pointerup', stop);
            window.removeEventListener('pointercancel', stop);
        };
    }, []);

    const attach = useCallback(
        (node: HTMLDivElement | null) => {
            scroller.current = node;
            measure(node);
            assignRef(ref, node);
        },
        [measure, ref]
    );

    const cellId = (row: number, column: number): string => cellIdOf(gridId, row, column);

    /* Whether a value may be written over the cell, which needs nothing of what it holds now. */
    const canWrite = (position: CellPosition): boolean => {
        const row = rows[position.row];
        const column = columns[position.column];

        return editable && row !== undefined && column !== undefined && row.locked !== true && row.state !== 'deleted' && column.readOnly !== true;
    };

    const canEdit = (position: CellPosition): boolean =>
        canWrite(position) && (!isPreview(rows[position.row]?.cells[position.column] ?? null) || loadValue !== undefined);

    const blockHolds = (position: CellPosition): boolean =>
        block !== null && position.row >= block.top && position.row <= block.bottom && block.columns.includes(position.column);

    /* The cells a value written to one cell goes to: the whole selected block when that cell lies in it. */
    const fillTargets = (position: CellPosition): CellPosition[] => {
        if (block === null || !blockHolds(position)) {
            return [position];
        }

        return Array.from({ length: block.bottom - block.top + 1 }, (_, offset) => block.columns.map((column) => ({ row: block.top + offset, column }))).flat();
    };

    /* Writes into every cell that takes a write, skipping a cell `valueFor` has no value for. */
    const writeCells = <Target extends CellPosition>(
        targets: readonly Target[],
        valueFor: (target: Target, column: GridColumn) => EditValue | undefined
    ): void => {
        for (const target of targets) {
            const row = rows[target.row];
            const column = columns[target.column];
            const value = row === undefined || column === undefined || !canWrite(target) ? undefined : valueFor(target, column);

            if (row !== undefined && value !== undefined) {
                onCommit?.(row.key, target.column, value, target.row === editing?.row && target.column === editing.column ? editing.read : undefined);
            }
        }
    };

    const revealColumn = (column: number): void => {
        const element = scroller.current;
        const at = displayOf.get(column);

        if (element === null || at === undefined || at < pinnedShown) {
            return;
        }

        const left = scrollToReveal(gutter + (offsets[at] ?? 0), shownWidths[at] ?? 0, element.scrollLeft, element.clientWidth, gutter + pinnedWidth);

        if (left !== element.scrollLeft) {
            element.scrollLeft = left;
        }
    };

    const reveal = (position: CellPosition): void => {
        const element = scroller.current;

        if (element === null) {
            return;
        }

        const top = scrollToReveal(HEADER_HEIGHT + position.row * ROW_HEIGHT, ROW_HEIGHT, element.scrollTop, element.clientHeight, HEADER_HEIGHT);

        if (top !== element.scrollTop) {
            element.scrollTop = top;
        }

        revealColumn(position.column);
    };

    const pickColumn = (column: number, click = { shiftKey: false, mod: false }): void => {
        setRowsPicked(false);
        setColumnSelection((now) => selectColumn(now, order, column, click));
        setRangeAnchor(null);
    };

    /* With `extend` the range grows from where it started; otherwise the cell stands alone. */
    const focusAt = (position: CellPosition, extend = false): void => {
        setRowsPicked(false);
        setColumnSelection(NO_COLUMN_SELECTION);
        setRangeAnchor(extend && focusCell !== null ? (anchorCell ?? focusCell) : null);
        setFocused(position);
        reveal(position);
    };

    useEffect(() => {
        if (focusRequest === null || focusRequest === undefined) {
            return;
        }

        const index = rows.findIndex((row) => row.key === focusRequest.rowKey);

        if (index >= 0) {
            // A focus request is a command from the owner, so it lands in the state the grid keeps itself.
            // oxlint-disable-next-line react/set-state-in-effect
            focusAt({ row: index, column: focusRequest.column });

            if (focusRequest.quiet !== true) {
                scroller.current?.focus();
            }
        }
        // Only a new request moves the focus; the rows changing under a request already handled must not.
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [focusRequest]);

    useEffect(() => {
        if (columnRequest !== null && columnRequest !== undefined && displayOf.has(columnRequest.column)) {
            // oxlint-disable-next-line react/set-state-in-effect
            pickColumn(columnRequest.column);
            revealColumn(columnRequest.column);
            scroller.current?.focus();
        }
        // Only a new request moves the pick; the columns changing under a request already handled must not.
        // oxlint-disable-next-line react-hooks/exhaustive-deps
    }, [columnRequest]);

    const step = (from: CellPosition | null, input: NavigationKey): CellPosition | null => {
        const next = moveFocus(isShown(from) ? toDisplay(from) : null, input, { rows: rows.length, columns: order.length, page });

        return next === null ? null : fromDisplay(next);
    };

    const setSelection = (next: ReadonlySet<string>): void => {
        if (selectedKeys === undefined) {
            setOwnSelection(next);
        }

        onSelectedKeysChange?.(next);
    };

    /* With `fill` the value goes to the whole selected block once it is committed. */
    const beginEdit = async (position: CellPosition, fill = false): Promise<void> => {
        const row = rows[position.row];

        if (row === undefined || !canEdit(position)) {
            return;
        }

        const cell = row.cells[position.column] ?? null;
        settled.current = false;

        if (!isPreview(cell)) {
            const text = draftOf(cell);
            setEditing({ ...position, draft: text, initial: text, loading: false, fill });

            return;
        }

        const started: CellEdit = { ...position, draft: '', initial: '', loading: true, fill };
        setEditing(started);
        const value = await loadValue?.(row.key, position.column).catch(() => undefined);

        setEditing((now) => {
            // The same place may be edited again by now, in another page or after a cancel.
            if (now !== started) {
                return now;
            }

            if (value === undefined) {
                return null;
            }

            const text = draftOf(value);

            return { ...started, draft: text, initial: text, loading: false, read: value };
        });
    };

    /* `fill` (Mod+Enter) sends the value to the whole selected block, as an edit started for the block does. */
    const finishEdit = (commit: boolean, move?: EditMove, fill = false): void => {
        if (editing === null || settled.current) {
            return;
        }

        settled.current = true;
        const column = columns[editing.column];
        const row = rows[editing.row];

        if (commit && !editing.loading && column !== undefined && row !== undefined) {
            if (fill || editing.fill) {
                writeCells(fillTargets(editing), (_, target) => parseDraft(editing.draft, target.kind));
            } else if (editing.draft !== editing.initial) {
                onCommit?.(row.key, editing.column, parseDraft(editing.draft, column.kind), editing.read);
            }
        }

        setEditing(null);
        scroller.current?.focus();

        if (move !== undefined) {
            const next = step(editing, { key: 'Tab', shiftKey: move === 'previous', mod: false });

            if (next !== null) {
                focusAt(next);
            }
        }
    };

    const finishPick = (result: { readonly value: string | null } | undefined): void => {
        if (editing === null || settled.current) {
            return;
        }

        settled.current = true;
        const row = rows[editing.row];
        const before = row?.cells[editing.column] ?? null;

        if (result !== undefined && editing.fill) {
            writeCells(fillTargets(editing), () => result.value);
        } else if (result !== undefined && row !== undefined && result.value !== before) {
            onCommit?.(row.key, editing.column, result.value);
        }

        setEditing(null);
        scroller.current?.focus();
    };

    const followCell = (cell: FocusedCell): boolean => onFollow !== undefined && (canFollow?.(cell) ?? true);

    const menuCell: CellPosition | null = menuTarget === null || menuTarget.column === null ? null : { row: menuTarget.row, column: menuTarget.column };

    /* NULL and DEFAULT from the menu go to every cell of the block whose column takes them. */
    const commitValue = (value: null | { readonly kind: 'default' }): void => {
        if (menuCell !== null) {
            writeCells(fillTargets(menuCell), (_, column) => ((value === null ? takesNull(column) : takesDefault(column)) ? value : undefined));
        }
    };

    const pasteText = (text: string): void => {
        if (focusCell === null) {
            return;
        }

        const target = block !== null && blockHolds(focusCell) ? block : { top: focusCell.row, bottom: focusCell.row, columns: [focusCell.column] };
        writeCells(pasteWrites(text, target), (write, column) => parseDraft(write.text, column.kind));
    };

    const handlePaste = (event: ClipboardEvent<HTMLDivElement>): void => {
        if (event.target !== event.currentTarget || editing !== null || !editable || onCommit === undefined) {
            return;
        }

        event.preventDefault();
        pasteText(event.clipboardData.getData('text/plain'));
    };

    const wholeCellsOf = (shown: readonly GridRow[], indexes: readonly number[]): Promise<WholeCells> =>
        loadWholeCells(
            shown.map((row) => indexes.map((index) => row.cells[index] ?? null)),
            loadValue === undefined ? undefined : (row, column) => loadValue(shown[row]!.key, indexes[column]!)
        );

    const copyWhole = async (text: string, whole: WholeCells): Promise<void> => {
        const notice = previewsNotice(whole, t);

        if (notice !== null) {
            onNotice?.(notice);
        }

        await copyText(text);
    };

    /* The rows and columns a copy takes: the picked rows whole, else the block of cells. */
    const pickedRows = rowsPicked ? rows.filter((row) => selection.has(row.key)) : [];

    const taken: Taken | null =
        pickedRows.length > 0 && order.length > 0
            ? { rows: pickedRows, columns: order }
            : block === null
              ? null
              : { rows: rows.slice(block.top, block.bottom + 1), columns: block.columns };

    const textOf = async (cells: Taken, format: CopyFormat): Promise<{ text: string; whole: WholeCells }> => {
        // The menu leaves these formats out, but an app may ask for one. Said before any value is loaded for it.
        if (!copyFormatsFor(sqlTarget).includes(format)) {
            throw new Error(`The format '${format}' needs the sqlTarget of the grid, which says how to quote.`);
        }

        const whole = await wholeCellsOf(cells.rows, cells.columns);

        const text = formatCopy(format, {
            columns: cells.columns.map((index) => ({ name: columns[index]!.name, kind: columns[index]!.kind })),
            rows: whole.rows,
            target: sqlTarget
        });

        return { text, whole };
    };

    const copyAs = async (format: CopyFormat): Promise<void> => {
        if (taken !== null) {
            const { text, whole } = await textOf(taken, format);
            await copyWhole(text, whole);
        }
    };

    const gridSelection: GridSelection | null =
        taken === null || selectionAction === undefined
            ? null
            : {
                  columns: taken.columns.map((index) => ({ name: columns[index]!.name, type: columns[index]!.type, kind: columns[index]!.kind })),
                  rowCount: taken.rows.length,
                  text: async (format, { maxRows = Infinity } = {}) => {
                      const { text, whole } = await textOf({ ...taken, rows: taken.rows.slice(0, Math.max(0, maxRows)) }, format);

                      return { text, previews: whole.previews };
                  }
              };

    const runOnSelection = (): void => {
        const cell = focusCell === null ? null : document.getElementById(cellId(focusCell.row, focusCell.column));

        const anchor = cell ?? scroller.current;

        if (gridSelection !== null && anchor !== null) {
            void runSelectionAction(() => selectionAction?.run(gridSelection, anchor), onNotice, t);
        }
    };

    const copyOne = async (row: GridRow, column: number): Promise<void> => {
        const whole = await wholeCellsOf([row], [column]);
        await copyWhole(copyTextOf(whole.rows[0]?.[0] ?? null), whole);
    };

    /* One cell copies as it reads; a block copies as TSV, which a spreadsheet pastes into cells. */
    const copyRange = (): void => {
        if (taken !== null && taken.rows.length === 1 && taken.columns.length === 1) {
            void copyOne(taken.rows[0]!, taken.columns[0]!);
        } else {
            void copyAs('tsv');
        }
    };

    const copyCell = (): void => {
        const row = menuCell === null ? undefined : rows[menuCell.row];

        if (menuCell !== null && row !== undefined) {
            void copyOne(row, menuCell.column);
        }
    };

    const selectAll = (): void => {
        const all = fullRect(rows.length, order.length);

        if (all !== null) {
            setRowsPicked(false);
            setColumnSelection(NO_COLUMN_SELECTION);
            setRangeAnchor(fromDisplay({ row: all.top, column: all.left }));
            setFocused(fromDisplay({ row: all.bottom, column: all.right }));
        }
    };

    const selectRowAt = (index: number, gesture: SelectionGesture): void => {
        const key = rows[index]?.key;

        if (key === undefined) {
            return;
        }

        const keys = rows.map((row) => row.key);
        const pageKey = `${pageVersion}:${signature}`;
        const { anchor, range: picked } = rowPick.current.page === pageKey ? rowPick.current : NO_LIST_SELECTION;
        const result = selectInList(keys, { keys: [...selection], anchor, range: picked }, key, gesture);

        rowPick.current = { anchor: result.anchor, range: result.range, page: pageKey };
        setSelection(new Set(result.keys));
        setRowsPicked(true);
        setColumnSelection(NO_COLUMN_SELECTION);

        if (gesture === 'toggle') {
            // The block of an earlier pick would stay drawn over rows that are not picked any more.
            setRangeAnchor(null);
        } else if (order.length > 0) {
            setRangeAnchor({ row: keys.indexOf(result.anchor ?? key), column: order[order.length - 1]! });
            setFocused({ row: index, column: order[0]! });
        }
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        if (event.target !== event.currentTarget) {
            return;
        }

        if (
            editing === null &&
            gridSelection !== null &&
            selectionAction?.shortcut !== undefined &&
            matchesShortcut(selectionAction.shortcut, event.nativeEvent, isApplePlatform())
        ) {
            event.preventDefault();
            runOnSelection();

            return;
        }

        if (event.altKey) {
            return;
        }

        if (editing !== null) {
            if (event.key === 'Escape') {
                finishEdit(false);
            }

            return;
        }

        const mod = isModHeld(event, isApplePlatform());
        const key = event.key.toLowerCase();

        if (mod && key === 'c') {
            event.preventDefault();
            copyRange();
        } else if (mod && key === 'a') {
            event.preventDefault();
            selectAll();
        } else if (mod && key === 'd' && onDuplicateRows !== undefined) {
            event.preventDefault();

            const keys =
                selection.size > 0 ? rows.filter((row) => selection.has(row.key)).map((row) => row.key) : focusedRowKey === null ? [] : [focusedRowKey];

            if (keys.length > 0) {
                onDuplicateRows(keys);
            }
        } else if ((event.key === 'Enter' || event.key === 'F2') && focusCell !== null) {
            event.preventDefault();
            void beginEdit(focusCell, mod && event.key === 'Enter');
        } else if (event.key === ' ' && event.shiftKey && focusCell !== null) {
            event.preventDefault();
            selectRowAt(focusCell.row, mod ? 'toggle' : 'only');
        } else if ((event.key === 'Delete' || event.key === 'Backspace') && onDeleteSelected !== undefined && selection.size > 0) {
            event.preventDefault();
            onDeleteSelected();
        } else if (event.key === 'Escape' && (anchorCell !== null || columnSelection.columns.size > 0)) {
            setRangeAnchor(null);
            setColumnSelection(NO_COLUMN_SELECTION);
        } else {
            const next = step(focusCell, { key: event.key, shiftKey: event.shiftKey, mod });

            if (next !== null) {
                event.preventDefault();
                focusAt(next, event.shiftKey && event.key !== 'Tab');
            }
        }
    };

    const pressCell = (event: PointerEvent, position: CellPosition, isEditing: boolean): void => {
        const apple = isApplePlatform();

        // Ctrl+click opens the context menu on macOS, and the browser sends its press as one of the primary button.
        if (event.button !== 0 || isEditing || (apple && event.ctrlKey)) {
            return;
        }

        const row = rows[position.row];

        if (row !== undefined && isModHeld(event, apple) && followCell({ rowKey: row.key, column: position.column })) {
            focusAt(position);
            onFollow?.({ rowKey: row.key, column: position.column });

            return;
        }

        const extend = event.shiftKey && focusCell !== null;
        dragOrigin.current = extend ? (anchorCell ?? focusCell) : position;
        dragging.current = true;
        focusAt(position, extend);
    };

    const dragTo = (position: CellPosition): void => {
        if (dragging.current && dragOrigin.current !== null) {
            setRowsPicked(false);
            setRangeAnchor(dragOrigin.current);
            setFocused(position);
        }
    };

    const openCellMenu = (position: CellPosition): void => {
        const row = rows[position.row];

        if (!blockHolds(position)) {
            focusAt(position);
        }

        // The menu of a cell in a picked row is about the picked rows still.
        setRowsPicked(rowsPicked && row !== undefined && selection.has(row.key));

        setMenuTarget(position);
    };

    const openRowMenu = (index: number): void => {
        const row = rows[index];

        if (row !== undefined && !selection.has(row.key)) {
            selectRowAt(index, 'only');
        }

        setRowsPicked(true);
        setMenuTarget({ row: index, column: null });
    };

    const resizeColumn = (index: number, width: number): void => {
        setLayout((now) => ({ ...now, resized: { ...now.resized, [index]: width } }));
    };

    const fitColumn = (index: number): void => {
        const column = columns[index];

        if (column !== undefined) {
            resizeColumn(index, fitColumnWidth(column.name, columnTexts(column, index, rows, notation), column.primaryKey === true));
        }
    };

    const changeView = (change: (view: ColumnView) => ColumnView): void => {
        setLayout((now) => ({ ...now, view: change(now.view) }));
    };

    const headerActions: HeaderActions = {
        onSelect: (index, click) => {
            if (!pressedInPopup()) {
                pickColumn(index, click);
            }
        },
        onSortDirection: (index, direction) => onSortsChange?.([{ column: columns[index]!.name, direction }]),
        onClearSort: () => onSortsChange?.([]),
        onResize: resizeColumn,
        onFit: fitColumn,
        onHide: (index) => changeView((view) => hideColumn(view, index)),
        onShowAll: () => changeView(showAllColumns),
        onTogglePin: (index) => changeView((view) => togglePin(view, index))
    };

    const look = useMemo(
        (): RowLook => ({
            gridId,
            columns,
            order,
            widths: shownWidths,
            pinnedShown,
            gutter,
            notation,
            enumTypes,
            picked: pickedSet,
            loadingLabel: t('grid.loadingValue')
        }),
        [gridId, columns, order, shownWidths, pinnedShown, gutter, notation, enumTypes, pickedSet, t]
    );

    const stablePressCell = useStableCallback(pressCell);
    const stableDragTo = useStableCallback(dragTo);
    const stableBeginEdit = useStableCallback((position: CellPosition) => void beginEdit(position));
    const stableOpenCellMenu = useStableCallback(openCellMenu);

    const stablePressRowNumber = useStableCallback((index: number, event: MouseEvent) => {
        if (!pressedInPopup()) {
            selectRowAt(index, selectionGestureOf(event, isApplePlatform()));
        }
    });

    const stableOpenRowMenu = useStableCallback(openRowMenu);
    const stableFinishPick = useStableCallback(finishPick);
    const stableFinishEdit = useStableCallback(finishEdit);

    const rowActions = useMemo(
        (): RowActions => ({
            pressCell: stablePressCell,
            dragTo: stableDragTo,
            beginEdit: stableBeginEdit,
            openCellMenu: stableOpenCellMenu,
            pressRowNumber: stablePressRowNumber,
            openRowMenu: stableOpenRowMenu,
            finishPick: stableFinishPick,
            finishEdit: stableFinishEdit,
            changeDraft: (draft) => setEditing((now) => (now === null ? now : { ...now, draft }))
        }),
        [stablePressCell, stableDragTo, stableBeginEdit, stableOpenCellMenu, stablePressRowNumber, stableOpenRowMenu, stableFinishPick, stableFinishEdit]
    );

    const renderRow = (index: number): ReactNode => {
        const row = rows[index]!;
        const inRect = columnBlock === null && rect !== null && index >= rect.top && index <= rect.bottom;

        return (
            <GridRowView
                key={row.key}
                row={row}
                index={index}
                selected={selection.has(row.key)}
                focusedColumn={focusCell !== null && focusCell.row === index ? focusCell.column : -1}
                rangeStart={inRect ? rect.left : -1}
                rangeEnd={inRect ? rect.right : -1}
                editing={editing !== null && editing.row === index ? editing : null}
                look={look}
                actions={rowActions}
            />
        );
    };

    const headerCells = order.map((columnIndex, position) => {
        const column = columns[columnIndex]!;

        return (
            <GridHeaderCell
                key={columnIndex}
                column={column}
                index={columnIndex}
                position={position}
                width={shownWidths[position]!}
                sortable={sortable}
                selected={pickedSet.has(columnIndex)}
                id={headerId(columnIndex)}
                sort={sortable ? sortStateOf(sortList, column.name) : null}
                multipleSorts={sortList.length > 1}
                hasSorts={sortList.length > 0}
                pinned={position < pinnedShown}
                lastPinned={position === pinnedShown - 1}
                last={position === order.length - 1}
                hasHidden={current.view.hidden.size > 0}
                canHide={order.length > 1}
                actions={headerActions}
            />
        );
    });

    const menuRow = menuTarget === null ? undefined : rows[menuTarget.row];
    const menuTargets = menuCell === null ? [] : fillTargets(menuCell).filter(canWrite);
    const menuColumns = menuTargets.map((target) => columns[target.column]!);
    const fillCount = menuCell !== null && blockHolds(menuCell) && block !== null ? blockSize(block) : 1;
    const menuRowKeys =
        menuRow === undefined ? [] : selection.has(menuRow.key) ? rows.filter((row) => selection.has(row.key)).map((row) => row.key) : [menuRow.key];

    /* The selected cells in the menu's column: the picked rows, else the block's rows when the block holds the cell. */
    const menuCells = (): FocusedCell[] => {
        if (menuCell === null || menuRow === undefined) {
            return [];
        }

        if (!rowsPicked && block !== null && blockHolds(menuCell)) {
            return rows.slice(block.top, block.bottom + 1).map((row) => ({ rowKey: row.key, column: menuCell.column }));
        }

        return menuRowKeys.map((rowKey) => ({ rowKey, column: menuCell.column }));
    };

    const menuContext: GridMenuContext | null =
        menuRow === undefined || menuTarget === null
            ? null
            : {
                  rowKeys: menuRowKeys,
                  cell: menuTarget.column === null ? null : { rowKey: menuRow.key, column: menuTarget.column },
                  cells: menuCells()
              };

    const editBlock = (): void => {
        if (menuCell !== null) {
            editFromMenu.current = true;
            void beginEdit(menuCell, true);
        }
    };

    /* The editor an item opened takes the focus; handing it back to the grid would blur and commit it at once. */
    const menuFinalFocus = (): boolean => {
        const back = !editFromMenu.current;
        editFromMenu.current = false;

        return back;
    };

    return (
        <ScrollArea
            axis="both"
            viewportRef={attach}
            role="grid"
            aria-label={label}
            aria-rowcount={rows.length + 1}
            aria-colcount={order.length + 1}
            aria-activedescendant={
                pickedColumns.length > 0 ? headerId(pickedColumns[0]!) : focusCell === null ? undefined : cellId(focusCell.row, focusCell.column)
            }
            tabIndex={0}
            className={clsx('flex-1 bg-surface text-text', className)}
            viewportClassName="group/grid relative outline-none"
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onScroll={(event) => setScrolledBlock(scrollBlock(event.currentTarget.scrollTop - HEADER_HEIGHT))}
        >
            <div className="relative min-w-full" style={{ width: totalWidth }}>
                <div role="row" aria-rowindex={1} className="sticky top-0 z-20 flex w-full border-b border-border bg-surface" style={{ height: HEADER_HEIGHT }}>
                    <div className={PINNED_GROUP}>
                        <div className="shrink-0 border-r border-border bg-surface bg-clip-border" style={{ width: gutter }} />
                        {headerCells.slice(0, pinnedShown)}
                    </div>
                    {headerCells.slice(pinnedShown)}
                </div>
                <ContextMenu.Root key={pageVersion}>
                    <ContextMenu.Trigger role="rowgroup" className="relative" style={{ height: rows.length * ROW_HEIGHT }}>
                        {Array.from({ length: range.end - range.start }, (_, offset) => renderRow(range.start + offset))}
                    </ContextMenu.Trigger>
                    <ContextMenu.Popup finalFocus={menuFinalFocus}>
                        <ContextMenu.Item disabled={menuCell === null} onClick={copyCell}>
                            <Icon icon={Copy} size={14} />
                            {t('grid.copyValue')}
                            <Kbd shortcut={EDIT_SHORTCUTS.copy} />
                        </ContextMenu.Item>
                        <CopyAsMenu disabled={taken === null} formats={copyFormatsFor(sqlTarget)} onCopy={(format) => void copyAs(format)} />
                        {selectionAction !== undefined && gridSelection !== null && (
                            <ContextMenu.Item onClick={runOnSelection}>
                                {selectionAction.icon !== undefined && <Icon icon={selectionAction.icon} size={14} />}
                                {selectionAction.label(gridSelection)}
                                {selectionAction.shortcut !== undefined && <Kbd shortcut={selectionAction.shortcut} />}
                            </ContextMenu.Item>
                        )}
                        {menuContext !== null && menuCell !== null && queryMenu !== undefined && (
                            <>
                                <ContextMenu.Separator />
                                {queryMenu(menuContext)}
                            </>
                        )}
                        <ContextMenu.Separator />
                        {editable && menuCell !== null && (
                            <>
                                {fillCount > 1 && (
                                    <ContextMenu.Item disabled={!canEdit(menuCell)} onClick={editBlock}>
                                        <Icon icon={PencilLine} size={14} />
                                        {t('grid.editCells', { count: fillCount, formatted: formatNumber(fillCount) })}
                                        <Kbd shortcut={KEY_SHORTCUTS.modEnter} />
                                    </ContextMenu.Item>
                                )}
                                <ContextMenu.Item disabled={!menuColumns.some(takesNull)} onClick={() => commitValue(null)}>
                                    <Icon icon={Ban} size={14} />
                                    {t('grid.setNull')}
                                </ContextMenu.Item>
                                {menuColumns.some(takesDefault) && (
                                    <ContextMenu.Item onClick={() => commitValue({ kind: 'default' })}>
                                        <Icon icon={RotateCcw} size={14} />
                                        {t('grid.setDefault')}
                                    </ContextMenu.Item>
                                )}
                            </>
                        )}
                        <ContextMenu.Separator />
                        {menuContext !== null && menu?.(menuContext)}
                    </ContextMenu.Popup>
                </ContextMenu.Root>
                {rows.length === 0 && empty !== undefined && <div className="sticky left-0 w-fit px-4 py-6 text-xs text-text-muted">{empty}</div>}
            </div>
        </ScrollArea>
    );
}
