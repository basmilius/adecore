import { describe, expect, test } from 'bun:test';
import type { UsageBucket, UsageSummaryResult, UsageTotals } from '@adecore/agent-contracts';
import { homePath, metricFormat, moneyFormat } from './format';
import { byMetric, canChart, changeOf, deriveUsage, enumerateSlots } from './summary.ts';

function totals(patch: Partial<UsageTotals> = {}): UsageTotals {
    return {
        calls: 1,
        input: 100,
        cacheRead: 900,
        cacheWrite: 50,
        cacheWrite1h: 0,
        output: 40,
        reasoning: 10,
        ...patch
    };
}

function bucket(patch: Partial<UsageBucket>): UsageBucket {
    return {
        slot: '2026-09-10',
        provider: 'claude',
        model: 'claude-opus-5',
        totals: totals(),
        costUsd: 1,
        cacheSavingsUsd: 0.25,
        sessions: 1,
        ...patch
    };
}

function summary(buckets: UsageBucket[], patch: Partial<UsageSummaryResult> = {}): UsageSummaryResult {
    return {
        from: '2026-09-08',
        to: '2026-09-10',
        resolution: 'day',
        timeZone: 'Europe/Amsterdam',
        buckets,
        models: [],
        projects: [],
        sessions: 3,
        scan: { at: 0, files: 0, changedFiles: 0, durationMs: 0, running: false, failed: false },
        pricing: { source: 'litellm', fetchedAt: null, models: 0 },
        rate: null,
        roots: [],
        ...patch
    };
}

describe('the slots of a period', () => {
    test('a day period keeps every calendar day, including the empty ones', () => {
        expect(enumerateSlots({ from: '2026-09-08', to: '2026-09-10', resolution: 'day' })).toEqual(['2026-09-08', '2026-09-09', '2026-09-10']);
    });

    test('a period that spans a month end counts on', () => {
        expect(enumerateSlots({ from: '2026-08-30', to: '2026-09-01', resolution: 'day' })).toEqual(['2026-08-30', '2026-08-31', '2026-09-01']);
    });

    test('today is the 24 hours of one day', () => {
        const slots = enumerateSlots({ from: '2026-09-10', to: '2026-09-10', resolution: 'hour' });
        expect(slots).toHaveLength(24);
        expect(slots[0]).toBe('2026-09-10T00');
        expect(slots.at(-1)).toBe('2026-09-10T23');
    });
});

describe('the figures of a period', () => {
    const buckets = [
        bucket({ slot: '2026-09-08', costUsd: 2 }),
        bucket({ slot: '2026-09-10', costUsd: 3 }),
        bucket({ slot: '2026-09-10', provider: 'codex', model: 'gpt-5.6', costUsd: 1 })
    ];

    test('every slot has the figures of every provider, and an empty one has none', () => {
        const view = deriveUsage(summary(buckets));
        expect(view.slotTotals.map((figures) => figures.cost)).toEqual([2, 0, 4]);
        expect(view.slotTotals.map((figures) => figures.tokens)).toEqual([1_090, 0, 2_180]);
        expect(view.slotProviders.get('codex')!.map((figures) => figures.cost)).toEqual([0, 0, 1]);
        expect(view.totals).toEqual({ cost: 6, tokens: 3_270, sessions: 3, output: 120, savings: 0.75 });
    });

    test('an unpriced bucket counts its tokens and leaves the cost to the others', () => {
        const view = deriveUsage(summary([bucket({ costUsd: null }), bucket({ slot: '2026-09-09', costUsd: 2 })]));
        expect(view.totals).toMatchObject({ cost: 2, output: 80 });
    });

    test('a period without a single price has no cost, which is not a cost of nothing', () => {
        expect(deriveUsage(summary([bucket({ costUsd: null })])).totals.cost).toBeNull();
        expect(deriveUsage(summary([])).totals.cost).toBe(0);
    });

    test('a bucket outside the slots of the period still counts towards the totals', () => {
        const view = deriveUsage(summary([bucket({ slot: '2026-01-01', costUsd: 5 })]));
        expect(view.totals.cost).toBe(5);
        expect(view.slotTotals.every((figures) => figures.cost === 0)).toBe(true);
    });

    test('sorts by the picked metric, with what has no number last', () => {
        const rows = [null, 1, 9].map((cost) => ({ figures: { cost, tokens: 0, sessions: 0, output: 0, savings: 0 } }));
        expect(byMetric(rows, 'cost').map((row) => row.figures.cost)).toEqual([9, 1, null]);
    });
});

