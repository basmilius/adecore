import type { UiProps } from '@adecore/intelligent-ui';
import { Button, Icon, ScrollArea, SegmentBar, Tooltip, useMeasuredWidth, useNow } from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import type { TFunction } from 'i18next';
import { useContext, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlockLocal } from '../block-local';
import {
    UI_CHART_CHARACTER,
    UI_CHART_ROWS,
    uiChartCharacter,
    uiChartAxis,
    uiChartData,
    uiChartColumnsFit,
    uiChartLabels,
    uiChartNow,
    uiChartRange,
    uiChartText,
    uiChartTextWidth,
    uiChartValues,
    type UiChartData,
    type UiChartValues
} from '../chart-data';
import { uiNodeLabel } from '../node-text';
import type { UiRenderContext, UiRendererProps } from '../render-context';
import { UI_TONE_ICONS } from '../tones';
import { UiFallbackPart } from '../UiFallbackPart';
import { useTruncated } from '../use-truncated';
import { seriesColor, seriesTone, TonesContext, valueText, type ChartTarget, type ChartTones } from './chart-look';
import { MarkedBars, MarkedLine, StackedColumns, type ChartMarks } from './chart-marked';
import { ChartReadout } from './ChartReadout';

type ChartKind = UiProps<'Chart'>['kind'];

const HEIGHT = 160;
const HBAR_ROW = 24;
const STACKED_ROW = 28;
const PLOT_TOP = 8;
const LABEL_ROOM = 20;
/* A unit longer than this stands once above the plot instead of beside every tick. */
const UNIT_ON_TICKS = 5;
/* The narrowest band a category label is written under; narrower bands skip labels. */
const LABEL_BAND = 56;
/* Points get a dot up to this many categories; more would crowd the line. */
const DOTS_UP_TO = 30;
const GROW = 'transition-[scale,opacity] duration-400 ease-out motion-reduce:transition-none';

function unitApart(unit: string | undefined): boolean {
    return unit !== undefined && unit.length > UNIT_ON_TICKS;
}

/* Where a value axis stands and how much room its category labels get, from the labels it writes. */
function verticalLayout(chart: UiChartData, unit: string | undefined, width: number, character: number) {
    // uiChartData only hands over data whose range is finite.
    const { low, high } = uiChartRange(chart.min, chart.max)!;
    const ticks = low < 0 && high > 0 ? [low, 0, high] : [low, (low + high) / 2, high];
    const tickUnit = unitApart(unit) ? undefined : unit;

    const { axisWidth, tickTexts } = uiChartAxis(
        ticks.map((tick) => valueText(tick, tickUnit)),
        width,
        character
    );

    const band = Math.max(0, width - axisWidth) / chart.labels.length;
    const labelEvery = Math.max(1, Math.ceil(LABEL_BAND / Math.max(1, band)));

    return { low, high, ticks, tickTexts, axisWidth, band, labelEvery, labelRoom: Math.min(band * labelEvery, Math.max(0, width - axisWidth)) };
}

/* Whether a drawing in SVG at this width cuts a category label short, which then offers the values to read it whole; HTML rows are measured where they stand. */
function labelsCut(chart: UiChartData, unit: string | undefined, width: number, character: number): boolean {
    if (width <= 0 || chart.kind === 'hbar' || chart.kind === 'stacked') {
        return false;
    }

    const { labelRoom } = verticalLayout(chart, unit, width, character);

    return chart.labels.some((label) => uiChartTextWidth(label, character) > labelRoom);
}

/* The character width of chart type, which follows the root font size; a drawing depends on a measured width, so only a page reads it. */
function useChartCharacter(): number {
    const [character] = useState(() =>
        typeof document === 'undefined' ? UI_CHART_CHARACTER : uiChartCharacter(Number.parseFloat(getComputedStyle(document.documentElement).fontSize))
    );

    return character;
}

/* The height a chart will take, which its place holds while the node streams. */
function chartHeight(kind: ChartKind, rows: number): number {
    const count = Math.max(1, Math.min(rows, UI_CHART_ROWS));

    return kind === 'hbar' ? count * HBAR_ROW : kind === 'stacked' ? count * STACKED_ROW : HEIGHT;
}

