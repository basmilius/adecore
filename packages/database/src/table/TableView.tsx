import {
    Banner,
    Button,
    ContextMenu,
    Icon,
    isApplePlatform,
    Kbd,
    KEY_SHORTCUTS,
    matchesShortcut,
    messageOf,
    PanelEmpty,
    PromptDialog,
    shortcut,
    Spinner
} from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import type { TFunction } from 'i18next';
import { ArrowDownWideNarrow, ArrowUpRight, CircleAlert, CircleCheck, CopyPlus, Download, Filter, FilterX, Trash2, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { DatabaseNotice } from '../actions.ts';
import {
    gridSelectionAction,
    useDatabaseAction,
    useDatabaseClient,
    useDatabaseFiles,
    useDatabaseNotice,
    useDatabaseSelectionAction,
    useDatabaseStorage
} from '../client-context.ts';
import { DatabaseRequestError, type Connection, type SchemaChange } from '../client/types.ts';
import { aggregateBlock, blockSize, type RangeBlock } from '../grid/aggregates.ts';
import { DataGrid } from '../grid/DataGrid.tsx';
import type { GridSort } from '../grid/sort.ts';
import type { ColumnRequest, FocusedCell, FocusRequest, GridMenuContext } from '../grid/types.ts';
import { ValueDock } from '../grid/ValueDock.tsx';
import { loadWholeCells } from '../grid/whole-cells.ts';
import { valueOfCell, type EditValue, type RowChange, type TableStructure, type Value } from '../protocol/index.ts';
import type { LiteralValue, SqlTarget } from '../sql.ts';
import { parseStoredSize } from '../stored-size.ts';
import { useReportDirty } from '../use-report-dirty.ts';
import { isSameName, useRowsChange, useSchemaChange } from '../use-schema-change.ts';
import { useStableCallback } from '../use-stable-callback.ts';
import {
    addChip,
    cellsChip,
    chipsFromQuery,
    chipsToOrderBy,
    chipsToWhere,
    FOCUS_SHORTCUT,
    shorten,
    sortsOf,
    toggleSort,
    withSorts,
    type Chip,
    type CommandColumn,
    type FilterChip
} from './command-field.ts';
import { findEditConflicts, isSettled, type EditConflict } from './edit-conflicts.ts';
import { buildGridColumns, buildGridRows, cloneValues, isCopied, parseRowKey } from './grid-rows.ts';
import { importableColumns } from './import-mapping.ts';
import { ImportDialog } from './ImportDialog.tsx';
import { layoutStorageKey } from './layout-store.ts';
import { addOutsideChange, type OutsideChange } from './outside-change.ts';
import { ConflictBanner, OutsideBanner, UncheckedBanner } from './OutsideBanners.tsx';
import { DEFAULT_PAGE_SIZE, lastPageOffset, pageBounds } from './paging.ts';
import {
    addInsertWith,
    describeKey,
    dropEdits,
    emptyPending,
    hasRowChanges,
    markDeleted,
    pendingCount,
    removeInsert,
    revertRows,
    rowKeyOf,
    setEdit,
    setInsertValue,
    toRowChanges,
    type PendingChanges,
    type RowSelectionRefs
} from './pending.ts';
import { RecordView } from './RecordView.tsx';
import { foreignKeyOf, referenceOf, type Reference } from './references.ts';
import { TableStatusBar } from './TableStatusBar.tsx';
import { TableToolbar } from './TableToolbar.tsx';
import { useStoredLayout } from './useStoredLayout.ts';
import { useTablePage, type TablePage } from './useTablePage.ts';
import { useTableTransfer, type TransferNotice } from './useTableTransfer.ts';

/* Where the width of the record view is kept, in pixels, for every table. */
const RECORD_WIDTH_KEY = 'database:record-view';
const RECORD_WIDTH = 360;

export interface TableViewProps {
    connection: Connection;
    schema: string;
    table: string;
    /* The app's own content at the start of the toolbar, such as where the table is; the view draws the separators around the command field. */
    toolbarStart?: ReactNode;
    /* The filters the view starts with, such as the condition of a jump along a foreign key. They win over the ones remembered. */
    defaultWhere?: string;
    defaultOrderBy?: string;
    onDirtyChange?(dirty: boolean): void;
    className?: string;
    ref?: Ref<HTMLDivElement>;
}

interface Filters {
    where: string;
    orderBy: string;
}

const NO_KEYS: ReadonlySet<string> = new Set();

function readOnlyReasonOf(connection: Connection, structure: TableStructure | null, t: TFunction<'database'>): string | null {
    if (connection.config.readOnly === true) {
        return t('table.readOnly.connection');
    }

    if (structure?.kind === 'view') {
        return t('table.readOnly.view');
    }

    if (structure !== null && structure.rowKey === null) {
        return t('table.readOnly.noKey');
    }

    return null;
}

function transferText(found: TransferNotice, t: TFunction<'database'>): string {
    switch (found.kind) {
        case 'exporting':
            return t('table.export.running', { format: found.format.toUpperCase() });
        case 'exported':
            return t('table.export.done', { count: found.rows, rows: formatNumber(found.rows) });
        case 'imported':
            return t('table.import.done', { count: found.rows, rows: formatNumber(found.rows) });
        case 'failed':
            return found.message;
    }
}

const MENU_VALUE_LENGTH = 40;

const DUPLICATE_ROWS = shortcut('Mod+D');

/* How often a submit reads the edited cells while the table changes under it. After that a person chooses, since a write goes by the row key alone and would replace what nobody read. */
const MAX_CONFLICT_CHECKS = 3;

/*
 * The rows of one table: read a page at a time, filtered and sorted with SQL a person types, and
 * editable in place. Changes pile up as pending and go to the server together on Submit.
 */
export function TableView({ connection, schema, table, toolbarStart, defaultWhere, defaultOrderBy, onDirtyChange, className, ref }: TableViewProps) {
    // A new table, or the same one asked for with other filters, starts from nothing: no page, no pending change.
    // So does a connection that points elsewhere, or the changes made on one database go to another.
    return (
        <TableBody
            key={JSON.stringify([connection.id, connection.config, schema, table, defaultWhere ?? '', defaultOrderBy ?? ''])}
            connection={connection}
            schema={schema}
            table={table}
            toolbarStart={toolbarStart}
            defaultWhere={defaultWhere}
            defaultOrderBy={defaultOrderBy}
            onDirtyChange={onDirtyChange}
            className={className}
            ref={ref}
        />
    );
}

function TableBody({ connection, schema, table, toolbarStart, defaultWhere, defaultOrderBy, onDirtyChange, className, ref }: TableViewProps) {
    const { t } = useTranslation('database');
    const client = useDatabaseClient();
    const onAction = useDatabaseAction();
    const onNotice = useDatabaseNotice();
    const files = useDatabaseFiles();
    const storage = useDatabaseStorage();
    const selectionAction = useDatabaseSelectionAction();
    const { stored, remember } = useStoredLayout(storage, layoutStorageKey(connection.id, schema, table));
    const session = useMemo(() => client.session(connection), [client, connection]);
    const grid = useRef<HTMLDivElement>(null);
    const command = useRef<HTMLInputElement>(null);
    const lifetime = useRef<AbortController | null>(null);
    const counter = useRef<AbortController | null>(null);
    const insertedBefore = useRef(0);
    // The conflict check of a submit that is still under way, until the changes are sent.
    const check = useRef<AbortController | null>(null);
    // Set at once, unlike `submitting`, so a second click in the same moment sends nothing.
    const underWay = useRef(false);
    // Counts what a person reverted, so a copy that was still being read does not bring it back.
    const reverts = useRef(0);
    // Counts what changed outside, so a submit checks again for a change that came in during its check.
    const outsideChanges = useRef(0);
    // Fields of the record view that hold a draft nobody applied, which is in no pending change yet either. All of one row, since the view stays on it.
    const [drafts, setDrafts] = useState<readonly FocusedCell[]>([]);
    // Text that is still being typed is in no pending change yet.
    const typing = useRef({ grid: false, record: false });
    const engine = connection.config.engine;

    const [chips, setChips] = useState<Chip[]>(() =>
        chipsFromQuery(engine, {
            where: defaultWhere ?? stored?.where ?? '',
            orderBy: defaultOrderBy ?? stored?.orderBy ?? '',
            remembered: defaultWhere === undefined ? stored?.filters : undefined
        })
    );

    const [offset, setOffset] = useState(0);
    // Where the pages before the one on screen start, as far as a person walked here with Next page. A page cut short by its size in bytes holds fewer rows than the page size.
    const [walked, setWalked] = useState<readonly number[]>([]);
    // The same for the page asked for. It counts once that page is there, since a page that fails leaves the old one on screen.
    const [walkedToNext, setWalkedToNext] = useState<readonly number[]>([]);
    const [pageSize, setPageSize] = useState(stored?.pageSize ?? DEFAULT_PAGE_SIZE);
    const [pending, setPending] = useState<PendingChanges>(emptyPending);
    const [selected, setSelected] = useState<ReadonlySet<string>>(NO_KEYS);
    const [counted, setCounted] = useState<number | null>(null);
    const [counting, setCounting] = useState(false);
    // Until the changes are sent a submit can still be called off.
    const [submitting, setSubmitting] = useState<'checking' | 'applying' | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    // What changed since the page on screen was read. It stays until another page is there, since a reload may fail.
    const [outside, setOutside] = useState<OutsideChange | null>(null);
    const [updated, setUpdated] = useState<{ name: string; at: number } | null>(null);
    // A change of the shape nobody decided about yet: whether the page is read again depends on the edits there are once it is rendered.
    const [newShape, setNewShape] = useState<Pick<SchemaChange, 'by'> | null>(null);
    // Who changed the shape the next page shows. It says so only once that page is there, since the reload may fail.
    const [reloadedFor, setReloadedFor] = useState<{ name: string; at: number } | null>(null);
    // The rows a person still has to choose for, those they chose for, and the edits they were found in: another edit makes them old. Without rows, the table changed during every check.
    const [conflicts, setConflicts] = useState<{ rows: readonly EditConflict[]; settled: readonly EditConflict[]; pending: PendingChanges } | null>(null);
    const [discard, setDiscard] = useState<{ reloads: boolean; run(): void } | null>(null);
    const [focus, setFocus] = useState<FocusedCell | null>(null);
    const [recordOpen, setRecordOpen] = useState(false);
    const [recordWidth, setRecordWidth] = useState(() => parseStoredSize(storage?.get(RECORD_WIDTH_KEY), Number.MIN_VALUE));
    const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
    const [columnRequest, setColumnRequest] = useState<ColumnRequest | null>(null);
    const [range, setRange] = useState<RangeBlock | null>(null);

    const applied = useMemo((): Filters => ({ where: chipsToWhere(chips), orderBy: chipsToOrderBy(engine, chips) }), [chips, engine]);
    const tablePage = useTablePage(session, schema, table, { ...applied, offset, limit: pageSize, outsideChanges });
    const page = tablePage.page;
    const structure = page?.structure ?? null;
    const loaded = page?.rows ?? null;
    // The offset of the page on screen, which lags behind the one asked for.
    const loadedOffset = page?.offset ?? 0;
    const [shownPage, setShownPage] = useState(page);
    const [pageVersion, setPageVersion] = useState(0);
    const [fieldsVersion, setFieldsVersion] = useState(0);

    // Rows are named by their place in the page, so whatever names one goes with the page. A change during a load starts it over, so what changed outside is in the page that just came in.
    if (page !== shownPage) {
        setShownPage(page);
        setWalked(walkedToNext);
        setPageVersion((now) => now + 1);
        setFieldsVersion((now) => now + 1);
        setPending(emptyPending);
        setSelected(NO_KEYS);
        setOutside(null);
        setUpdated(reloadedFor);
        setReloadedFor(null);
    }

    // The page never came, so the next one that does is no longer the answer to that change.
    if (reloadedFor !== null && tablePage.error !== null && !tablePage.loading) {
        setReloadedFor(null);
    }

    // The page of these filters is not there yet, or failed. A count or a page of them would not belong to the one on screen.
    const isOfOtherFilters = page !== null && (page.where !== applied.where || page.orderBy !== applied.orderBy);

    const readOnlyReason = readOnlyReasonOf(connection, structure, t);
    const editable = readOnlyReason === null && structure !== null && loaded !== null && tablePage.current && submitting === null;

    const columns = useMemo(() => (loaded === null ? [] : buildGridColumns(loaded, structure)), [loaded, structure]);

    const rows = useMemo(
        () => (loaded === null ? [] : buildGridRows({ structure, loaded, pending, offset: loadedOffset })),
        [loaded, structure, pending, loadedOffset]
    );

    const changeCount = pendingCount(pending);
    const draftRow = drafts[0] === undefined ? null : parseRowKey(drafts[0].rowKey);
    // The drafts are of one row, which counts once, and not again when it has changes already.
    const draftCount = draftRow?.kind === 'loaded' && pending.edits[draftRow.index] === undefined && !pending.deletes.has(draftRow.index) ? 1 : 0;
    const unsaved = changeCount + draftCount;

    const isTyping = (): boolean => typing.current.grid || typing.current.record;

    /* A count that is under way would bring back a total from before what happened, and a jump to the last page with it. */
    const forgetCount = (): void => {
        counter.current?.abort();
        counter.current = null;
        setCounting(false);
        setCounted(null);
    };

    const transfer = useTableTransfer({
        client,
        session,
        files,
        schema,
        table,
        structure,
        where: applied.where,
        orderBy: applied.orderBy,
        // An import takes a while, and edits may have come in since it started.
        onImported: useStableCallback(() => {
            forgetCount();

            // The grid took edits while the file was picked and read, and a reload would move the rows under them.
            if (unsaved === 0 && !isTyping()) {
                tablePage.reload();
            } else {
                outsideChanges.current++;
                setOutside((now) => addOutsideChange(now, 'rows', { table }, Date.now()));
            }
        }),
        report:
            onNotice === undefined
                ? undefined
                : (found) =>
                      onNotice(
                          found.kind === 'failed'
                              ? {
                                    tone: 'error',
                                    title: t(found.during === 'export' ? 'table.export.failed' : 'table.import.readFailed'),
                                    description: found.message
                                }
                              : { tone: 'success', title: transferText(found, t) }
                      )
    });

    const sorts = useMemo(() => sortsOf(chips), [chips]);
    const commandColumns = useMemo((): CommandColumn[] => columns.map((column) => ({ name: column.name, type: column.type })), [columns]);
    const rowByKey = useMemo(() => new Map(rows.map((row) => [row.key, row])), [rows]);
    // The record view shows the row of the focused cell, or the first row before a cell has the focus. It stays on a row that holds a draft.
    const indexOfRow = (key: string | undefined): number => (key === undefined ? -1 : rows.findIndex((row) => row.key === key));
    const focusedIndex = indexOfRow(focus?.rowKey);
    const recordIndex = [indexOfRow(drafts[0]?.rowKey), focusedIndex, rows.length > 0 ? 0 : -1].find((index) => index >= 0) ?? -1;

    const selectionFigures = useMemo(
        () =>
            range === null || blockSize(range) < 2
                ? null
                : {
                      columns: range.columns.map((index) => columns[index]?.name ?? ''),
                      aggregates: aggregateBlock(
                          rows.map((row) => row.cells),
                          columns.map((column) => column.kind),
                          range
                      )
                  },
        [range, rows, columns]
    );

    const sqlTarget = useMemo((): SqlTarget => ({ engine, schema, table }), [engine, schema, table]);

    useSchemaChange(connection.id, schema, (change) => {
        if (change.table !== undefined && !isSameName(change.table, table)) {
            return;
        }

        outsideChanges.current++;
        forgetCount();
        tablePage.expireStructure();
        setOutside((now) => addOutsideChange(now, 'schema', change, Date.now()));
        setNewShape({ by: change.by });
    });

    const showNewShape = useStableCallback(({ by }: Pick<SchemaChange, 'by'>): void => {
        if (unsaved === 0 && !isTyping()) {
            setReloadedFor(by === undefined ? null : { name: by.name, at: Date.now() });
            tablePage.reload();
        }
    });

    // An edit made in the same moment as the change is rendered by now, so it is not thrown away with the page.
    useEffect(() => {
        if (newShape !== null) {
            showNewShape(newShape);
        }
    }, [newShape, showNewShape]);

    useRowsChange(connection.id, schema, table, (change) => {
        outsideChanges.current++;
        forgetCount();
        setOutside((now) => addOutsideChange(now, 'rows', change, Date.now()));

        // A page on its way may have been read before the change.
        if (tablePage.loading) {
            tablePage.reload();
        }
    });

    useReportDirty(unsaved > 0, onDirtyChange);

    useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;

        return () => {
            controller.abort();
            counter.current?.abort();
            check.current?.abort();
        };
    }, []);

    useEffect(() => {
        if (pending.inserts.length > insertedBefore.current && grid.current !== null) {
            grid.current.scrollTop = grid.current.scrollHeight;
        }

        insertedBefore.current = pending.inserts.length;
    }, [pending.inserts.length]);

    /* What throws the pending changes away, or asks to, calls off a submit that has not sent them, and edits go on at once. */
    const callOffCheck = (): void => {
        if (check.current !== null) {
            check.current.abort();
            check.current = null;
            underWay.current = false;
            setSubmitting(null);
        }
    };

    const discardPending = (): void => {
        callOffCheck();
        reverts.current++;
        setPending(emptyPending);
        setSelected(NO_KEYS);
        setConflicts(null);
    };

    /*
     * A draft goes only when a person applies or reverts it, or agrees to discard everything. What would
     * take it along otherwise says so and does nothing.
     */
    const refuseForDrafts = (inTheWay = drafts.length > 0): boolean => {
        if (inTheWay) {
            setFailure(t('table.unapplied'));
        }

        return inTheWay;
    };

    /* Anything that replaces the page asks first when it would throw pending changes away. */
    const guard = (action: () => void, reloads = false): void => {
        // The changes are on their way, so there is nothing left to discard.
        if (submitting === 'applying') {
            return;
        }

        callOffCheck();

        if (unsaved === 0) {
            action();
        } else {
            setDiscard({
                reloads,
                run: () => {
                    discardPending();
                    setFieldsVersion((now) => now + 1);
                    action();
                }
            });
        }
    };

    const showPageAt = (nextOffset: number, before: readonly number[] = []): void => {
        const start = Math.max(0, nextOffset);

        // Asking again for the page that failed changes nothing in the query, so it would not load by itself.
        if (start === offset && start !== page?.offset && !tablePage.loading) {
            tablePage.reload();
        }

        setOffset(start);
        setWalkedToNext(before);
        // A person asked for this page, so it is not the answer to a change of the shape.
        setReloadedFor(null);
    };

    /* A change that leaves the SQL alone only remembers the filters and keeps the page. */
    const applyChips = (next: readonly Chip[]): void => {
        const where = chipsToWhere(next);
        const orderBy = chipsToOrderBy(engine, next);
        const filters = next.filter((chip): chip is FilterChip => chip.kind === 'filter').map(({ text, sql }) => ({ text, sql }));

        if (where === applied.where && orderBy === applied.orderBy) {
            remember({ filters });
            setChips([...next]);

            return;
        }

        guard(() => {
            remember({ where, orderBy, filters });
            forgetCount();
            showPageAt(0);
            setFailure(null);
            setChips([...next]);
        });
    };

    const changeSorts = (next: readonly GridSort[]): void => {
        applyChips(withSorts(chips, next));
    };

    const loadedValueAt = (cell: FocusedCell): LiteralValue | undefined => {
        const row = parseRowKey(cell.rowKey);

        return loaded === null || row.kind !== 'loaded' ? undefined : valueOfCell(loaded.rows[row.index]?.[cell.column] ?? null);
    };

    /* Every cell has to hold a whole value from the server; a preview or a row not saved yet leaves nothing to filter on. */
    const cellsChipAt = (cells: readonly FocusedCell[], exclude: boolean): FilterChip | null => {
        const column = cells[0] === undefined ? undefined : loaded?.columns[cells[0].column];
        const values = cells.map(loadedValueAt).filter((value): value is LiteralValue => value !== undefined);

        if (column === undefined || values.length < cells.length) {
            return null;
        }

        return cellsChip(engine, column.name, values, column.kind, exclude);
    };

    const sortByColumn = (cell: FocusedCell): void => {
        const name = columns[cell.column]?.name;

        if (name !== undefined) {
            applyChips(toggleSort(chips, name));
        }
    };

    const jumpToColumn = (name: string): void => {
        const index = columns.findIndex((column) => column.name === name);

        if (index >= 0 && !refuseForDrafts()) {
            setRecordOpen(false);
            setColumnRequest({ column: index });
        }
    };

    const refresh = (): void => {
        guard(() => {
            forgetCount();
            setFailure(null);
            setReloadedFor(null);
            tablePage.expireStructure();
            tablePage.reload();
        }, true);
    };

    const goToFirst = (): void => guard(() => showPageAt(0));

    const goToNext = (): void => {
        guard(() => showPageAt(bounds.to, [...walked, loadedOffset]));
    };

    const goToPrevious = (): void => {
        // From the page on screen, since one that failed to load was never there to go back from.
        guard(() => showPageAt(walked.at(-1) ?? loadedOffset - pageSize, walked.slice(0, -1)));
    };

    const changePageSize = (size: number): void => {
        guard(() => {
            remember({ pageSize: size });
            setPageSize(size);
            showPageAt(0);
        });
    };

    const countRows = async (): Promise<number | null> => {
        const controller = new AbortController();
        counter.current?.abort();
        counter.current = controller;
        setCounting(true);

        try {
            const total = await session.count(schema, table, applied.where || undefined, { signal: controller.signal });

            if (!controller.signal.aborted) {
                setCounted(total);

                return total;
            }
        } catch (error) {
            if (!controller.signal.aborted) {
                setFailure(messageOf(error));
            }
        } finally {
            if (!controller.signal.aborted) {
                setCounting(false);
            }
        }

        return null;
    };

    // A count can take long, so the jump goes by the pending changes and the page size there are once it arrives. A person who started typing stays.
    const showLastPage = useStableCallback((total: number, countAgain: () => void): void => {
        if (isTyping()) {
            return;
        }

        const known = outsideChanges.current;

        guard(() => {
            if (known === outsideChanges.current) {
                showPageAt(lastPageOffset(total, pageSize));
            } else {
                // The table changed while the dialog asked about the edits, so the total is an old one.
                countAgain();
            }
        });
    });

    const goToLast = async function jump(known: number | null): Promise<void> {
        const total = known ?? (await countRows());

        if (total !== null) {
            showLastPage(total, () => void jump(null));
        }
    };

    const commit = (rowKey: string, column: number, value: EditValue, read?: Value): void => {
        const name = loaded?.columns[column]?.name;
        const row = parseRowKey(rowKey);

        if (loaded === null || name === undefined || !editable) {
            return;
        }

        if (row.kind === 'inserted') {
            setPending((now) => setInsertValue(now, row.id, name, value));
        } else {
            setPending((now) => setEdit(now, row.index, name, value, loaded.rows[row.index]![column] ?? null, read));
        }
    };

    const commitFromGrid = (rowKey: string, column: number, value: EditValue, read?: Value): void => {
        if (!refuseForDrafts(drafts.some((cell) => cell.rowKey === rowKey && cell.column === column))) {
            commit(rowKey, column, value, read);
        }
    };

    // Tied to its page, since a selection the app holds on to names its rows by their place in the page it was made on.
    const readCell = useCallback(
        async (rowKey: string, column: number): Promise<Value | undefined> => {
            const row = parseRowKey(rowKey);
            const name = loaded?.columns[column]?.name;
            const key = row.kind === 'loaded' && structure !== null && loaded !== null ? rowKeyOf(structure, loaded, row.index) : null;

            return key === null || name === undefined ? undefined : await session.cell(schema, table, key, name, { signal: lifetime.current?.signal });
        },
        [loaded, structure, session, schema, table]
    );

    const loadValue = useCallback(
        async (rowKey: string, column: number): Promise<Value | undefined> => {
            try {
                return await readCell(rowKey, column);
            } catch (error) {
                setFailure(messageOf(error));

                return undefined;
            }
        },
        [readCell]
    );

    const refsOf = (keys: Iterable<string>): RowSelectionRefs => {
        const loadedRows: number[] = [];
        const inserted: number[] = [];

        for (const key of keys) {
            const row = parseRowKey(key);

            if (row.kind === 'inserted') {
                inserted.push(row.id);
            } else {
                loadedRows.push(row.index);
            }
        }

        return { loaded: loadedRows, inserted };
    };

    const holdDrafts = (keys: Iterable<string>): boolean => {
        const wanted = new Set(keys);

        return drafts.some((cell) => wanted.has(cell.rowKey));
    };

    const addRow = (): void => {
        if (editable) {
            setPending((now) => addInsertWith(now, {}));
        }
    };

    const deleteRows = (keys: Iterable<string>): void => {
        if (!editable || refuseForDrafts(holdDrafts(keys))) {
            return;
        }

        setPending((now) => {
            const refs = refsOf(keys);
            const next = refs.inserted.reduce(removeInsert, now);

            return markDeleted(
                next,
                refs.loaded.filter((index) => loaded !== null && structure !== null && rowKeyOf(structure, loaded, index) !== null)
            );
        });

        setSelected(NO_KEYS);
    };

    const deleteSelected = (): void => deleteRows(selected);

    /* Whether copies of rows of this page are still wanted: no other page came, and nobody reverted since. */
    const takesCopies = useStableCallback((from: TablePage | null, before: number): boolean => editable && from === page && before === reverts.current);

    /* A cell the page only has a preview of is read first, since a copy without it would hold another value than its row. */
    const cloneRows = async (keys: readonly string[]): Promise<void> => {
        if (!editable) {
            return;
        }

        const wanted = new Set(keys);
        const copied = rows.filter((row) => wanted.has(row.key));
        const indexes = columns.flatMap((column, index) => (isCopied(column) ? [index] : []));
        const before = reverts.current;
        const failures: string[] = [];

        const whole = await loadWholeCells(
            copied.map((row) => indexes.map((index) => row.cells[index] ?? null)),
            async (row, column) => {
                // No copy is better than half of one, so the first failure ends the reading, and so does a revert.
                if (failures.length > 0 || !takesCopies(page, before)) {
                    return undefined;
                }

                try {
                    return await readCell(copied[row]!.key, indexes[column]!);
                } catch (error) {
                    failures.push(messageOf(error));

                    return undefined;
                }
            }
        );

        if (!takesCopies(page, before)) {
            return;
        }

        if (whole.tooLarge || failures[0] !== undefined) {
            setFailure(failures[0] ?? t('table.duplicateTooLarge'));
        } else if (whole.previews === 0) {
            const copiedColumns = indexes.map((index) => columns[index]!);
            setPending((now) => whole.rows.map((cells) => cloneValues(copiedColumns, cells)).reduce(addInsertWith, now));
        }
    };

    const revertRowKeys = (keys: Iterable<string>): void => {
        if (editable && !refuseForDrafts(holdDrafts(keys))) {
            setPending((now) => revertRows(now, refsOf(keys)));
        }
    };

    const revertAll = (): void => {
        if (!refuseForDrafts()) {
            discardPending();
        }
    };

    const canRevert = (keys: Iterable<string>): boolean => hasRowChanges(pending, refsOf(keys));

    const referenceAt = (cell: FocusedCell): Reference | null => {
        const column = columns[cell.column];
        const key = column === undefined || structure === null ? undefined : foreignKeyOf(structure.foreignKeys, column.name);
        const row = rowByKey.get(cell.rowKey);

        return key === undefined || row === undefined ? null : referenceOf(engine, key, columns, row.cells);
    };

    const isReferenceColumn = (column: number): boolean => {
        const name = columns[column]?.name;

        return name !== undefined && structure !== null && foreignKeyOf(structure.foreignKeys, name) !== undefined;
    };

    const follow = (cell: FocusedCell): void => {
        const reference = referenceAt(cell);

        if (reference !== null) {
            onAction?.({
                kind: 'open-table',
                ref: { connectionId: connection.id, schema: reference.schema, table: reference.table },
                view: 'data',
                where: reference.where
            });
        }
    };

    const toggleRecordView = (): void => {
        if (!refuseForDrafts()) {
            setRecordOpen((now) => !now);
        }
    };

    const changeDraft = (cell: FocusedCell, dirty: boolean): void => {
        setDrafts((now) => {
            const others = now.filter(({ rowKey, column }) => rowKey !== cell.rowKey || column !== cell.column);

            return dirty ? [...others, cell] : others;
        });
    };

    /* The record view moves the grid's focus along with it, without taking the keyboard from its field. */
    const followInGrid = (cell: FocusedCell): void => {
        setFocus(cell);
        setFocusRequest({ ...cell, quiet: true });
    };

    const changeRecordIndex = (index: number): void => {
        const row = rows[index];

        if (row !== undefined) {
            followInGrid({ rowKey: row.key, column: focus?.column ?? 0 });
        }
    };

    const showNotice = (found: DatabaseNotice): void => {
        if (onNotice === undefined) {
            setFailure(found.description ?? found.title);
        } else {
            onNotice(found);
        }
    };

    const queryMenu = (context: GridMenuContext): ReactNode => {
        const cell = context.cell;
        const name = cell === null ? undefined : columns[cell.column]?.name;

        if (cell === null || name === undefined) {
            return null;
        }

        const include = cellsChipAt(context.cells, false);
        const exclude = cellsChipAt(context.cells, true);

        return (
            <>
                <ContextMenu.Item disabled={include === null} onClick={() => include !== null && applyChips(addChip(chips, include))}>
                    <Icon icon={Filter} size={14} />
                    {t('table.menu.filterOn')} <span className="font-mono">{shorten(include?.text ?? name, MENU_VALUE_LENGTH)}</span>
                </ContextMenu.Item>
                <ContextMenu.Item disabled={exclude === null} onClick={() => exclude !== null && applyChips(addChip(chips, exclude))}>
                    <Icon icon={FilterX} size={14} />
                    {t('table.menu.exclude')} <span className="font-mono">{shorten(exclude?.text ?? name, MENU_VALUE_LENGTH)}</span>
                </ContextMenu.Item>
                <ContextMenu.Item onClick={() => sortByColumn(cell)}>
                    <Icon icon={ArrowDownWideNarrow} size={14} />
                    {t('table.menu.sortBy')} <span className="font-mono">{name}</span>
                </ContextMenu.Item>
                {onAction !== undefined && isReferenceColumn(cell.column) && (
                    <ContextMenu.Item disabled={referenceAt(cell) === null} onClick={() => follow(cell)}>
                        <Icon icon={ArrowUpRight} size={14} />
                        {t('table.goToReferenced')}
                    </ContextMenu.Item>
                )}
            </>
        );
    };

    const gridMenu = (context: GridMenuContext): ReactNode => {
        const count = context.rowKeys.length;

        return (
            <>
                <ContextMenu.Item disabled={!editable} onClick={() => void cloneRows(context.rowKeys)}>
                    <Icon icon={CopyPlus} size={14} />
                    {t('table.menu.duplicateRows', { count, formatted: formatNumber(count) })}
                    <Kbd shortcut={DUPLICATE_ROWS} />
                </ContextMenu.Item>
                {canRevert(context.rowKeys) && (
                    <ContextMenu.Item disabled={!editable} onClick={() => revertRowKeys(context.rowKeys)}>
                        <Icon icon={Undo2} size={14} />
                        {t('table.menu.revertRows', { count, formatted: formatNumber(count) })}
                    </ContextMenu.Item>
                )}
                <ContextMenu.Item className="text-status-error" disabled={!editable} onClick={() => deleteRows(context.rowKeys)}>
                    <Icon icon={Trash2} size={14} />
                    {t('table.menu.deleteRows', { count, formatted: formatNumber(count) })}
                    <Kbd shortcut={KEY_SHORTCUTS.backspace} />
                </ContextMenu.Item>
            </>
        );
    };

    const conflictMessage = (error: DatabaseRequestError, changes: readonly RowChange[]): string => {
        const change = error.change === undefined ? undefined : changes[error.change];

        if (error.change === undefined || change === undefined || change.kind === 'insert') {
            return error.message;
        }

        return t('table.conflict', { number: formatNumber(error.change + 1), row: describeKey(change.key) });
    };

    /*
     * `settled` are the conflicts a person chose a value for. The check runs again after a choice, since more may
     * have changed meanwhile. With `overwrite` it does not run, because a person chose to go without it.
     */
    const submit = async (submitted: PendingChanges, settled: readonly EditConflict[], overwrite = false): Promise<void> => {
        if (page === null || structure === null || loaded === null || !editable || underWay.current || refuseForDrafts()) {
            return;
        }

        const changes = toRowChanges(structure, loaded, submitted);
        const checking = new AbortController();
        underWay.current = true;
        check.current = checking;
        setSubmitting('checking');
        setFailure(null);
        setConflicts(null);

        try {
            // The page knows what it was read after. What is on screen may lag behind a change that came in just now.
            if (!overwrite && page.outsideChanges !== outsideChanges.current) {
                const edited = { schema, table, structure, loaded, pending: submitted };
                let checked: number;
                let found: EditConflict[];
                let checks = 0;

                do {
                    checks++;
                    checked = outsideChanges.current;
                    found = await findEditConflicts(session, edited, { signal: checking.signal });

                    if (checking.signal.aborted) {
                        return;
                    }
                } while (checked !== outsideChanges.current && checks < MAX_CONFLICT_CHECKS);

                // What a check found while the table changed once more may be old itself, so nobody is asked to choose by it.
                const rested = checked === outsideChanges.current;
                const open = rested ? found.filter((conflict) => !isSettled(conflict, settled)) : [];

                if (open.length > 0 || !rested) {
                    setConflicts({ rows: open, settled, pending: submitted });

                    return;
                }
            }

            check.current = null;
            setSubmitting('applying');

            if (changes.length > 0) {
                await session.apply(schema, table, changes);
            }

            discardPending();
            forgetCount();

            tablePage.reload();
        } catch (error) {
            if (checking.signal.aborted) {
                return;
            }

            setFailure(error instanceof DatabaseRequestError && error.code === 'conflict' ? conflictMessage(error, changes) : messageOf(error));
        } finally {
            // Once called off, another submit may be under way.
            if (!checking.signal.aborted) {
                check.current = null;
                underWay.current = false;
                setSubmitting(null);
            }
        }
    };

    /* Settles the first conflict; the last one sends what is left. */
    const settleConflict = (next: PendingChanges): void => {
        if (conflicts === null || refuseForDrafts()) {
            return;
        }

        const rest = conflicts.rows.slice(1);
        const settled = [...conflicts.settled, conflicts.rows[0]!];
        setPending(next);

        if (rest.length > 0) {
            setConflicts({ rows: rest, settled, pending: next });
        } else {
            void submit(next, settled);
        }
    };

    const asked = conflicts !== null && conflicts.pending === pending ? conflicts : null;
    const conflict = asked?.rows[0];

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        // A dialog opened from here is a portal, so its events reach this handler through React, not through the DOM.
        if (
            !event.nativeEvent.isComposing &&
            event.currentTarget.contains(event.target as Node) &&
            matchesShortcut(FOCUS_SHORTCUT, event.nativeEvent, isApplePlatform())
        ) {
            event.preventDefault();
            command.current?.focus();
            command.current?.select();
        }
    };

    const known = pageBounds(loadedOffset, loaded?.rows.length ?? 0, loaded?.hasMore ?? false, isOfOtherFilters ? null : counted);
    const bounds = isOfOtherFilters ? { ...known, hasPrevious: false, hasNext: false } : known;
    const notice = failure ?? tablePage.error;

    return (
        <div ref={ref} className={clsx('flex min-h-0 flex-col bg-surface text-text', className)} onKeyDown={handleKeyDown}>
            <TableToolbar
                start={toolbarStart}
                refreshing={tablePage.loading || submitting === 'applying'}
                readOnlyReason={readOnlyReason}
                hasSelection={editable && selected.size > 0}
                canRevertSelection={editable && selected.size > 0 && canRevert(selected)}
                recordViewOpen={recordOpen}
                transfer={
                    files === undefined
                        ? undefined
                        : {
                              busy: transfer.notice?.kind === 'exporting',
                              onExport: transfer.exportAs,
                              onImport: readOnlyReason === null && structure !== null ? () => guard(transfer.chooseImportFile) : undefined
                          }
                }
                pendingCount={changeCount}
                busy={!tablePage.current || submitting !== null}
                engine={engine}
                chips={chips}
                columns={commandColumns}
                pageSize={pageSize}
                bounds={bounds}
                commandRef={command}
                onChipsChange={applyChips}
                onJumpToColumn={jumpToColumn}
                onRefresh={refresh}
                onAddRow={addRow}
                onDeleteRows={deleteSelected}
                onCloneRows={() => void cloneRows([...selected])}
                onRevertRows={() => revertRowKeys(selected)}
                onToggleRecordView={toggleRecordView}
                onPageSizeChange={changePageSize}
                onFirstPage={goToFirst}
                onLastPage={() => void goToLast(counted)}
                onSubmit={() => void submit(pending, [])}
                onRevert={revertAll}
            />
            {notice !== null && (
                <Banner icon={CircleAlert} tone="error" message={notice} className="shrink-0 pt-2">
                    {failure === null ? (
                        <Button size="xs" onClick={refresh}>
                            {t('table.retry')}
                        </Button>
                    ) : (
                        <Button size="xs" onClick={() => setFailure(null)}>
                            {t('table.dismiss')}
                        </Button>
                    )}
                </Banner>
            )}
            {conflict !== undefined && (
                <ConflictBanner
                    conflict={conflict}
                    mine={pending.edits[conflict.row] ?? {}}
                    onUseTheirs={() => settleConflict(dropEdits(pending, conflict.row, Object.keys(conflict.theirs)))}
                    onKeepMine={() => settleConflict(pending)}
                />
            )}
            {asked !== null && conflict === undefined && (
                <UncheckedBanner
                    deletes={pending.deletes.size}
                    onRetry={() => void submit(pending, asked.settled)}
                    onOverwrite={() => void submit(pending, asked.settled, true)}
                />
            )}
            {outside !== null && asked === null && !tablePage.loading && <OutsideBanner change={outside} edits={unsaved} onReload={refresh} />}
            {transfer.notice !== null && <TransferBanner notice={transfer.notice} onCancel={transfer.cancelExport} onDismiss={transfer.dismiss} />}
            {loaded === null ? (
                <PanelEmpty busy={notice === null}>{notice === null ? t('table.loading') : t('table.notLoaded')}</PanelEmpty>
            ) : (
                <>
                    <ValueDock
                        open={recordOpen}
                        width={recordWidth ?? RECORD_WIDTH}
                        onWidthChange={(width) => {
                            setRecordWidth(width);
                            storage?.set(RECORD_WIDTH_KEY, JSON.stringify(width));
                        }}
                        panel={
                            <RecordView
                                label={t('table.recordFields', { table })}
                                columns={columns}
                                rows={rows}
                                index={recordIndex}
                                fieldsVersion={fieldsVersion}
                                drafts={drafts}
                                onDraftChange={changeDraft}
                                onDraftRefusal={refuseForDrafts}
                                onIndexChange={changeRecordIndex}
                                focusedColumn={focus !== null && focusedIndex === recordIndex ? focus.column : null}
                                editable={editable}
                                onCommit={commit}
                                loadValue={loadValue}
                                onNotice={showNotice}
                                onFocusedCellChange={followInGrid}
                                onEditingChange={(editing) => {
                                    typing.current.record = editing;
                                }}
                                onFollow={onAction === undefined ? undefined : follow}
                                canFollow={(cell) => referenceAt(cell) !== null}
                                onClose={toggleRecordView}
                                empty={t('table.empty')}
                            />
                        }
                    >
                        <div
                            aria-busy={tablePage.loading}
                            className={clsx('relative flex min-h-0 flex-1 flex-col', tablePage.loading && 'pointer-events-none opacity-60')}
                        >
                            <DataGrid
                                ref={grid}
                                label={t('table.grid', { table })}
                                columns={columns}
                                rows={rows}
                                editable={editable}
                                empty={t('table.empty')}
                                selectedKeys={selected}
                                onSelectedKeysChange={setSelected}
                                onCommit={commitFromGrid}
                                loadValue={loadValue}
                                onNotice={showNotice}
                                sorts={sorts}
                                onSortsChange={changeSorts}
                                onFocusedCellChange={setFocus}
                                onEditingChange={(editing) => {
                                    typing.current.grid = editing;
                                }}
                                onDeleteSelected={editable ? deleteSelected : undefined}
                                sqlTarget={sqlTarget}
                                selectionAction={gridSelectionAction(selectionAction, connection, {
                                    kind: 'table',
                                    schema,
                                    table,
                                    ...(page === null || page.where === '' ? {} : { where: page.where }),
                                    ...(page === null || page.orderBy === '' ? {} : { orderBy: page.orderBy })
                                })}
                                queryMenu={queryMenu}
                                menu={gridMenu}
                                onDuplicateRows={editable ? (keys) => void cloneRows(keys) : undefined}
                                onFollow={onAction === undefined ? undefined : follow}
                                canFollow={(cell) => referenceAt(cell) !== null}
                                onRangeChange={setRange}
                                initialLayout={stored ?? undefined}
                                onLayoutChange={remember}
                                focusRequest={focusRequest}
                                columnRequest={columnRequest}
                                pageVersion={pageVersion}
                            />
                        </div>
                    </ValueDock>
                    <TableStatusBar
                        elapsedMs={loaded.elapsedMs}
                        bounds={bounds}
                        counting={counting}
                        showTotal={!isOfOtherFilters}
                        selection={selectionFigures}
                        updated={updated}
                        onCount={() => void countRows()}
                        onPrevious={goToPrevious}
                        onNext={goToNext}
                    />
                </>
            )}
            {transfer.importDraft !== null && structure !== null && (
                <ImportDialog
                    open
                    path={transfer.importDraft.path}
                    tableColumns={importableColumns(structure.columns)}
                    sample={transfer.importDraft.sample}
                    header={transfer.importDraft.header}
                    mapping={transfer.importDraft.mapping}
                    busy={transfer.importDraft.busy}
                    error={transfer.importDraft.error}
                    onHeaderChange={transfer.changeHeader}
                    onMappingChange={transfer.changeMapping}
                    onImport={transfer.runImport}
                    onCancel={transfer.closeImport}
                    onOpenChange={(open) => !open && transfer.closeImport()}
                />
            )}
            <PromptDialog
                open={discard !== null}
                danger
                title={t('table.discard.title', { count: unsaved, formatted: formatNumber(unsaved) })}
                description={t(discard?.reloads === true ? 'table.discard.reloadDescription' : 'table.discard.description')}
                confirmLabel={t(discard?.reloads === true ? 'table.discard.reloadConfirm' : 'table.discard.confirm')}
                onConfirm={() => {
                    discard?.run();
                    setDiscard(null);
                }}
                onOpenChange={(open) => {
                    if (!open) {
                        setDiscard(null);
                    }
                }}
            />
        </div>
    );
}

interface TransferBannerProps {
    notice: TransferNotice;
    onCancel(): void;
    onDismiss(): void;
}

function TransferBanner({ notice, onCancel, onDismiss }: TransferBannerProps) {
    const { t } = useTranslation('database');

    return (
        <Banner
            icon={notice.kind === 'failed' ? CircleAlert : notice.kind === 'exporting' ? Download : CircleCheck}
            tone={notice.kind === 'failed' ? 'error' : notice.kind === 'exporting' ? 'neutral' : 'positive'}
            message={transferText(notice, t)}
            className="shrink-0 pt-2"
        >
            {notice.kind === 'exporting' ? (
                <>
                    <Spinner size={12} label={t('table.export.running', { format: notice.format.toUpperCase() })} />
                    <Button size="xs" onClick={onCancel}>
                        {t('table.export.cancel')}
                    </Button>
                </>
            ) : (
                <Button size="xs" onClick={onDismiss}>
                    {t('table.dismiss')}
                </Button>
            )}
        </Banner>
    );
}
