import type { UiProps } from '@adecore/intelligent-ui';
import clsx from 'clsx';
import { useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { uiChartLabels, uiChartText, uiChartTextWidth, type UiChartData } from '../chart-data';
import { UI_TONE_COLOR } from '../tones';
import { seriesColor, seriesTone, TonesContext, valueText, type ChartTarget } from './chart-look';
import { ChartReadout } from './ChartReadout';

/* What stands out in a chart of one series, over what stands out by itself. */
export interface ChartMarks {
    /* The side of the target that is good news. */
    good: UiProps<'Chart'>['good'];
    /* The category of this moment, or null. */
    now: number | null;
}

interface MarkedProps {
    chart: UiChartData;
    unit: string | undefined;
    target: ChartTarget | null;
    marks: ChartMarks;
    width: number;
    character: number;
    /* Only the shape, under a sentence that says what it shows. */
    small: boolean;
}

/* Above this many bars only one of them says its value. */
const VALUES_UP_TO = 12;
const GROW = 'origin-bottom transition-[scale,opacity] duration-400 ease-out motion-reduce:transition-none starting:scale-y-0';

function CategoryLabels({ labels, width, character }: { labels: readonly string[]; width: number; character: number }) {
    const { every, room } = uiChartLabels(labels, width, character);

    return (
        <div aria-hidden className="mt-1 flex text-text-muted tabular-nums">
            {labels.map((label, index) => (
                <span key={index} className="flex min-w-0 grow basis-0 justify-center whitespace-nowrap">
                    {room > 0 && index % every === 0 ? uiChartText(label, room, character) : '\u00a0'}
                </span>
            ))}
        </div>
    );
}

/* The category whose value says the most: the best one where a side is good, and otherwise the highest. */
function telling(values: readonly (number | null)[], good: ChartMarks['good']): number | null {
    let found: number | null = null;

    values.forEach((value, index) => {
        const best = found === null ? null : values[found]!;

        if (value !== null && (best === null || (good === 'below' ? value < best : value > best))) {
            found = index;
        }
    });

    return found;
}

function isGood(value: number, target: ChartTarget | null, good: ChartMarks['good']): boolean {
    return target !== null && good !== undefined && (good === 'below' ? value <= target.value : value >= target.value);
}

export function MarkedBars({ chart, unit, target, marks, width, character, small }: MarkedProps) {
    const { t } = useTranslation('agent-chat');
    const tones = useContext(TonesContext);
    const [hover, setHover] = useState<number | null>(null);
    const series = chart.series[0]!;
    const band = width / chart.labels.length;
    const quiet = !small && marks.good !== undefined && seriesTone(series.key, tones) === undefined;
    const best = telling(series.values, marks.good);

    const texts = series.values.map((value) => valueText(value, uiChartTextWidth(valueText(value, unit), character) <= band ? unit : undefined));
    const all = marks.good === undefined && texts.length <= VALUES_UP_TO && texts.every((text) => uiChartTextWidth(text, character) <= band);

    const colorOf = (value: number, index: number): string => {
        if (index === marks.now) {
            return 'var(--text)';
        }

        if (isGood(value, target, marks.good)) {
            return UI_TONE_COLOR.success;
        }

        return quiet ? 'var(--surface-active)' : seriesColor(0, series.key, tones);
    };

    const over = (index: number): string => (small ? '' : index === marks.now ? t('blocks.chart.now') : all || index === best ? texts[index]! : '');

    return (
        <div onPointerLeave={() => setHover(null)}>
            <div aria-hidden className={clsx('relative flex', small ? 'h-12' : 'mt-5 h-20', chart.labels.length > 24 ? 'gap-px' : 'gap-1')}>
                {series.values.map((value, index) => {
                    const share = value === null ? 0 : (value / chart.max) * 100;

                    return (
                        <span key={index} className="relative h-full min-w-0 grow basis-0" onPointerEnter={() => setHover(index)}>
                            {value !== null && (
                                <span
                                    className={clsx(GROW, 'absolute inset-x-0 bottom-0 min-h-0.5 rounded-t-sm')}
                                    style={{ height: `${share}%`, backgroundColor: colorOf(value, index) }}
                                />
                            )}
                            <span
                                className="absolute inset-x-0 mb-0.5 flex justify-center text-2xs leading-4 whitespace-nowrap text-text-muted tabular-nums"
                                style={{ bottom: `${share}%` }}
                            >
                                {over(index)}
                            </span>
                        </span>
                    );
                })}
                {target !== null && marks.good === undefined && (
                    <span
                        className="pointer-events-none absolute inset-x-0 border-t border-dashed border-text-muted"
                        style={{ bottom: `${(target.value / chart.max) * 100}%` }}
                    />
                )}
            </div>
            <CategoryLabels labels={chart.labels} width={width} character={character} />
            {hover !== null && (
                <ChartReadout chart={chart} index={hover} unit={unit} left={Math.min(Math.max(band * (hover + 0.5), 64), Math.max(64, width - 64))} />
            )}
        </div>
    );
}

/* Unbroken runs of values, so a gap in the series leaves a gap in the line. */
function runsOf(values: readonly (number | null)[]): { index: number; value: number }[][] {
    const runs: { index: number; value: number }[][] = [];

    values.forEach((value, index) => {
        if (value === null) {
            return;
        }

        if (index === 0 || values[index - 1] === null) {
            runs.push([]);
        }

        runs.at(-1)!.push({ index, value });
    });

    return runs;
}

const LINE_TOP = 22;
const DOT_ROOM = 4;

export function MarkedLine({ chart, unit, target, marks, width, character, small }: MarkedProps) {
    const tones = useContext(TonesContext);
    const [hover, setHover] = useState<number | null>(null);
    const series = chart.series[0]!;
    const height = small ? 48 : 104;
    const top = small ? DOT_ROOM : LINE_TOP;
    const values = series.values.filter((value) => value !== null);
    const low = Math.min(...values, target?.value ?? Infinity);
    const high = Math.max(...values, target?.value ?? -Infinity);
    // An area is the amount itself, so it stands on zero. A line shows the course, so it takes the range it runs through.
    const floor = chart.kind === 'area' ? Math.min(0, low) : low - (high - low) * 0.35;
    const span = high - floor;
    const color = seriesColor(0, series.key, tones);
    const step = chart.labels.length > 1 ? (width - 2 * DOT_ROOM) / (chart.labels.length - 1) : 0;

    const x = (index: number): number => Math.round((chart.labels.length > 1 ? DOT_ROOM + step * index : width / 2) * 10) / 10;

    const y = (value: number): number => Math.round((span > 0 ? top + ((high - value) / span) * (height - top - 2) : (top + height) / 2) * 10) / 10;

    const runs = runsOf(series.values);
    const paths = runs.map((run) => run.map(({ index, value }, i) => `${i === 0 ? 'M' : 'L'}${x(index)} ${y(value)}`).join(' '));
    const mark = small ? null : (marks.now ?? telling(series.values, marks.good));
    const marked = mark === null ? null : (series.values[mark] ?? null);
    const words = mark === null ? '' : [valueText(marked, unit), chart.labels[mark] ?? ''].filter((part) => part !== '').join(', ');
    const half = uiChartTextWidth(words, character) / 2;

    if (width <= 0) {
        return <div style={{ height: height + 24 }} />;
    }

    return (
        <div onPointerLeave={() => setHover(null)}>
            <svg width={width} height={height} aria-hidden className="block overflow-visible">
                <g className="transition-opacity duration-400 ease-out motion-reduce:transition-none starting:opacity-0" style={{ color }}>
                    {!small &&
                        runs.map((run, i) => (
                            <path
                                key={i}
                                d={`${paths[i]} L${x(run.at(-1)!.index)} ${height} L${x(run[0]!.index)} ${height} Z`}
                                fill="currentColor"
                                fillOpacity={0.14}
                            />
                        ))}
                    <path d={paths.join(' ')} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                    {runs
                        .filter((run) => run.length === 1)
                        .map(([point]) => (
                            <circle key={point!.index} cx={x(point!.index)} cy={y(point!.value)} r={2.5} fill="currentColor" />
                        ))}
                </g>
                {target !== null && (
                    <line
                        x1={0}
                        x2={width}
                        y1={y(target.value)}
                        y2={y(target.value)}
                        className="stroke-text-muted"
                        strokeDasharray="4 4"
                        shapeRendering="crispEdges"
                    />
                )}
                {mark !== null && marked !== null && (
                    <>
                        <circle cx={x(mark)} cy={y(marked)} r={4} className="fill-text" />
                        <text
                            x={Math.min(Math.max(x(mark), half), Math.max(half, width - half))}
                            y={y(marked) - 9}
                            textAnchor="middle"
                            className="fill-text stroke-surface text-xs font-semibold tabular-nums"
                            strokeWidth={3}
                            paintOrder="stroke"
                        >
                            {uiChartText(words, width, character)}
                        </text>
                    </>
                )}
                {hover !== null && series.values[hover] != null && <circle cx={x(hover)} cy={y(series.values[hover])} r={3} style={{ fill: color }} />}
                {chart.labels.map((_, index) => (
                    <rect
                        key={index}
                        x={x(index) - step / 2}
                        y={0}
                        width={Math.max(1, step)}
                        height={height}
                        fill="transparent"
                        onPointerEnter={() => setHover(index)}
                    />
                ))}
            </svg>
            {!small && (
                <div aria-hidden className="mt-1 flex justify-between gap-3 text-text-muted tabular-nums">
                    <span className="min-w-0 truncate">{chart.labels[0]}</span>
                    {chart.labels.length > 1 && <span className="min-w-0 truncate">{chart.labels.at(-1)}</span>}
                </div>
            )}
            {hover !== null && <ChartReadout chart={chart} index={hover} unit={unit} left={Math.min(Math.max(x(hover), 64), Math.max(64, width - 64))} />}
        </div>
    );
}

export function StackedColumns({ chart, unit, width, character }: Pick<MarkedProps, 'chart' | 'unit' | 'width' | 'character'>) {
    const tones = useContext(TonesContext);
    const [hover, setHover] = useState<number | null>(null);
    const band = width / chart.labels.length;

    return (
        <div onPointerLeave={() => setHover(null)}>
            <div aria-hidden className="mt-5 flex h-24 gap-2.5">
                {chart.labels.map((_, index) => {
                    const total = chart.series.reduce((sum, series) => sum + (series.values[index] ?? 0), 0);

                    return (
                        <span key={index} className="relative flex h-full min-w-0 grow basis-0 flex-col justify-end" onPointerEnter={() => setHover(index)}>
                            <span className="mb-0.5 flex justify-center text-2xs leading-4 whitespace-nowrap text-text tabular-nums">
                                {valueText(total, uiChartTextWidth(valueText(total, unit), character) <= band ? unit : undefined)}
                            </span>
                            <span
                                className={clsx(GROW, 'flex shrink-0 flex-col-reverse gap-0.5 overflow-hidden rounded-t-sm')}
                                style={{ height: `${(total / chart.max) * 100}%` }}
                            >
                                {chart.series.map((series, at) => {
                                    const value = series.values[index] ?? 0;

                                    return (
                                        value > 0 && (
                                            <span key={series.key} style={{ flex: `${value} 1 0`, backgroundColor: seriesColor(at, series.key, tones) }} />
                                        )
                                    );
                                })}
                            </span>
                        </span>
                    );
                })}
            </div>
            <CategoryLabels labels={chart.labels} width={width} character={character} />
            {hover !== null && (
                <ChartReadout chart={chart} index={hover} unit={unit} left={Math.min(Math.max(band * (hover + 0.5), 64), Math.max(64, width - 64))} />
            )}
        </div>
    );
}
