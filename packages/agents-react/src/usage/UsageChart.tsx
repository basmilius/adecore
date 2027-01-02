import { useContentSize } from '@adecore/ui';
import clsx from 'clsx';
import { useId, type KeyboardEvent, type PointerEvent } from 'react';
import { slotAxisLabel, slotLabel, type MetricFormat } from './format';
import { areaPath, labelStep, linePath, linePoints, PLOT_INSET, PLOT_LEFT, PLOT_TOP, plotOf } from './plot';

export interface ChartSeries {
    key: string;
    color: string;
    /* How high it stands in each slot, on its own. */
    heights: readonly number[];
}

interface UsageChartProps {
    label: string;
    slots: readonly string[];
    /* The slots drawn. A day that is still going has hours nothing can have happened in. */
    count: number;
    hours: boolean;
    /* From the bottom of the stack up. */
    series: readonly ChartSeries[];
    /* The series that keep their color while a filter is on; null is all of them. */
    lit: readonly string[] | null;
    format: MetricFormat;
    /* What the average is called, or null for a period without one. */
    average: ((value: string) => string) | null;
    slot: number | null;
    onSlotChange(slot: number | null): void;
}

/* About the width of a digit at the size of the axis, for amounts longer than the margin was made for. */
const DIGIT = 8;

const DIMMED = 0.2;
/* How far the planes fade into the page at both ends. */
const FADE = 40;

/*
 * Stacked planes with a line on top of each. It shows no numbers of its own: the slot that is pointed
 * at, or reached with the arrow keys, is told by the figure and the legend above it.
 */
