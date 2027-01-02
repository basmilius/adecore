import type { UiProps, UiTone } from '@adecore/intelligent-ui';
import { Button, Icon, Pill, ScrollArea } from '@adecore/ui';
import { formatBytes, formatDuration, formatMoment, formatNumber, formatPercent, formatRounded } from '@adecore/ui/format';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, Check, CircleDashed, Table2, X, type LucideIcon } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { threadMenuActions } from '../../../logic/thread-menu-actions';
import { copyTable } from '../../../table-copy';
import { useBlockLocal } from '../block-local';
import { uiChildrenOf, uiNodeLabel, uiWithUnit } from '../node-text';
import type { UiLiveValue, UiRendererProps } from '../render-context';
import {
    isNumericColumn,
    UI_TABLE_ROWS,
    uiTableCell,
    uiTableColumns,
    uiTableOrder,
    uiTableSort,
    type UiTableCell,
    type UiTableColumn,
    type UiTableMark,
    type UiTableSort
} from '../table-data';
import { UI_TONE_PILL, UI_TONE_TEXT } from '../tones';
import { UiFallbackPart } from '../UiFallbackPart';
import { UI_ROW, UI_ROWS } from './rows';

/* A value longer than this has no room in one of two columns. */
const TILE_CHARACTERS = 24;

const EntityTiles = createContext(false);

/*
 * A value that live readings keep up to date. Keyed by its text, so a value that changed mounts
 * again and lights up once, even when it changes again before the last light settled. A stale
 * value is dimmed by the node around it, not here.
 */
function LiveFigure({
    text,
    previous,
    live,
    className,
    children
}: {
    text: string;
    previous?: string;
    live?: UiLiveValue;
    className?: string;
    /* What to draw for `text`, where it is more than the text itself. */
    children?: ReactNode;
}) {
    const lit = live !== undefined && live.changed && !live.stale && previous !== text;

    return (
        <span key={text} className={clsx(lit && 'chat-ui-changed', className) || undefined}>
            {children ?? text}
        </span>
    );
}

/* More numbers than this, or one with a trend, take a row each. */
const LEAD_UP_TO = 4;

interface StatsPlaces {
    /* The number the others stand beside, or null where each has a row. */
    lead: string | null;
    /* Whether any row has a trend or a change, which gives every one of them the column for it. */
    trends: boolean;
    changes: boolean;
}

const StatsContext = createContext<StatsPlaces>({ lead: null, trends: false, changes: false });

/* The first number leads and the rest stands small beside it, or a row for each. */
export function StatsRenderer({ node, children }: UiRendererProps<UiProps<'Stats'>>) {
    const stats = uiChildrenOf(node, 'Stat');
    const trends = stats.some((stat) => stat.props.trend !== undefined);
    const changes = stats.some((stat) => stat.props.previous !== undefined && typeof stat.props.value === 'number');
    const rows = (node.props.layout ?? (trends || stats.length > LEAD_UP_TO ? 'rows' : 'lead')) === 'rows';

    if (rows) {
        return (
            <StatsContext value={{ lead: null, trends, changes }}>
                <div
                    className={clsx(UI_ROWS, 'grid')}
                    style={{
                        gridTemplateColumns: ['minmax(0,1fr)', trends ? '4rem' : '', 'minmax(3rem,auto)', changes ? 'auto' : ''].filter(Boolean).join(' ')
                    }}
                >
                    {children}
                </div>
            </StatsContext>
        );
    }

    return (
        <StatsContext value={{ lead: stats[0]?.id ?? null, trends, changes }}>
            <div className="chat-ui-nodes chat-ui-bleed flex flex-wrap items-end gap-x-5 gap-y-3 px-4 py-3">{children}</div>
        </StatsContext>
    );
}

const TREND_WIDTH = 100;
const TREND_HEIGHT = 20;
/* Room above and below the line, so its round ends are not cut at the highest and the lowest point. */
const TREND_PAD = 2;