/* One sentence with the main point over all of the data, drawn or not, which a screen reader hears in place of the drawing. */
function chartSummary(values: UiChartValues, unit: string | undefined, t: TFunction<'agent-chat'>): string {
    let top: { label: string; series: string; value: number } | null = null;

    for (const series of values.series) {
        for (let i = 0; i < series.values.length; i++) {
            const value = series.values[i];

            if (value !== null && value !== undefined && (top === null || value > top.value)) {
                top = { label: values.labels[i] ?? '', series: series.key, value };
            }
        }
    }

    if (top === null) {
        return t('blocks.chart.values');
    }

    return values.series.length > 1
        ? t('blocks.chart.summarySeries', { count: values.labels.length, series: top.series, label: top.label, value: valueText(top.value, unit) })
        : t('blocks.chart.summary', { count: values.labels.length, label: top.label, value: valueText(top.value, unit) });
}

/*
 * A series with a tone shows the tone's icon in place of its square, so the tone is never its color alone. A target
 * stands here where the plot has no room to write beside its line.
 */
function Legend({ chart, named, target, good }: { chart: UiChartData; named: boolean; target: ChartTarget | null; good: boolean }) {
    const tones = useContext(TonesContext);

    return (
        <div aria-hidden className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-text-muted">
            {(named ? chart.series : []).map((series, index) => {
                const tone = seriesTone(series.key, tones);
                const color = seriesColor(index, series.key, tones);

                return (
                    <span key={series.key} className="flex items-center gap-1.5">
                        {tone === undefined ? (
                            <span className="size-2 rounded-xs" style={{ backgroundColor: color }} />
                        ) : (
                            <span className="flex" style={{ color }}>
                                <Icon icon={UI_TONE_ICONS[tone]} size={12} />
                            </span>
                        )}
                        {series.key}
                    </span>
                );
            })}
            {target !== null && (
                <span className="flex items-center gap-1.5">
                    {good ? <span className="size-2 rounded-full bg-positive" /> : <span className="h-3 border-l border-dashed border-text-muted" />}
                    {target.label}
                </span>
            )}
        </div>
    );
}

/* The dashed line of a target through one row of bars, reaching over the gap to the next so the rows share it. */
function TargetMark({ at }: { at: number }) {
    return <span aria-hidden className="pointer-events-none absolute -inset-y-1.5 border-l border-dashed border-text-muted" style={{ left: `${at}%` }} />;
}

/* Every number of the data, for a screen reader, and on screen once a person opens it. */
function ValuesTable({ values, unit, shown }: { values: UiChartValues; unit: string | undefined; shown: boolean }) {
    const { t } = useTranslation('agent-chat');
    const tones = useContext(TonesContext);

    const table = (
        <table className={shown ? 'w-full border-collapse text-xs tabular-nums' : undefined}>
            <caption className={shown ? 'sr-only' : undefined}>{t('blocks.chart.values')}</caption>
            <thead className={shown ? 'sticky top-0 z-1 bg-surface-hover' : undefined}>
                <tr>
                    <td />
                    {values.series.map((series) => {
                        const tone = seriesTone(series.key, tones);

                        return (
                            <th
                                key={series.key}
                                scope="col"
                                className={shown ? 'h-8 px-2 text-right font-medium whitespace-nowrap text-text-muted' : undefined}
                            >
                                {series.key}
                                {tone !== undefined && <span className="sr-only">, {t(`blocks.event.tone.${tone}`)}</span>}
                            </th>
                        );
                    })}
                </tr>
            </thead>
            <tbody>
                {values.labels.map((label, index) => (
                    <tr key={index} className={shown ? 'border-t border-border-soft' : undefined}>
                        <th scope="row" className={shown ? 'h-8 px-2 text-left font-normal wrap-anywhere text-text-muted' : undefined}>
                            {label}
                        </th>
                        {values.series.map((series) => (
                            <td key={series.key} className={shown ? 'h-8 px-2 text-right whitespace-nowrap text-text' : undefined}>
                                {valueText(series.values[index] ?? null, unit)}
                            </td>
                        ))}
                    </tr>
                ))}
            </tbody>
        </table>
    );

    // A table grows to its widest cell whatever width it is given, so it is hidden inside a block that clips.
    if (!shown) {
        return <div className="sr-only">{table}</div>;
    }

    return (
        <ScrollArea axis="both" className="max-h-80 w-full rounded-md border border-border-soft">
            {table}
        </ScrollArea>
    );
}

