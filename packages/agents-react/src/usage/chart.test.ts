import { describe, expect, test } from 'bun:test';
import { axisOf, labelStep, linePath, linePoints, plotOf } from './plot';
import { niceScale } from './summary';

describe('the y axis', () => {
    test('rounds up to a step a person reads at a glance', () => {
        expect(niceScale(28.12)).toEqual({ max: 30, step: 10 });
        expect(niceScale(1)).toEqual({ max: 1, step: 0.5 });
        expect(niceScale(1_240_000)).toEqual({ max: 1_500_000, step: 500_000 });
    });

    test('an empty period still has an axis', () => {
        expect(niceScale(0)).toEqual({ max: 1, step: 1 });
        expect(niceScale(Number.NaN)).toEqual({ max: 1, step: 1 });
    });

    test('a metric that counts whole things never steps in halves', () => {
        expect(axisOf(2, true)).toEqual({ max: 2, step: 1 });
        expect(axisOf(2, false)).toEqual({ max: 2, step: 0.5 });
    });
});

describe('the plot', () => {
    const plot = plotOf({ width: 324, height: 140, left: 72, count: 3, max: 10, whole: false });

    test('stands between the amounts and the edge, with room for the dates', () => {
        expect([0, 1, 2].map((index) => plot.x(index))).toEqual([110, 186, 262]);
        expect(plot.y(0)).toBe(112);
        expect(plot.y(10)).toBe(12);
    });

    test('a line is flat at every slot and runs on to both edges', () => {
        const points = linePoints(plot, [0, 10, 0], 324);
        expect(points.map(([x]) => x)).toEqual([72, 110, 186, 262, 324]);
        expect(linePath(points)).toBe('M72,112C91,112 91,112 110,112C148,112 148,12 186,12C224,12 224,112 262,112C293,112 293,112 324,112');
    });

    test('dates keep their distance however many days there are', () => {
        expect(labelStep(140, false)).toBe(1);
        expect(labelStep(32, false)).toBe(5);
        expect(labelStep(11, false)).toBe(15);
        expect(labelStep(41, true)).toBe(3);
    });
});