/* The course of a value as one line under it, on a scale of its own; a course that never moves is a level line. */
function TrendLine({ points, label, className }: { points: readonly number[]; label: string; className: string }) {
    const low = Math.min(...points);
    const span = Math.max(...points) - low;

    const path = points
        .map((point, index) => {
            const x = (index / (points.length - 1)) * TREND_WIDTH;
            const y = span === 0 ? TREND_HEIGHT / 2 : TREND_PAD + (1 - (point - low) / span) * (TREND_HEIGHT - 2 * TREND_PAD);

            return `${index === 0 ? 'M' : 'L'}${Math.round(x * 100) / 100},${Math.round(y * 100) / 100}`;
        })
        .join(' ');

    return (
        <svg
            role="img"
            aria-label={label}
            viewBox={`0 0 ${TREND_WIDTH} ${TREND_HEIGHT}`}
            preserveAspectRatio="none"
            className={clsx('h-4.5 w-full', className)}
        >
            <path d={path} fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
    );
}

/*
 * The sign says which way a value went; only a tone says whether that is good. A value in words stands as written
 * and compares with nothing.
 */
export function StatRenderer({ node, context }: UiRendererProps<UiProps<'Stat'>>) {
    const { t } = useTranslation('agent-chat');
    const { lead, trends, changes } = useContext(StatsContext);
    const { label, value, previous, unit, tone, trend } = node.props;
    const live = context.liveValue?.(node.id, 'value');
    // A percent sign hugs its number; any other unit stands apart from it, smaller.
    const apart = typeof value === 'number' && unit !== undefined && unit !== '' && unit !== '%';
    const withUnit = (number: number): string => uiWithUnit(formatRounded(number, 2), unit);
    const figureOf = (number: number): string => (apart ? formatRounded(number, 2) : withUnit(number));
    const change = previous === undefined || typeof value !== 'number' ? null : value - previous;
    const from = previous === undefined ? '' : formatRounded(previous, 2);
    const color = tone === undefined || tone === 'neutral' ? 'text-text' : UI_TONE_TEXT[tone];

    const figure = (className: string) => (
        <LiveFigure
            text={typeof value === 'number' ? figureOf(value) : value}
            previous={typeof live?.previous === 'number' ? figureOf(live.previous) : undefined}
            live={live}
            className={clsx('min-w-0 font-semibold tabular-nums', className, color)}
        />
    );

    if (lead === null) {
        const by = change === null ? '' : `${change > 0 ? '+' : change < 0 ? '-' : ''}${formatRounded(Math.abs(change), 2)}`;

        return (
            <div className={clsx(UI_ROW, 'col-span-full grid grid-cols-subgrid items-center gap-x-3')}>
                <span className="min-w-0 wrap-break-word text-text">{label}</span>
                {trends && (
                    <span className="flex">
                        {trend !== undefined && (
                            <TrendLine
                                points={trend}
                                label={t('blocks.stat.trend', { first: withUnit(trend[0]!), last: withUnit(trend.at(-1)!) })}
                                className={tone === undefined ? 'text-text-muted' : UI_TONE_TEXT[tone]}
                            />
                        )}
                    </span>
                )}
                <span className="flex min-w-0 items-baseline justify-end gap-1 text-right">
                    {figure('wrap-anywhere')}
                    {apart && <span className="text-text-muted">{unit}</span>}
                </span>
                {changes && (
                    <span className="flex justify-end">
                        {change !== null && (
                            <Pill shape="tag" size="sm" tone={UI_TONE_PILL[tone ?? 'neutral']}>
                                <span aria-hidden>{by}</span>
                                <span className="sr-only">{t('blocks.stat.change', { change: by, previous: from })}</span>
                            </Pill>
                        )}
                    </span>
                )}
            </div>
        );
    }

    const leads = lead === node.id;

    return (
        <div className={clsx('flex min-w-0 flex-col', leads ? 'max-w-full' : 'grow basis-16')}>
            <span className="max-w-full wrap-break-word text-text-muted">{label}</span>
            <span className="flex min-w-0 items-baseline gap-1">
                {figure(leads ? 'text-4xl leading-none tracking-tight wrap-anywhere' : 'text-base wrap-anywhere')}
                {apart && <span className="max-w-1/2 shrink-0 truncate text-sm text-text-muted">{unit}</span>}
            </span>
            {change !== null && <span className={clsx('text-text-muted tabular-nums', leads && 'mt-1.5')}>{t('blocks.stat.was', { previous: from })}</span>}
        </div>
    );
}

