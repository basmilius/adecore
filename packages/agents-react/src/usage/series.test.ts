import { describe, expect, test } from 'bun:test';
import type { UsageBucket, UsageSummaryResult, UsageTotals } from '@adecore/agent-contracts';
import { coverProject, OTHER_KEY, seriesOf, stackHeights, type UsageFilter } from './series';
import { deriveUsage, modelKey, type UsageView } from './summary';

const totals = (output: number): UsageTotals => ({ calls: 1, input: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output, reasoning: 0 });

/* One day with a model per amount, all of one provider. */
function viewOf(costs: readonly number[], patch: Partial<UsageSummaryResult> = {}): UsageView {
    const rows = costs.map((costUsd, index) => ({ provider: 'claude' as const, model: `model-${index}`, totals: totals(costUsd), costUsd }));

    return deriveUsage({
        from: '2026-09-10',
        to: '2026-09-10',
        resolution: 'day',
        timeZone: 'UTC',
        buckets: rows.map((row): UsageBucket => ({ ...row, slot: '2026-09-10', cacheSavingsUsd: 0, sessions: 2 })),
        models: rows.map((row) => ({ ...row, priceBasis: 'exact', pricedAs: null, sessions: 2 })),
        projects: [],
        sessions: 3,
        slots: [{ slot: '2026-09-10', sessionsByProvider: { claude: 3 }, projects: [] }],
        scan: { at: 0, files: 0, changedFiles: 0, durationMs: 0, running: false, failed: false },
        pricing: { source: 'snapshot', fetchedAt: null, models: 0 },
        rate: null,
        roots: [],
        ...patch
    });
}

const key = (index: number): string => modelKey('claude', `model-${index}`);

describe('what the chart stacks', () => {
    test('six fit, and from the seventh on the smallest share the last one', () => {
        expect(seriesOf(viewOf([6, 5, 4, 3, 2, 1]), 'models', 'cost', null)).toHaveLength(6);

        const series = seriesOf(viewOf([7, 6, 5, 4, 3, 2, 1]), 'models', 'cost', null);
        expect(series.map((entry) => entry.key)).toEqual([key(0), key(1), key(2), key(3), key(4), OTHER_KEY]);
        expect(series.at(-1)).toMatchObject({ members: [key(5), key(6)], figures: { cost: 3, sessions: null } });
    });

    test('a row that is held keeps a place of its own, however small it is', () => {
        const series = seriesOf(viewOf([7, 6, 5, 4, 3, 2, 1]), 'models', 'cost', key(6));
        expect(series.map((entry) => entry.key)).toEqual([key(0), key(1), key(2), key(3), key(6), OTHER_KEY]);
    });

    test('a model keeps its color under another metric', () => {
        const view = viewOf([1, 9], {});
        const colors = (metric: 'cost' | 'sessions') => new Map(seriesOf(view, 'models', metric, null).map((entry) => [entry.key, entry.color]));
        expect(colors('sessions')).toEqual(colors('cost'));
    });

    test('sessions two models share are not stacked twice', () => {
        const view = viewOf([2, 1]);
        const heights = stackHeights(seriesOf(view, 'models', 'sessions', null), view.slotTotals, 'models', 'sessions', view);
        expect(heights).toEqual([[1.5], [1.5]]);
    });
});

describe('a filter on a project', () => {
    const project = {
        folder: '/work/repo',
        name: 'repo',
        projectId: null,
        totals: totals(10),
        costUsd: 10,
        sessions: 5,
        byProvider: { claude: { costUsd: 7, tokens: 7, sessions: 4 }, codex: { costUsd: 3, tokens: 3, sessions: 2 } }
    };

    const models = [
        { provider: 'claude' as const, model: 'opus', totals: totals(7), costUsd: 7, cacheSavingsUsd: 0, sessions: 4 },
        { provider: 'codex' as const, model: 'sol', totals: totals(3), costUsd: 3, cacheSavingsUsd: 0, sessions: 2 }
    ];

    const none = { cost: 0, tokens: 0, sessions: 0, output: 0, savings: 0 };
    const row = viewOf([], { projects: [{ ...project, models }] }).projects[0]!;
    const older = viewOf([], { projects: [project] }).projects[0]!;

    test('leaves the part of that provider or model, with its own sessions', () => {
        const provider = coverProject(row, { split: 'providers', members: ['codex'], figures: none });
        expect(provider).toMatchObject({ dimmed: false, figures: { cost: 3, sessions: 2 } });
        expect([...provider!.parts!]).toEqual([modelKey('codex', 'sol')]);

        const model = coverProject(row, { split: 'models', members: [modelKey('claude', 'opus')], figures: none });
        expect(model).toMatchObject({ dimmed: false, figures: { cost: 7, sessions: 4 } });
    });

    test('dims a project that has nothing of it', () => {
        expect(coverProject(row, { split: 'providers', members: ['grok'], figures: none })!.dimmed).toBe(true);
    });

    test('says nothing about models where the host splits a project per provider only', () => {
        const filter: UsageFilter = { split: 'models', members: [modelKey('claude', 'opus')], figures: none };
        expect(coverProject(older, filter)).toBeNull();
        expect(coverProject(older, { ...filter, split: 'providers', members: ['claude'] })).toMatchObject({ dimmed: false, figures: { cost: 7 } });
    });
});
