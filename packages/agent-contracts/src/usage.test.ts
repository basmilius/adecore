import { describe, expect, test } from 'bun:test';
import { readTolerant } from './tolerance.ts';
import { EMPTY_TOTALS, evenPace, UsageSummaryResultSchema, type UsageWindow } from './usage.ts';

describe('the even pace of a window', () => {
    const HOUR = 3_600_000;

    const window = (used: number, extra: Partial<UsageWindow> = {}): UsageWindow => ({
        id: 'session',
        kind: 'session',
        label: 'Session',
        used,
        resetsAt: 10 * HOUR,
        durationMs: 5 * HOUR,
        ...extra
    });

    test('stands where an evenly spent window would be by now, and says which side of it the usage is', () => {
        // Two of the five hours have run, so an even spread stands at 40%.
        expect(evenPace(window(0.6), 7 * HOUR)).toEqual({ percent: 40, standing: 'ahead' });
        expect(evenPace(window(0.2), 7 * HOUR)).toEqual({ percent: 40, standing: 'behind' });
        expect(evenPace(window(0.4), 7 * HOUR)).toEqual({ percent: 40, standing: 'even' });
    });

    test('stays inside the window before it starts and after it resets', () => {
        expect(evenPace(window(0), 4 * HOUR)?.percent).toBe(0);
        expect(evenPace(window(1), 11 * HOUR)?.percent).toBe(100);
    });

    test('is left out when the CLI named no reset or no length', () => {
        expect(evenPace(window(0.5, { resetsAt: null }), 7 * HOUR)).toBeNull();
        expect(evenPace(window(0.5, { durationMs: null }), 7 * HOUR)).toBeNull();
        expect(evenPace(window(0.5, { durationMs: 0 }), 7 * HOUR)).toBeNull();
    });
});

describe('a summary of a host from before the split per project, account and day', () => {
    const older = {
        from: '2026-09-10',
        to: '2026-09-10',
        resolution: 'day',
        timeZone: 'UTC',
        buckets: [],
        models: [{ provider: 'claude', model: 'opus', totals: EMPTY_TOTALS, costUsd: 1, priceBasis: 'exact', pricedAs: null }],
        projects: [{ folder: '/work', name: 'work', projectId: null, byProvider: { claude: { costUsd: 1, tokens: 1 } }, totals: EMPTY_TOTALS, costUsd: 1 }],
        sessions: 1,
        scan: { at: 0, files: 0, changedFiles: 0, durationMs: 0, running: false, failed: false },
        pricing: { source: 'none', fetchedAt: null, models: 0 },
        rate: null,
        roots: []
    };

    test('reads as it is, with nothing filled in for what it leaves out', () => {
        const summary = UsageSummaryResultSchema.parse(older);
        expect(summary).toEqual(older as typeof summary);
        expect(summary.projects[0]).not.toHaveProperty('sessions');
    });

    test('keeps a slot with a provider this version does not know', () => {
        const slots = [{ slot: '2026-09-10', sessionsByProvider: { claude: 1, newcomer: 2 }, projects: [] }];
        const read = readTolerant(UsageSummaryResultSchema, { ...older, slots });
        expect(read.success && read.data.slots?.[0]?.sessionsByProvider.claude).toBe(1);
    });
});