/* Two columns of facts, or a row for each once a value is too long for a column, unless `layout` says which. */
export function EntityListRenderer({ node, children }: UiRendererProps<UiProps<'EntityList'>>) {
    const long = uiChildrenOf(node, 'Entry').some((entry) => uiNodeLabel(entry).length > TILE_CHARACTERS);
    const tiled = (node.props.layout ?? (long ? 'list' : 'tiles')) === 'tiles';

    return (
        <EntityTiles value={tiled}>
            <dl className={tiled ? 'chat-ui-nodes chat-ui-bleed grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-3' : UI_ROWS}>{children}</dl>
        </EntityTiles>
    );
}

export function EntryRenderer({ node, children }: UiRendererProps<UiProps<'Entry'>>) {
    const tiled = useContext(EntityTiles);
    const value = entryValue(node.props, uiNodeLabel(node)) ?? children;

    return (
        <div className={tiled ? 'min-w-0' : clsx(UI_ROW, 'flex items-baseline justify-between gap-4')}>
            <dt className={clsx('wrap-break-word text-text-muted', !tiled && 'max-w-2/5 shrink-0')}>{node.props.label}</dt>
            <dd className={clsx('min-w-0 wrap-anywhere text-text tabular-nums', tiled ? 'text-base font-semibold' : 'text-right')}>{value}</dd>
        </div>
    );
}

function numberText(cell: Extract<UiTableCell, { kind: 'number' }>, unit: string | undefined): string {
    switch (cell.as) {
        case 'bytes':
            return formatBytes(cell.value);
        case 'duration':
            return formatDuration(cell.value);
        case 'percent':
            return formatPercent(cell.value);
        case 'number':
            return uiWithUnit(formatRounded(cell.value, 2), unit);
    }
}

/* What a cell reads as, so two readings that draw the same do not light up. */
function cellText(cell: UiTableCell, column: UiTableColumn): string {
    switch (cell.kind) {
        case 'empty':
            return '';
        case 'text':
        case 'tag':
            return cell.text;
        case 'number':
            return numberText(cell, column.unit);
        case 'date':
            return formatMoment(cell.at);
        case 'file':
            return cell.path;
        case 'check':
            return `${cell.mark} ${cell.text}`;
    }
}

const MARK_ICONS: Readonly<Record<UiTableMark, { icon: LucideIcon; tone: string }>> = {
    yes: { icon: Check, tone: 'text-positive' },
    partly: { icon: CircleDashed, tone: 'text-status-needs-you' },
    no: { icon: X, tone: 'text-text-muted' }
};

/* A mark with whatever the agent wrote behind it; the mark itself is a word for a screen reader. */
function MarkCell({ cell }: { cell: Extract<UiTableCell, { kind: 'check' }> }) {
    const { t } = useTranslation('agent-chat');
    const { icon, tone } = MARK_ICONS[cell.mark];

    return (
        <span className="inline-flex items-start gap-1.5">
            <Icon icon={icon} size={14} className={clsx('mt-0.75 shrink-0', tone)} />
            <span className="sr-only">{t(`blocks.table.${cell.mark}`)}</span>
            {cell.text !== '' && <span className="min-w-0 text-text-muted">{cell.text}</span>}
        </span>
    );
}

/* The tone a column gives a tag by its text; a text the column does not name stays quiet. */
function tagTone(text: string, column: UiTableColumn): UiTone | undefined {
    return column.tones !== undefined && Object.hasOwn(column.tones, text) ? column.tones[text] : undefined;
}

