import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { wrap } from './charts.fixture.test.tsx';
import { Chart, Sparkline } from './index.ts';

interface Score {
    readonly key: string;
    readonly model: string;
    readonly effort: string;
    readonly score: number;
}

const SCORES: Score[] = [
    { key: 'a-low', model: 'Alpha', effort: 'low', score: 40 },
    { key: 'a-high', model: 'Alpha', effort: 'high', score: 52 },
    { key: 'b-low', model: 'Beta', effort: 'low', score: 31 },
    { key: 'b-mid', model: 'Beta', effort: 'mid', score: 38 }
];

test('a sparkline leaves gaps at missing or non-finite samples without losing its total or scale', () => {
    for (const kind of ['line', 'bars'] as const) {
        const render = (values: (number | null)[]) => renderToStaticMarkup(wrap(<Sparkline label="Events" kind={kind} values={values} />));
        const markup = render([2, NaN, 5, Infinity, 4]);
        expect(markup).toContain('11 in total');
        expect(markup).toBe(render([2, null, 5, null, 4]));
    }
});

test('a chart is one named stop for the keyboard and says how to move', () => {
    const markup = renderToStaticMarkup(
        wrap(
            <Chart.Root data={SCORES} x="key" label="Scores">
                <Chart.Bar value="score" label="Score" />
            </Chart.Root>
        )
    );

    expect(markup).toContain('role="group"');
    expect(markup).toContain('aria-roledescription="chart"');
    expect(markup).toContain('aria-label="Scores"');
    expect(markup).toContain('tabindex="0"');
    expect(markup).toContain('Arrow keys move between values');
});

test('a chart without data says so', () => {
    const markup = renderToStaticMarkup(
        wrap(
            <Chart.Root data={[] as Score[]} x="key" label="Scores">
                <Chart.Bar value="score" label="Score" />
            </Chart.Root>
        )
    );

    expect(markup).toContain('No data');
});
