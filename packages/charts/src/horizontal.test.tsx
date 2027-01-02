import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { wrap } from './charts.fixture.test.tsx';
import { Chart } from './index.ts';

interface Folder {
    readonly path: string;
    readonly code: number;
    readonly tests: number;
}

const FOLDERS: Folder[] = [
    { path: 'packages/editor/src/language', code: 60, tests: 20 },
    { path: 'packages/ui', code: 40, tests: 10 },
    { path: 'docs', code: 30, tests: 0 },
    { path: 'scripts', code: 10, tests: 5 }
];

test('a horizontal chart takes its height from its rows and says how to move between them', () => {
    const markup = renderToStaticMarkup(
        wrap(
            <Chart.Root data={FOLDERS} x="path" orientation="horizontal" rowHeight={30} label="Lines per folder">
                <Chart.Bar value="code" label="Code" />
            </Chart.Root>
        )
    );

    // 8 over the plot and four rows of 30.
    expect(markup).toContain('height="128"');
    expect(markup).toContain('Up and Down move between rows');
});