function cellContent(cell: Exclude<UiTableCell, { kind: 'empty' }>, column: UiTableColumn): ReactNode {
    switch (cell.kind) {
        case 'text':
            // Beside marks, words that are none of the three say that nobody knows.
            return column.check === true ? <span className="text-text-muted">{cell.text}</span> : cell.text;
        case 'check':
            return <MarkCell cell={cell} />;
        case 'number':
            return numberText(cell, column.unit);
        case 'date':
            return <time dateTime={new Date(cell.at).toISOString()}>{formatMoment(cell.at)}</time>;
        case 'file':
            // A cell is no link target the host checked, so its path stays text.
            return <span className="font-mono text-code break-all">{cell.path}</span>;
        case 'tag': {
            const tone = tagTone(cell.text, column);

            return (
                <Pill shape="tag" size="sm" tone={tone === undefined ? 'muted' : UI_TONE_PILL[tone]}>
                    {cell.text}
                </Pill>
            );
        }
    }
}

/* The value of an Entry drawn as a table cell of its kind, or null where it stands as written: without a kind, and for text the kind cannot read. */
function entryValue({ label, as }: UiProps<'Entry'>, written: string): ReactNode {
    if (as === undefined || as === 'text') {
        return null;
    }

    // Four digits are a year, which a moment would draw without the year itself.
    if (as === 'date' && /^\d{4}$/.test(written)) {
        return null;
    }

    const column: UiTableColumn = { key: 'value', title: label, as };
    // A date in milliseconds arrives here as its digits, which a table would get as a number.
    const cell = uiTableCell(as === 'date' && /^\d+$/.test(written) ? Number(written) : written, column);

    return cell.kind === 'empty' || cell.kind === 'text' ? null : cellContent(cell, column);
}

function Cell({ value, column, live }: { value: unknown; column: UiTableColumn; live?: UiLiveValue }) {
    const cell = uiTableCell(value, column);

    if (cell.kind === 'empty') {
        return null;
    }

    const text = cellText(cell, column);
    const previous = live?.previous === undefined ? undefined : cellText(uiTableCell(live.previous, column), column);

    return (
        <LiveFigure text={text} previous={previous} live={live}>
            {cellContent(cell, column)}
        </LiveFigure>
    );
}

/* The first and the last column stand in line with what is above and under the table. */
const CELL_PADDING = 'px-2 py-1.5 first:pl-0 last:pr-0';

function cellLook(column: UiTableColumn): string {
    return clsx(CELL_PADDING, 'border-t border-border-soft text-text', isNumericColumn(column) ? 'text-right whitespace-nowrap' : 'text-left');
}

/*
 * Rows under a sticky head. They arrive one by one while the block streams, without animation; past fifty a
 * person asks for the rest. `sort` gives the order until a person picks a column, and the total stays the last
 * row whatever the order.
 */