function VerticalChart({
    chart,
    kind,
    unit,
    target,
    width,
    character
}: {
    chart: UiChartData;
    kind: 'bar' | 'line' | 'area';
    unit: string | undefined;
    target: ChartTarget | null;
    width: number;
    character: number;
}) {
    const [hover, setHover] = useState<number | null>(null);
    const tones = useContext(TonesContext);
    const { low, high, ticks, tickTexts, axisWidth, band, labelEvery, labelRoom } = verticalLayout(chart, unit, width, character);
    const plotHeight = HEIGHT - PLOT_TOP - Math.round((LABEL_ROOM * character) / UI_CHART_CHARACTER);

    const y = (value: number): number => Math.round(PLOT_TOP + ((high - value) / (high - low)) * plotHeight);

    const baseline = y(0);

    const center = (index: number): number => Math.round(axisWidth + band * index + band / 2);

    const gap = band * 0.2;
    const barWidth = Math.max(1, (band - gap) / chart.series.length);

    const labelAt = (index: number, text: string): number => {
        const half = uiChartTextWidth(text, character) / 2;

        return Math.round(Math.min(Math.max(center(index), axisWidth + half), width - half));
    };

    const segments = (values: (number | null)[]): string =>
        values
            .map((value, index) => (value === null ? null : `${center(index)} ${y(value)}`))
            .reduce<string[]>((paths, point, index, all) => {
                if (point !== null) {
                    paths.push(`${index === 0 || all[index - 1] === null ? 'M' : 'L'}${point}`);
                }

                return paths;
            }, [])
            .join(' ');

    // Each unbroken run of values closes on the zero line, so a gap in a series leaves a gap in its area.
    const areas = (values: (number | null)[]): string => {
        const shapes: string[] = [];
        let run: string[] = [];
        let first = 0;

        values.forEach((value, index) => {
            if (value !== null) {
                first = run.length === 0 ? index : first;
                run.push(`L${center(index)} ${y(value)}`);
            }

            if (run.length > 0 && (value === null || index === values.length - 1)) {
                const last = value === null ? index - 1 : index;
                shapes.push(`M${center(first)} ${baseline} ${run.join(' ')} L${center(last)} ${baseline} Z`);
                run = [];
            }
        });

        return shapes.join(' ');
    };

    return (
        <>
            <svg width={width} height={HEIGHT} aria-hidden className="block overflow-visible" onPointerLeave={() => setHover(null)}>
                {hover !== null && (
                    <rect x={Math.round(axisWidth + band * hover)} y={PLOT_TOP} width={Math.round(band)} height={plotHeight} className="fill-surface-hover" />
                )}
                {ticks.map((tick, index) => (
                    <g key={tick}>
                        <line
                            x1={axisWidth}
                            x2={width}
                            y1={y(tick)}
                            y2={y(tick)}
                            className={tick === 0 ? 'stroke-border' : 'stroke-border-soft'}
                            shapeRendering="crispEdges"
                        />
                        <text x={axisWidth - 6} y={y(tick)} dy="0.32em" textAnchor="end" className="fill-text-faint text-xs tabular-nums">
                            {tickTexts[index]}
                        </text>
                    </g>
                ))}
                {chart.labels.map((label, index) => {
                    if (index % labelEvery !== 0) {
                        return null;
                    }

                    const text = uiChartText(label, labelRoom, character);

                    return (
                        <text key={index} x={labelAt(index, text)} y={HEIGHT - 4} textAnchor="middle" className="fill-text-faint text-xs">
                            {text}
                        </text>
                    );
                })}
                {kind === 'bar' ? (
                    <g className={clsx(GROW, 'starting:scale-y-0')} style={{ transformOrigin: `0px ${baseline}px` }}>
                        {chart.series.map((series, at) =>
                            series.values.map((value, index) =>
                                value === null ? null : (
                                    <rect
                                        key={`${series.key}:${index}`}
                                        x={Math.round(axisWidth + band * index + gap / 2 + barWidth * at)}
                                        y={Math.min(y(value), baseline)}
                                        width={Math.max(1, Math.round(barWidth) - 1)}
                                        height={Math.abs(y(value) - baseline)}
                                        rx={2}
                                        style={{ fill: seriesColor(at, series.key, tones) }}
                                    />
                                )
                            )
                        )}
                    </g>
                ) : (
                    <g className={clsx(GROW, 'starting:opacity-0')}>
                        {chart.series.map((series, at) => (
                            <g key={series.key} style={{ color: seriesColor(at, series.key, tones) }}>
                                {kind === 'area' && <path d={areas(series.values)} fill="currentColor" fillOpacity={0.16} stroke="none" />}
                                <path
                                    d={segments(series.values)}
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth={2}
                                    strokeLinejoin="round"
                                    strokeLinecap="round"
                                />
                                {chart.labels.length <= DOTS_UP_TO &&
                                    series.values.map((value, index) =>
                                        value === null ? null : <circle key={index} cx={center(index)} cy={y(value)} r={3} fill="currentColor" />
                                    )}
                            </g>
                        ))}
                    </g>
                )}
                {target !== null && (
                    <g>
                        <line
                            x1={axisWidth}
                            x2={width}
                            y1={y(target.value)}
                            y2={y(target.value)}
                            className="stroke-text-muted"
                            strokeDasharray="4 4"
                            shapeRendering="crispEdges"
                        />
                        {/* Under the line where it runs along the top. The outline keeps the words apart from a bar behind them. */}
                        <text
                            x={width}
                            y={y(target.value) + (y(target.value) < PLOT_TOP + LABEL_ROOM ? 14 : -5)}
                            textAnchor="end"
                            className="fill-text stroke-surface text-2xs tabular-nums"
                            strokeWidth={3}
                            paintOrder="stroke"
                        >
                            {uiChartText(target.label, width - axisWidth, character)}
                        </text>
                    </g>
                )}
                {chart.labels.map((_, index) => (
                    <rect
                        key={index}
                        x={Math.round(axisWidth + band * index)}
                        y={0}
                        width={Math.max(1, Math.round(band))}
                        height={HEIGHT}
                        fill="transparent"
                        onPointerEnter={() => setHover(index)}
                    />
                ))}
            </svg>
            {hover !== null && <ChartReadout chart={chart} index={hover} unit={unit} left={Math.min(Math.max(center(hover), 64), Math.max(64, width - 64))} />}
        </>
    );
}