describe('sessions', () => {
    const buckets = [bucket({ slot: '2026-09-08' }), bucket({ slot: '2026-09-08', model: 'claude-haiku-5' }), bucket({ slot: '2026-09-10' })];

    test('a slot has the sessions the host counted, never the sum of its models', () => {
        const view = deriveUsage(
            summary(buckets, {
                slots: [
                    { slot: '2026-09-08', sessionsByProvider: { claude: 1 }, projects: [] },
                    { slot: '2026-09-10', sessionsByProvider: { claude: 1 }, projects: [] }
                ]
            })
        );

        expect(view.slotTotals.map((figures) => figures.sessions)).toEqual([1, 0, 1]);
        expect(canChart(view, 'sessions')).toBe(true);
    });

    test('an older host has the sessions of the period and none per slot, provider or project', () => {
        const view = deriveUsage(
            summary(buckets, {
                projects: [
                    { folder: '/work/repo', name: 'repo', projectId: null, totals: totals(), costUsd: 1, byProvider: { claude: { costUsd: 1, tokens: 1_090 } } }
                ]
            })
        );

        expect(view.totals.sessions).toBe(3);
        expect(view.slotTotals.map((figures) => figures.sessions)).toEqual([null, null, null]);
        expect(canChart(view, 'sessions')).toBe(false);
        expect(view.providers[0]!.figures.sessions).toBeNull();
        expect(view.slotProjects).toBeNull();
        expect(view.projects[0]!.figures).toEqual({ cost: 1, tokens: 1_090, sessions: null, output: 40, savings: null });
        expect(view.projects[0]!.parts).toEqual([
            { key: 'claude', provider: 'claude', model: null, figures: { cost: 1, tokens: 1_090, sessions: null, output: null, savings: null } }
        ]);
    });
});

describe('the period before', () => {
    test('is a change in whole percent, and none without a number to hold it against', () => {
        expect(changeOf(125, 100)).toBe(25);
        expect(changeOf(50, 100)).toBe(-50);
        expect(changeOf(5, 0)).toBeNull();
        expect(changeOf(5, null)).toBeNull();
        expect(changeOf(null, 5)).toBeNull();
    });
});

/* The page formats in the region of the machine, so these pin the rules and not one region's commas. */
describe('the formatters', () => {
    test('an amount under a cent keeps enough decimals to not read as zero', () => {
        const dollars = moneyFormat('USD', null);
        expect(dollars(142.181)).toMatch(/142[.,]18$/);
        expect(dollars(0)).toMatch(/0[.,]00$/);
        expect(dollars(0.0004)).toMatch(/0[.,]0004$/);
    });

    test('euros are the dollar amount at the rate the summary carries', () => {
        const money = moneyFormat('EUR', { currency: 'EUR', rate: 0.5, date: '2026-09-10', fetchedAt: 0 });
        expect(money(10)).toMatch(/^€\s?5[.,]00$|5[.,]00\s?€$/);
    });

    test('without a rate it stays in dollars rather than mislabeling one', () => {
        const money = moneyFormat('EUR', null);
        expect(money(10)).toMatch(/10[.,]00/);
        expect(money(10)).not.toContain('€');
    });

    test('an axis steps in the currency on screen, with decimals only where a step needs them', () => {
        const euros = metricFormat('cost', 'EUR', { currency: 'EUR', rate: 0.5, date: '2026-09-10', fetchedAt: 0 });
        expect(100 * euros.scale).toBe(50);
        expect(euros.tick(50, 50)).toMatch(/^€\s?50$|^50\s?€$/);
        expect(euros.tick(0.5, 0.5)).toMatch(/0[.,]50/);
    });
});

describe('a path over the menu of a project', () => {
    test('folds the home folder of any platform and leaves the rest', () => {
        expect(homePath('/Users/sam/Projects/repo')).toBe('~/Projects/repo');
        expect(homePath('/home/sam')).toBe('~');
        expect(homePath('C:\\Users\\sam\\repo')).toBe('~\\repo');
        expect(homePath('/Users')).toBe('/Users');
        expect(homePath('/work/repo')).toBe('/work/repo');
    });
});
