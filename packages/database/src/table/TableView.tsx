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
import { ArrowDownWideNarrow, ArrowUpRight, CircleAlert, CircleCheck, CopyPlus, Download, Filter, FilterX, RefreshCw, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import type { DatabaseNotice } from '../actions.ts';
import { useDatabaseAction, useDatabaseClient, useDatabaseFiles, useDatabaseNotice, useDatabaseStorage } from '../client-context.ts';
import { DatabaseRequestError, type Connection } from '../client/types.ts';
import { aggregateBlock, blockSize, type RangeBlock } from '../grid/aggregates.ts';
import { DataGrid } from '../grid/DataGrid.tsx';
import type { GridSort } from '../grid/sort.ts';
import type { ColumnRequest, FocusedCell, FocusRequest, GridMenuContext } from '../grid/types.ts';
import { ValueDock } from '../grid/ValueDock.tsx';
import { valueOfCell, type EditValue, type RowChange, type TableStructure, type Value } from '../protocol/index.ts';
import type { LiteralValue, SqlTarget } from '../sql.ts';
import { parseStoredSize } from '../stored-size.ts';
import { useReportDirty } from '../use-report-dirty.ts';
import { useSchemaChange } from '../use-schema-change.ts';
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
import { buildGridColumns, buildGridRows, cloneValues, parseRowKey } from './grid-rows.ts';
import { importableColumns } from './import-mapping.ts';
import { ImportDialog } from './ImportDialog.tsx';
import { layoutStorageKey } from './layout-store.ts';
import { DEFAULT_PAGE_SIZE, lastPageOffset, pageBounds } from './paging.ts';
import {
    addInsertWith,
    describeKey,
    emptyPending,
    hasRowChanges,
    isPendingEmpty,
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
import { useLoaded } from './useLoaded.ts';
import { useStoredLayout } from './useStoredLayout.ts';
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
    const { stored, remember } = useStoredLayout(storage, layoutStorageKey(connection.id, schema, table));
    const session = useMemo(() => client.session(connection), [client, connection]);
    const grid = useRef<HTMLDivElement>(null);
    const command = useRef<HTMLInputElement>(null);
    const lifetime = useRef<AbortController | null>(null);
    const counter = useRef<AbortController | null>(null);
    const insertedBefore = useRef(0);
    const engine = connection.config.engine;

    const [chips, setChips] = useState<Chip[]>(() =>
        chipsFromQuery(engine, {
            where: defaultWhere ?? stored?.where ?? '',
            orderBy: defaultOrderBy ?? stored?.orderBy ?? '',
            remembered: defaultWhere === undefined ? stored?.filters : undefined
        })
    );

    const [offset, setOffset] = useState(0);
    const [pageSize, setPageSize] = useState(stored?.pageSize ?? DEFAULT_PAGE_SIZE);
    const [pending, setPending] = useState<PendingChanges>(emptyPending);
    const [selected, setSelected] = useState<ReadonlySet<string>>(NO_KEYS);
    const [counted, setCounted] = useState<number | null>(null);
    const [counting, setCounting] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const [shapeChanged, setShapeChanged] = useState(false);
    const [discard, setDiscard] = useState<{ run(): void } | null>(null);
    const [focus, setFocus] = useState<FocusedCell | null>(null);
    const [recordOpen, setRecordOpen] = useState(false);
    const [recordWidth, setRecordWidth] = useState(() => parseStoredSize(storage?.get(RECORD_WIDTH_KEY), Number.MIN_VALUE));
    const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
    const [columnRequest, setColumnRequest] = useState<ColumnRequest | null>(null);
    const [range, setRange] = useState<RangeBlock | null>(null);

    const applied = useMemo((): Filters => ({ where: chipsToWhere(chips), orderBy: chipsToOrderBy(engine, chips) }), [chips, engine]);
    const target = `${connection.id}|${schema}|${table}`;
    const structureLoad = useLoaded((signal) => session.structure(schema, table, { signal }), target);

    // The offset travels with the page it belongs to, since the page on screen lags behind the one asked for.
    const rowsLoad = useLoaded(
        async (signal) => ({
            result: await session.rows(
                schema,
                table,
                { where: applied.where || undefined, orderBy: applied.orderBy || undefined, offset, limit: pageSize },
                { signal }
            ),
            offset
        }),
        JSON.stringify([target, applied, offset, pageSize])
    );

    const structure = structureLoad.value;
    const loaded = rowsLoad.value?.result ?? null;
    const loadedOffset = rowsLoad.value?.offset ?? 0;
    const [selectedOn, setSelectedOn] = useState(loaded);

    // Row keys are positions in the page, so a selection goes with the page it was made on.
    if (loaded !== selectedOn) {
        setSelectedOn(loaded);
        setSelected(NO_KEYS);
    }

    const readOnlyReason = readOnlyReasonOf(connection, structure, t);
    const editable = readOnlyReason === null && structure !== null && loaded !== null && !rowsLoad.loading && !submitting;

    const columns = useMemo(() => (loaded === null ? [] : buildGridColumns(loaded, structure)), [loaded, structure]);

    const rows = useMemo(
        () => (loaded === null ? [] : buildGridRows({ structure, loaded, pending, offset: loadedOffset })),
        [loaded, structure, pending, loadedOffset]
    );

    const transfer = useTableTransfer({
        client,
        session,
        files,
        schema,
        table,
        structure,
        where: applied.where,
        orderBy: applied.orderBy,
        onImported: () => {
            setCounted(null);

            // The grid took edits while the file was picked and read, and a reload would move the rows under them.
            if (isPendingEmpty(pending)) {
                rowsLoad.reload();
            } else {
                setShapeChanged(true);
            }
        },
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

    const changeCount = pendingCount(pending);
    const sorts = useMemo(() => sortsOf(chips), [chips]);
    const commandColumns = useMemo((): CommandColumn[] => columns.map((column) => ({ name: column.name, type: column.type })), [columns]);
    const rowByKey = useMemo(() => new Map(rows.map((row) => [row.key, row])), [rows]);
    // The record view shows the row of the focused cell, or the first row before a cell has the focus.
    const focusedIndex = focus === null ? -1 : rows.findIndex((row) => row.key === focus.rowKey);
    const recordIndex = focusedIndex >= 0 ? focusedIndex : rows.length > 0 ? 0 : -1;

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

    useSchemaChange(connection.id, schema, () => {
        if (isPendingEmpty(pending)) {
            setCounted(null);
            structureLoad.reload();
            rowsLoad.reload();
        } else {
            setShapeChanged(true);
        }
    });

    useReportDirty(changeCount > 0, onDirtyChange);

    useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;

        return () => {
            controller.abort();
            counter.current?.abort();
        };
    }, []);

    useEffect(() => {
        if (pending.inserts.length > insertedBefore.current && grid.current !== null) {
            grid.current.scrollTop = grid.current.scrollHeight;
        }

        insertedBefore.current = pending.inserts.length;
    }, [pending.inserts.length]);

    const discardPending = (): void => {
        setPending(emptyPending);
        setSelected(NO_KEYS);
    };

    /* Anything that replaces the page asks first when it would throw pending changes away. */
    const guard = (action: () => void): void => {
        if (isPendingEmpty(pending)) {
            action();
        } else {
            setDiscard({
                run: () => {
                    discardPending();
                    action();
                }
            });
        }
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
            counter.current?.abort();
            setCounting(false);
            setCounted(null);
            setOffset(0);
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

        if (index >= 0) {
            setRecordOpen(false);
            setColumnRequest({ column: index });
        }
    };

    const refresh = (): void => {
        guard(() => {
            setCounted(null);
            setFailure(null);
            setShapeChanged(false);
            structureLoad.reload();
            rowsLoad.reload();
        });
    };

    const goToPage = (nextOffset: number): void => {
        guard(() => setOffset(Math.max(0, nextOffset)));
    };

    const changePageSize = (size: number): void => {
        guard(() => {
            remember({ pageSize: size });
            setPageSize(size);
            setOffset(0);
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

    // A count can take long, so the jump goes by the pending changes and the page size there are once it arrives.
    const showLastPage = useStableCallback((total: number): void => goToPage(lastPageOffset(total, pageSize)));

    const goToLast = async (): Promise<void> => {
        const total = counted ?? (await countRows());

        if (total !== null) {
            showLastPage(total);
        }
    };

    const commit = (rowKey: string, column: number, value: EditValue): void => {
        const name = loaded?.columns[column]?.name;
        const row = parseRowKey(rowKey);

        if (loaded === null || name === undefined) {
            return;
        }

        if (row.kind === 'inserted') {
            setPending((now) => setInsertValue(now, row.id, name, value));
        } else {
            setPending((now) => setEdit(now, row.index, name, value, loaded.rows[row.index]![column] ?? null));
        }
    };

    const loadValue = useStableCallback(async (rowKey: string, column: number): Promise<Value | undefined> => {
        const row = parseRowKey(rowKey);
        const name = loaded?.columns[column]?.name;
        const key = row.kind === 'loaded' && structure !== null && loaded !== null ? rowKeyOf(structure, loaded, row.index) : null;

        if (key === null || name === undefined) {
            return undefined;
        }

        try {
            return await session.cell(schema, table, key, name, { signal: lifetime.current?.signal });
        } catch (error) {
            setFailure(messageOf(error));

            return undefined;
        }
    });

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

    const deleteRows = (keys: Iterable<string>): void => {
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

    const cloneRows = (keys: readonly string[]): void => {
        const wanted = new Set(keys);
        const copies = rows.filter((row) => wanted.has(row.key)).map((row) => cloneValues(columns, row.cells));
        setPending((now) => copies.reduce(addInsertWith, now));
    };

    const revertRowKeys = (keys: Iterable<string>): void => {
        setPending((now) => revertRows(now, refsOf(keys)));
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
        setRecordOpen((now) => !now);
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
                <ContextMenu.Item disabled={!editable} onClick={() => cloneRows(context.rowKeys)}>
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

    const submit = async (): Promise<void> => {
        if (structure === null || loaded === null) {
            return;
        }

        const changes = toRowChanges(structure, loaded, pending);
        setSubmitting(true);
        setFailure(null);

        try {
            await session.apply(schema, table, changes);
            discardPending();
            setCounted(null);
            rowsLoad.reload();
        } catch (error) {
            setFailure(error instanceof DatabaseRequestError && error.code === 'conflict' ? conflictMessage(error, changes) : messageOf(error));
        } finally {
            setSubmitting(false);
        }
    };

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

    const bounds = pageBounds(loadedOffset, loaded?.rows.length ?? 0, loaded?.hasMore ?? false, counted);
    const notice = failure ?? rowsLoad.error ?? structureLoad.error;

    return (
        <div ref={ref} className={clsx('flex min-h-0 flex-col bg-surface text-text', className)} onKeyDown={handleKeyDown}>
            <TableToolbar
                start={toolbarStart}
                refreshing={rowsLoad.loading}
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
                submitting={submitting}
                engine={engine}
                chips={chips}
                columns={commandColumns}
                pageSize={pageSize}
                bounds={bounds}
                commandRef={command}
                onChipsChange={applyChips}
                onJumpToColumn={jumpToColumn}
                onRefresh={refresh}
                onAddRow={() => setPending((now) => addInsertWith(now, {}))}
                onDeleteRows={deleteSelected}
                onCloneRows={() => cloneRows([...selected])}
                onRevertRows={() => revertRowKeys(selected)}
                onToggleRecordView={toggleRecordView}
                onPageSizeChange={changePageSize}
                onFirstPage={() => goToPage(0)}
                onLastPage={() => void goToLast()}
                onSubmit={() => void submit()}
                onRevert={discardPending}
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
            {shapeChanged && (
                <Banner icon={RefreshCw} tone="neutral" message={t('table.changed')} className="shrink-0 pt-2">
                    <Button size="xs" onClick={refresh}>
                        {t('table.reload')}
                    </Button>
                </Banner>
            )}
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
                                onIndexChange={changeRecordIndex}
                                focusedColumn={focus !== null && focusedIndex === recordIndex ? focus.column : null}
                                editable={editable}
                                onCommit={commit}
                                loadValue={loadValue}
                                onNotice={showNotice}
                                onFocusedCellChange={followInGrid}
                                onFollow={onAction === undefined ? undefined : follow}
                                canFollow={(cell) => referenceAt(cell) !== null}
                                onClose={() => setRecordOpen(false)}
                                empty={t('table.empty')}
                            />
                        }
                    >
                        <div
                            aria-busy={rowsLoad.loading}
                            className={clsx('relative flex min-h-0 flex-1 flex-col', rowsLoad.loading && 'pointer-events-none opacity-60')}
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
                                onCommit={commit}
                                loadValue={loadValue}
                                onNotice={showNotice}
                                sorts={sorts}
                                onSortsChange={changeSorts}
                                onFocusedCellChange={setFocus}
                                onDeleteSelected={editable ? deleteSelected : undefined}
                                sqlTarget={sqlTarget}
                                queryMenu={queryMenu}
                                menu={gridMenu}
                                onDuplicateRows={editable ? cloneRows : undefined}
                                onFollow={onAction === undefined ? undefined : follow}
                                canFollow={(cell) => referenceAt(cell) !== null}
                                onRangeChange={setRange}
                                initialLayout={stored ?? undefined}
                                onLayoutChange={remember}
                                focusRequest={focusRequest}
                                columnRequest={columnRequest}
                            />
                        </div>
                    </ValueDock>
                    <TableStatusBar
                        elapsedMs={loaded.elapsedMs}
                        bounds={bounds}
                        counting={counting}
                        selection={selectionFigures}
                        onCount={() => void countRows()}
                        onPrevious={() => goToPage(offset - pageSize)}
                        onNext={() => goToPage(bounds.to)}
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
                title={t('table.discard.title')}
                description={t('table.discard.description')}
                confirmLabel={t('table.discard.confirm')}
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