/* A row of 24px per category, its label beside the bars, which grow from zero to either side. */
function HorizontalChart({ chart, unit, target }: { chart: UiChartData; unit: string | undefined; target: ChartTarget | null }) {
    const tones = useContext(TonesContext);
    const valueUnit = unitApart(unit) ? undefined : unit;
    const { low, high } = uiChartRange(chart.min, chart.max)!;
    const span = high - low;
    const zero = (-low / span) * 100;
    const single = chart.series.length === 1;

    return (
        <div aria-hidden className="flex flex-col">
            {chart.labels.map((label, index) => (
                <div key={index} className="flex h-6 items-center gap-2 text-xs">
                    <span className="w-2/5 max-w-36 shrink-0 truncate text-text-muted">{label}</span>
                    <span className="relative flex min-w-0 grow flex-col justify-center gap-px">
                        {low < 0 && <span className="absolute inset-y-0 w-px bg-border" style={{ left: `${zero}%` }} />}
                        {chart.series.map((series, at) => {
                            const value = series.values[index] ?? 0;

                            return (
                                <span key={series.key} className={clsx('relative block', single ? 'h-3' : 'h-1')}>
                                    <span
                                        className={clsx(GROW, 'absolute inset-y-0 rounded-sm starting:scale-x-0', value < 0 ? 'origin-right' : 'origin-left')}
                                        style={{
                                            left: `${((Math.min(value, 0) - low) / span) * 100}%`,
                                            width: `${(Math.abs(value) / span) * 100}%`,
                                            backgroundColor: seriesColor(at, series.key, tones)
                                        }}
                                    />
                                </span>
                            );
                        })}
                        {target !== null && <TargetMark at={((target.value - low) / span) * 100} />}
                    </span>
                    {single && (
                        <span className="max-w-1/3 min-w-12 shrink-0 truncate text-right text-text tabular-nums">
                            {valueText(chart.series[0]!.values[index] ?? null, valueUnit)}
                        </span>
                    )}
                </div>
            ))}
        </div>
    );
}