export function TableRenderer({ node, context }: UiRendererProps<UiProps<'Table'>>) {
    const { t } = useTranslation('agent-chat');
    const [all, setAll] = useBlockLocal(context, node.id, () => false);
    const [picked, setPicked] = useBlockLocal<UiTableSort | null>(context, `${node.id}:sort`, () => null);
    const columns = uiTableColumns(node);

    if (columns.length === 0) {
        return <UiFallbackPart fallback={node.fallback} problem={{ kind: 'failed' }} />;
    }

    const { rows, note, total } = node.props;

    const noteOf = (row: (typeof rows)[number]): string => {
        const value = note === undefined ? undefined : row[note];

        return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
    };

    const sort = picked !== null && columns.some((column) => column.key === picked.key) ? picked : uiTableSort(node.props.sort, columns);
    const sorted = columns.find((column) => column.key === sort?.key);
    // A row keeps its place in `rows` whatever the order: live readings address it by that.
    const order = sorted === undefined || sort === null ? rows.map((_, index) => index) : uiTableOrder(rows, sorted, sort.descending);
    const shown = all ? order : order.slice(0, UI_TABLE_ROWS);

    const copiedCell = (value: unknown, column: UiTableColumn): string => {
        const cell = uiTableCell(value, column);

        return cell.kind === 'check' ? `${t(`blocks.table.${cell.mark}`)} ${cell.text}` : cellText(cell, column);
    };

    // Every row in the order on screen, also those past the fifty a person has not asked for yet.
    const copy = (): void => {
        const noted = note !== undefined && rows.some((row) => noteOf(row) !== '');
        const lines = order.map((index) => [
            ...columns.map((column) => copiedCell(rows[index]![column.key], column)),
            ...(noted ? [noteOf(rows[index]!)] : [])
        ]);
        const last = total === undefined ? [] : [[...columns.map((column) => copiedCell(total[column.key], column)), ...(noted ? [''] : [])]];

        void copyTable({ head: [...columns.map((column) => column.title), ...(noted ? [note] : [])], rows: [...lines, ...last] });
    };

    return (
        <div
            ref={threadMenuActions([{ id: 'table.copy', group: 'copy', label: t('timeline.menu.copyTable'), icon: Table2, run: copy }])}
            className="flex flex-col items-start gap-1.5"
        >
            {/* A wheel at the table's end goes on to the thread, which a bounce in the table would swallow. */}
            <ScrollArea axis="both" className="-my-1.5 max-h-80 w-full" viewportClassName="overscroll-y-auto">
                <table
                    aria-label={t('blocks.table.label', { columns: columns.map((column) => column.title).join(', ') })}
                    className="w-full border-separate border-spacing-0 tabular-nums"
                >
                    <thead className="sticky top-0 z-1 bg-ui-inset">
                        <tr>
                            {columns.map((column) => {
                                const descending = sort?.key === column.key ? sort.descending : null;

                                return (
                                    <th
                                        key={column.key}
                                        scope="col"
                                        aria-sort={descending === null ? undefined : descending ? 'descending' : 'ascending'}
                                        className={clsx(CELL_PADDING, 'font-normal whitespace-nowrap', isNumericColumn(column) ? 'text-right' : 'text-left')}
                                    >
                                        <button
                                            type="button"
                                            // The arrow stands on the side away from the cells, so a title stays in line with its column.
                                            className={clsx(
                                                'inline-flex items-center gap-1 rounded-sm text-left hover:text-text',
                                                descending === null ? 'text-text-muted' : 'text-text',
                                                isNumericColumn(column) && 'flex-row-reverse'
                                            )}
                                            onClick={() => setPicked({ key: column.key, descending: descending === false })}
                                        >
                                            {column.title}
                                            {descending !== null && <Icon icon={descending ? ArrowDown : ArrowUp} size={12} className="shrink-0" />}
                                        </button>
                                    </th>
                                );
                            })}
                        </tr>
                    </thead>
                    <tbody>
                        {shown.map((index) => {
                            const said = noteOf(rows[index]!);

                            return (
                                // Rows only ever grow at the end while a block streams, so the place of a row in `rows` is a stable key.
                                <tr key={index}>
                                    {columns.map((column, at) => (
                                        <td key={column.key} className={cellLook(column)}>
                                            <Cell
                                                value={rows[index]![column.key]}
                                                column={column}
                                                live={context.liveValue?.(node.id, 'rows', [index, column.key])}
                                            />
                                            {at === 0 && said !== '' && <div className="text-2xs wrap-break-word text-text-muted">{said}</div>}
                                        </td>
                                    ))}
                                </tr>
                            );
                        })}
                    </tbody>
                    {total !== undefined && (
                        <tfoot>
                            <tr>
                                {columns.map((column) => (
                                    <td key={column.key} className={clsx(cellLook(column), 'font-medium')}>
                                        <Cell value={total[column.key]} column={column} />
                                    </td>
                                ))}
                            </tr>
                        </tfoot>
                    )}
                </table>
            </ScrollArea>
            {!all && rows.length > UI_TABLE_ROWS && (
                <Button size="xs" variant="secondary" onClick={() => setAll(true)}>
                    {t('blocks.table.showAll', { total: formatNumber(rows.length) })}
                </Button>
            )}
        </div>
    );
}
