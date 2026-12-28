import type { UiProps, UiTone } from '@adecore/intelligent-ui';
import { Button, Icon, Pill, ScrollArea } from '@adecore/ui';
import { formatBytes, formatDuration, formatMoment, formatNumber, formatPercent, formatRounded } from '@adecore/ui/format';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, Check, CircleDashed, X, type LucideIcon } from 'lucide-react';
import { createContext, useContext, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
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

/* Up to this many entries an EntityList is a row of cells; a longer one is a list. */
const TILED_UP_TO = 4;

/*
 * Cells next to each other with a hairline between them. Every cell draws the lines at its top and its start, and the
 * first of each fall outside the grid, so the lines are right however many cells fit on a row.
 */
const CELLS = 'chat-ui-nodes chat-ui-bleed grid overflow-hidden';
const CELL = '-mt-px -ml-px flex min-w-0 flex-col border-t border-l border-border-soft px-3.5 py-2.5';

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

export function StatsRenderer({ children }: UiRendererProps<UiProps<'Stats'>>) {
    return <div className={clsx(CELLS, 'grid-cols-[repeat(auto-fit,minmax(128px,1fr))]')}>{children}</div>;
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
            className={clsx('h-5 w-full max-w-32', className)}
        >
            <path d={path} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
    );
}

/*
 * The sign says which way a value went; only a tone says whether that is good. The change and what it changed
 * from stand under the value. A value in words stands as written and compares with nothing.
 */
export function StatRenderer({ node, context }: UiRendererProps<UiProps<'Stat'>>) {
    const { t } = useTranslation('agent-chat');
    const { label, value, previous, unit, tone, trend } = node.props;
    const live = context.liveValue?.(node.id, 'value');
    // A percent sign hugs its number; any other unit stands apart from it, smaller.
    const apart = typeof value === 'number' && unit !== undefined && unit !== '' && unit !== '%';
    const withUnit = (number: number): string => uiWithUnit(formatRounded(number, 2), unit);
    const figureOf = (number: number): string => (apart ? formatRounded(number, 2) : withUnit(number));
    const change = previous === undefined || typeof value !== 'number' ? null : value - previous;
    const from = previous === undefined ? '' : formatRounded(previous, 2);
    const by = change === null || change === 0 ? '' : `${change > 0 ? '+' : '-'}${formatRounded(Math.abs(change), 2)}`;

    return (
        <div className={clsx(CELL, 'gap-0.5')}>
            <span className="max-w-full text-2xs wrap-break-word text-text-muted">{label}</span>
            <div className="flex min-w-0 items-baseline gap-1.5">
                <LiveFigure
                    text={typeof value === 'number' ? figureOf(value) : value}
                    previous={typeof live?.previous === 'number' ? figureOf(live.previous) : undefined}
                    live={live}
                    className="min-w-0 truncate text-lg font-semibold text-text tabular-nums"
                />
                {apart && <span className="max-w-1/2 shrink-0 truncate text-2xs text-text-muted">{unit}</span>}
            </div>
            {change !== null && (
                <span className={clsx('text-2xs tabular-nums', UI_TONE_TEXT[tone ?? 'neutral'])}>
                    {by === '' ? t('blocks.stat.from', { previous: from }) : t('blocks.stat.change', { change: by, previous: from })}
                </span>
            )}
            {trend !== undefined && (
                <TrendLine
                    points={trend}
                    label={t('blocks.stat.trend', { first: withUnit(trend[0]!), last: withUnit(trend.at(-1)!) })}
                    className={clsx('mt-1', tone === undefined ? 'text-accent' : UI_TONE_TEXT[tone])}
                />
            )}
        </div>
    );
}

/* Cells up to four entries and a list from five, unless `layout` says which. */
export function EntityListRenderer({ node, children }: UiRendererProps<UiProps<'EntityList'>>) {
    const count = uiChildrenOf(node, 'Entry').length;
    const { layout } = node.props;

    if (layout === undefined ? count <= TILED_UP_TO : layout === 'tiles') {
        return (
            <EntityTiles value>
                <dl className={clsx(CELLS, 'grid-cols-[repeat(auto-fit,minmax(140px,1fr))]')}>{children}</dl>
            </EntityTiles>
        );
    }

    return <dl className="chat-ui-nodes chat-ui-bleed flex flex-col gap-1.5 px-3.5 py-3">{children}</dl>;
}

export function EntryRenderer({ node, children }: UiRendererProps<UiProps<'Entry'>>) {
    const tiled = useContext(EntityTiles);
    const value = entryValue(node.props, uiNodeLabel(node)) ?? children;

    if (tiled) {
        return (
            <div className={clsx(CELL, 'gap-0.5')}>
                <dt className="text-2xs wrap-break-word text-text-muted">{node.props.label}</dt>
                <dd className="font-medium wrap-anywhere text-text">{value}</dd>
            </div>
        );
    }

    return (
        <div className="grid grid-cols-[minmax(4rem,6.5rem)_minmax(0,1fr)] gap-3">
            <dt className="wrap-anywhere text-text-muted">{node.props.label}</dt>
            <dd className="wrap-anywhere text-text">{value}</dd>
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
 * Rows under a sticky head, scrolling inside 320px and sideways when wider than the column. Rows
 * arrive one by one while the block streams, without animation; past fifty a person asks for the rest.
 * A head sorts by its column, from the order `sort` asked for until a person picks one. A note stands under the
 * first cell of its row, and the total stays the last row whatever the order.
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

    return (
        <div className="flex flex-col items-start gap-1.5">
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