/* A bar per category split into its series, on one scale so the rows compare. */
function StackedChart({ chart, unit, target }: { chart: UiChartData; unit: string | undefined; target: ChartTarget | null }) {
    const tones = useContext(TonesContext);

    return (
        <div className="flex flex-col gap-2">
            {chart.labels.map((label, index) => (
                <div key={index} className="flex items-center gap-2 text-xs">
                    {chart.labels.length > 1 && <span className="w-2/5 max-w-36 shrink-0 truncate text-text-muted">{label}</span>}
                    <span className="relative flex min-w-0 grow">
                        <SegmentBar
                            size="sm"
                            className="grow"
                            label={label}
                            range={[0, chart.max]}
                            parts={chart.series.map((series, at) => ({
                                value: series.values[index] ?? 0,
                                color: seriesColor(at, series.key, tones),
                                label: `${series.key} ${valueText(series.values[index] ?? 0, unit)}`
                            }))}
                        />
                        {target !== null && <TargetMark at={(target.value / chart.max) * 100} />}
                    </span>
                    <span aria-hidden className="min-w-10 shrink-0 text-right text-text tabular-nums">
                        {valueText(
                            chart.series.reduce((sum, series) => sum + (series.values[index] ?? 0), 0),
                            unitApart(unit) ? undefined : unit
                        )}
                    </span>
                </div>
            ))}
        </div>
    );
}

/* What the drawing leaves out or draws otherwise, said in words, with every value a press away. */
function ChartNotes({
    chart,
    requested,
    cut,
    values,
    unit,
    context,
    nodeId
}: {
    chart: UiChartData;
    requested: ChartKind;
    cut: boolean;
    values: UiChartValues;
    unit: string | undefined;
    context: UiRenderContext;
    nodeId: string;
}) {
    const { t } = useTranslation('agent-chat');
    const [shown, setShown] = useBlockLocal(context, `${nodeId}:values`, () => false);

    const notes = [
        ...(chart.truncated ? [t('blocks.chart.rowsLeftOut', { shown: formatNumber(chart.labels.length), total: formatNumber(chart.total) })] : []),
        ...(chart.omitted.length > 0 ? [t('blocks.chart.seriesLeftOut', { count: chart.omitted.length, series: chart.omitted.join(', ') })] : []),
        ...(requested === 'stacked' && chart.kind !== 'stacked' ? [t('blocks.chart.sideBySide')] : [])
    ];

    const partial = chart.truncated || chart.omitted.length > 0 || cut;
    const [measure, truncated] = useTruncated<HTMLSpanElement>();
    const toggle = shown ? t('blocks.chart.hideValues') : t('blocks.chart.showValues');

    return (
        <>
            {notes.length > 0 && (
                <div className="flex flex-col gap-0.5 text-xs text-text-muted">
                    {notes.map((note) => (
                        <p key={note}>{note}</p>
                    ))}
                </div>
            )}
            {partial && (
                <Tooltip label={toggle} disabled={!truncated}>
                    <Button size="xs" variant="secondary" className="max-w-full self-start" aria-expanded={shown} onClick={() => setShown(!shown)}>
                        <span ref={measure} className="min-w-0 truncate">
                            {toggle}
                        </span>
                    </Button>
                </Tooltip>
            )}
            <ValuesTable values={values} unit={unit} shown={partial && shown} />
        </>
    );
}

