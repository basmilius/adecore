import { niceScale } from './summary';

/* The amounts stand in a margin of their own, so no line runs through one. */
export const PLOT_LEFT = 72;

/* The padding of the page, which the texts in the chart keep while its lines run to the edge. */
export const PLOT_INSET = 24;

/* Room for half a line at the top of the axis. */
export const PLOT_TOP = 12;
/* Room for the dates under the lowest line. */
const PLOT_FOOT = 28;
const LABEL_SPACING = 120;

const DAY_STEPS = [1, 2, 3, 5, 7, 10, 15, 30];
const HOUR_STEPS = [1, 2, 3, 6, 12];

export interface Plot {
    width: number;
    height: number;
    left: number;
    band: number;
    /* The middle of a slot. */
    x(index: number): number;
    /* How far down a value stands, on the scale of the axis. */
    y(value: number): number;
    ticks: readonly number[];
    step: number;
    bottom: number;
}

/* A step of half a session is no step, so a metric that counts whole things never goes under one. */
export function axisOf(max: number, whole: boolean): { max: number; step: number } {
    const scale = niceScale(max);

    return whole && scale.step < 1 ? { max: Math.ceil(max), step: 1 } : scale;
}

export function plotOf({
    width,
    height,
    left,
    count,
    max,
    whole
}: {
    width: number;
    height: number;
    left: number;
    count: number;
    max: number;
    whole: boolean;
}): Plot {
    const axis = axisOf(max, whole);
    const bottom = Math.max(PLOT_TOP, height - PLOT_FOOT);
    const band = count === 0 ? 0 : Math.max(0, width - left - PLOT_INSET) / count;

    return {
        width,
        height,
        left,
        band,
        x: (index) => left + (index + 0.5) * band,
        y: (value) => bottom - (value / axis.max) * (bottom - PLOT_TOP),
        ticks: Array.from({ length: Math.round(axis.max / axis.step) }, (_, index) => (index + 1) * axis.step),
        step: axis.step,
        bottom
    };
}

/* Every how many slots a date is written, so two of them never touch. */
export function labelStep(band: number, hours: boolean): number {
    const steps = hours ? HOUR_STEPS : DAY_STEPS;

    return steps.find((step) => step * band >= LABEL_SPACING) ?? steps.at(-1)!;
}

type Point = readonly [x: number, y: number];

/* The slots at both ends run on flat to the edges, where the chart fades. */
export function linePoints(plot: Plot, values: readonly number[], end: number): Point[] {
    const points = values.map((value, index): Point => [plot.x(index), plot.y(value)]);

    return points.length === 0 ? [] : [[plot.left, points[0]![1]], ...points, [end, points.at(-1)![1]]];
}

/* Bends halfway between two slots, so the line is flat at every slot and never passes the values it joins. */
export function curveThrough(points: readonly Point[]): string {
    return points
        .slice(1)
        .map(([x, y], index) => {
            const [fromX, fromY] = points[index]!;
            const middle = round((fromX + x) / 2);

            return `C${middle},${round(fromY)} ${middle},${round(y)} ${round(x)},${round(y)}`;
        })
        .join('');
}

export function linePath(points: readonly Point[]): string {
    return points.length === 0 ? '' : `M${round(points[0]![0])},${round(points[0]![1])}${curveThrough(points)}`;
}

/* The plane between a line and the one under it. */
export function areaPath(upper: readonly Point[], lower: readonly Point[]): string {
    if (upper.length === 0) {
        return '';
    }

    const back = lower.toReversed();

    return `${linePath(upper)}L${round(back[0]![0])},${round(back[0]![1])}${curveThrough(back)}Z`;
}

function round(value: number): number {
    return Math.round(value * 10) / 10;
}
