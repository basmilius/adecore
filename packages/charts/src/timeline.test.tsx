import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { wrap } from './charts.fixture.test.tsx';
import { Timeline, type TimelineSpan } from './index.ts';

const SPANS: TimelineSpan[] = [
    { id: 'request', parent: null, label: 'GET /orders', start: 1000, duration: 340, kind: 'http' },
    { id: 'query', parent: 'request', label: 'SELECT orders', start: 1012, duration: 40, kind: 'db' },
    { id: 'render', parent: 'request', label: 'render', start: 1100, duration: 200 },
    { id: 'partial', parent: 'render', label: 'partial', start: 1150, duration: 30 }
];

const KINDS = [
    { id: 'db', label: 'Database' },
    { id: 'http', label: 'Network' }
];

test('a row is named by its label, kind, start and duration', () => {
    const markup = renderToStaticMarkup(
        wrap(
            <Timeline.Root data={SPANS} kinds={KINDS} label="Spans">
                <Timeline.Rows />
            </Timeline.Root>
        )
    );

    expect(markup).toContain('role="tree"');
    expect(markup).toContain('aria-label="SELECT orders, Database, starts at +12 ms, takes 40 ms"');
});

test('the keyboard hint stands beside the tree, where it is no item of it', () => {
    const markup = renderToStaticMarkup(
        wrap(
            <Timeline.Root data={SPANS} kinds={KINDS} label="Spans">
                <Timeline.Rows />
            </Timeline.Root>
        )
    );

    const hintId = /role="tree"[^>]*aria-describedby="([^"]+)"/.exec(markup)![1]!;
    const tree = markup.slice(markup.indexOf('role="tree"'), markup.lastIndexOf('role="treeitem"'));
    expect(tree).not.toContain(`id="${hintId}"`);
    expect(markup).toContain(`id="${hintId}"`);
});