export function UsageChart({ label, slots, count, hours, series, lit, format, average, slot, onSlotChange }: UsageChartProps) {
    const id = useId();
    const [measure, { width, height }] = useContentSize();

    const scaled = series.map(({ heights }) => heights.slice(0, count).map((value) => value * format.scale));
    // One entry per line of the stack: what everything up to and including that series comes to.
    const stack = scaled.map((_, line) => Array.from({ length: count }, (__, index) => scaled.slice(0, line + 1).reduce((sum, row) => sum + row[index]!, 0)));
    const totals = stack.at(-1) ?? [];
    const max = Math.max(0, ...totals);

    const measured = plotOf({ width, height, left: PLOT_LEFT, count: slots.length, max, whole: format.whole });
    const longest = Math.max(0, ...measured.ticks.map((tick) => format.tick(tick, measured.step).length));
    const plot = plotOf({
        width,
        height,
        left: Math.max(PLOT_LEFT, PLOT_INSET + (longest + 1) * DIGIT),
        count: slots.length,
        max,
        whole: format.whole
    });

    const end = count === slots.length ? width : plot.x(count - 1) + plot.band / 2;
    const lines = stack.map((values) => linePoints(plot, values, end));
    const ground = linePoints(
        plot,
        Array.from({ length: count }, () => 0),
        end
    );
    const every = labelStep(plot.band, hours);
    const mean = average === null || max === 0 ? null : totals.reduce((sum, value) => sum + value, 0) / count;
    const meanY = mean === null ? 0 : Math.round(plot.y(mean)) + 0.5;
    const dimmed = (key: string): number => (lit === null || lit.includes(key) ? 1 : DIMMED);

    const point = (e: PointerEvent<HTMLDivElement>): void => {
        const index = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - plot.left) / plot.band);
        onSlotChange(index >= 0 && index < count ? index : null);
    };

    const move = (e: KeyboardEvent<HTMLDivElement>): void => {
        if (e.key === 'Escape') {
            // The first Escape lets go of the day; only the next one closes the dialog.
            if (slot !== null) {
                e.stopPropagation();
                onSlotChange(null);
            }

            return;
        }

        const last = count - 1;
        const from = slot ?? count;
        const target = {
            ArrowLeft: from - 1,
            ArrowDown: from - 1,
            ArrowRight: slot === null ? 0 : from + 1,
            ArrowUp: slot === null ? 0 : from + 1,
            Home: 0,
            End: last
        }[e.key];

        if (target !== undefined) {
            e.preventDefault();
            onSlotChange(Math.min(last, Math.max(0, target)));
        }
    };

    const spoken = slot ?? count - 1;
    const readable = `${slotLabel(slots[spoken]!)}, ${format.full((totals[spoken] ?? 0) / format.scale)}`;

    return (
        <div
            ref={measure}
            role="slider"
            tabIndex={0}
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={count - 1}
            aria-valuenow={spoken}
            aria-valuetext={readable}
            className="focus-ring relative min-h-44 grow basis-0 -outline-offset-2"
            onPointerMove={point}
            onPointerDown={point}
            onPointerLeave={() => onSlotChange(null)}
            onBlur={() => onSlotChange(null)}
            onKeyDown={move}
        >
            {width > 0 && height > 0 && (
                <svg aria-hidden width={width} height={height} className="absolute inset-0 block text-xs tabular-nums">
                    <defs>
                        <linearGradient id={`${id}-fade`} gradientUnits="userSpaceOnUse" x1={plot.left} x2={end} y1={0} y2={0}>
                            <stop offset={0} stopColor="white" stopOpacity={0} />
                            <stop offset={Math.min(0.5, FADE / 2 / (end - plot.left))} stopColor="white" />
                            <stop offset={Math.max(0.5, 1 - FADE / (end - plot.left))} stopColor="white" />
                            <stop offset={1} stopColor="white" stopOpacity={0} />
                        </linearGradient>
                        <mask id={`${id}-mask`} maskUnits="userSpaceOnUse" x={0} y={0} width={width} height={height}>
                            <rect x={plot.left} width={end - plot.left} height={height} fill={`url(#${id}-fade)`} />
                        </mask>
                    </defs>
                    {[0, ...(max === 0 ? [] : plot.ticks)].map((tick) => {
                        const y = Math.round(plot.y(tick)) + 0.5;

                        return <line key={tick} x1={0} x2={width} y1={y} y2={y} stroke="var(--border)" />;
                    })}
                    {slot !== null && (
                        <rect x={plot.left + slot * plot.band} y={PLOT_TOP} width={plot.band} height={plot.bottom - PLOT_TOP} fill="var(--track)" />
                    )}
                    <g mask={`url(#${id}-mask)`}>
                        {series.map(({ key, color }, line) => (
                            <path
                                key={key}
                                d={areaPath(lines[line]!, lines[line - 1] ?? ground)}
                                fill={color}
                                fillOpacity={0.3}
                                opacity={dimmed(key)}
                                className="transition-opacity"
                            />
                        ))}
                        {/* The lowest line last: where nothing was added to it, it is the one whose color counts. */}
                        {series
                            .map(({ key, color }, line) => (
                                <path
                                    key={key}
                                    d={linePath(lines[line]!)}
                                    fill="none"
                                    stroke={color}
                                    strokeWidth={2}
                                    opacity={dimmed(key)}
                                    className="transition-opacity"
                                />
                            ))
                            .toReversed()}
                    </g>
                    {slot !== null && (
                        <line
                            x1={Math.round(plot.x(slot)) + 0.5}
                            x2={Math.round(plot.x(slot)) + 0.5}
                            y1={PLOT_TOP}
                            y2={plot.bottom}
                            stroke="var(--border-strong)"
                        />
                    )}
                    {mean !== null && <line x1={plot.left} x2={width} y1={meanY} y2={meanY} stroke="var(--text)" strokeDasharray="3 4" opacity={0.55} />}
                    {/* The color of the page around a text, so a line that passes behind it does not cross the letters. */}
                    <g stroke="var(--surface)" strokeWidth={3} strokeLinejoin="round" style={{ paintOrder: 'stroke' }}>
                        {max > 0 &&
                            plot.ticks.map((tick) => (
                                <text key={tick} x={PLOT_INSET} y={Math.round(plot.y(tick)) + 18} fill="var(--text-muted)">
                                    {format.tick(tick, plot.step)}
                                </text>
                            ))}
                        {mean !== null && average !== null && (
                            <text x={width - PLOT_INSET} y={Math.round(meanY) + (meanY < 28 ? 18 : -6)} textAnchor="end" fill="var(--text)">
                                {average(format.tick(format.whole ? Math.round(mean) : mean, mean >= 10 ? 1 : 0.01))}
                            </text>
                        )}
                    </g>
                    {slots.map((each, index) =>
                        index % every === 0 ? (
                            <text
                                key={each}
                                x={Math.round(plot.x(index))}
                                y={height - 9}
                                textAnchor="middle"
                                className={clsx(index === slot ? 'fill-text' : 'fill-text-muted')}
                            >
                                {slotAxisLabel(each)}
                            </text>
                        ) : null
                    )}
                </svg>
            )}
        </div>
    );
}