function DrawnChart({
    chart,
    requested,
    data,
    unit,
    title,
    tones,
    target,
    marks,
    sentence,
    context,
    nodeId
}: {
    chart: UiChartData;
    requested: ChartKind;
    data: UiProps<'Chart'>['data'];
    unit: string | undefined;
    title: string | undefined;
    tones: ChartTones;
    target: ChartTarget | null;
    marks: ChartMarks;
    /* What the chart says in words, over a small shape of it that backs it up. */
    sentence: ReactNode;
    context: UiRenderContext;
    nodeId: string;
}) {
    const { t } = useTranslation('agent-chat');
    const [measure, width] = useMeasuredWidth();
    const character = useChartCharacter();
    const [measureRows, rowsCut] = useTruncated<HTMLDivElement>(true);
    const values = uiChartValues(data);
    const { kind } = chart;
    const named = chart.series.length > 1 || chart.series.some((series) => seriesTone(series.key, tones) !== undefined);
    const small = sentence !== null;
    // One series reads without an axis: what matters in it is marked, and the rest is a hover away.
    const marked = chart.series.length === 1 && (kind === 'line' || kind === 'area' || (kind === 'bar' && chart.min >= 0));
    const columns = kind === 'stacked' && !small && target === null && uiChartColumnsFit(chart, width, character);
    // The sentence says what the good side is; a line across the plot still needs its name.
    const beside = kind === 'hbar' || kind === 'stacked' || (marked && !(small && marks.good !== undefined));
    const besidePlot = beside ? target : null;
    const titled = title !== undefined && title !== '';
    const summary = chartSummary(values, unit, t);

    return (
        <TonesContext value={tones}>
            <figure className="flex flex-col gap-2.5">
                {(titled || named || besidePlot !== null) && (
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
                        {titled && <figcaption className="min-w-0 font-medium wrap-break-word text-text">{title}</figcaption>}
                        {(named || besidePlot !== null) && <Legend chart={chart} named={named} target={besidePlot} good={marks.good !== undefined} />}
                    </div>
                )}
                {sentence !== null && <div className="text-sm wrap-break-word text-text">{sentence}</div>}
                {unitApart(unit) && <p className="text-2xs text-text-faint">{unit}</p>}
                <div
                    ref={measure}
                    role="img"
                    aria-label={target === null ? summary : t('blocks.chart.withTarget', { summary, target: target.label })}
                    className="relative"
                >
                    {marked && kind === 'bar' ? (
                        <MarkedBars chart={chart} unit={unit} target={target} marks={marks} width={width} character={character} small={small} />
                    ) : marked ? (
                        <MarkedLine chart={chart} unit={unit} target={target} marks={marks} width={width} character={character} small={small} />
                    ) : columns ? (
                        <StackedColumns chart={chart} unit={unitApart(unit) ? undefined : unit} width={width} character={character} />
                    ) : kind === 'hbar' || kind === 'stacked' ? (
                        <div ref={measureRows}>
                            {kind === 'hbar' ? (
                                <HorizontalChart chart={chart} unit={unit} target={target} />
                            ) : (
                                <StackedChart chart={chart} unit={unit} target={target} />
                            )}
                        </div>
                    ) : (
                        <div style={{ height: HEIGHT }}>
                            {width > 0 && <VerticalChart chart={chart} kind={kind} unit={unit} target={target} width={width} character={character} />}
                        </div>
                    )}
                </div>
                <ChartNotes
                    chart={chart}
                    requested={requested}
                    cut={rowsCut || (marked ? kind === 'bar' && uiChartLabels(chart.labels, width, character).cut : labelsCut(chart, unit, width, character))}
                    values={values}
                    unit={unit}
                    context={context}
                    nodeId={nodeId}
                />
            </figure>
        </TonesContext>
    );
}

/*
 * Draws only once its node closed; until then a quiet surface of the height it will take holds its
 * place. It grows in once, and not at all for a person who asked for less motion.
 */
export function ChartRenderer({ node, children, context }: UiRendererProps<UiProps<'Chart'>>) {
    const { kind, data, unit, title, tones, target: value, targetLabel, good, now } = node.props;
    const { t } = useTranslation('agent-chat');
    const clock = useNow(60_000);
    const chart = node.complete ? uiChartData(data, kind, value) : null;

    if (!node.complete) {
        return <div aria-hidden className="rounded-lg bg-ui-tile" style={{ height: chartHeight(kind, data.length) }} />;
    }

    if (chart === null) {
        return <UiFallbackPart fallback={node.fallback} problem={{ kind: 'failed' }} />;
    }

    const at = value === undefined ? '' : valueText(value, unit);
    const side = good === undefined ? at : t(`blocks.chart.${good}`, { target: at });

    // Stacked bars start at zero, so a line below it has no place among them.
    const target = value === undefined || (chart.kind === 'stacked' && value < 0) ? null : { value, label: targetLabel || side };

    return (
        <DrawnChart
            chart={chart}
            requested={kind}
            data={data}
            unit={unit}
            title={title}
            tones={tones}
            target={target}
            marks={{ good: value === undefined ? undefined : good, now: now === true ? uiChartNow(chart.labels, clock) : null }}
            sentence={uiNodeLabel(node) === '' ? null : children}
            context={context}
            nodeId={node.id}
        />
    );
}
