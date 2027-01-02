import { describe, expect, test } from 'bun:test';
import { aggregate } from './aggregate.ts';
import { PriceBook } from './pricing.ts';
import { ProjectResolver } from './projects.ts';
import type { UsageRecord } from './record.ts';

/* No folder of these records exists on the machine that runs the tests. */
const stands = async (): Promise<boolean> => false;
const resolver = new ProjectResolver([], stands);

const prices = new PriceBook('/nowhere', false);

function record(patch: Partial<UsageRecord> & { at: string }): UsageRecord {
    return {
        provider: 'claude',
        timestampMs: Date.parse(patch.at),
        model: 'claude-opus-4-5',
        sessionId: 's-1',
        cwd: '/work/repo',
        totals: { calls: 1, input: 100, cacheRead: 1_000, cacheWrite: 50, cacheWrite1h: 0, output: 40, reasoning: 10 },
        dedupeKey: null,
        ...patch
    };
}

const week = { from: '2026-09-04', to: '2026-09-10', resolution: 'day', timeZone: 'Europe/Amsterdam' } as const;

describe('the aggregation', () => {
    test('buckets in the days of the viewer, not in UTC', async () => {
        const records = [record({ at: '2026-09-10T22:30:00.000Z' }), record({ at: '2026-09-09T22:30:00.000Z' })];
        const { buckets } = await aggregate(records, week, prices, resolver);
        expect(buckets.map((bucket) => [bucket.slot, bucket.totals.calls])).toEqual([['2026-09-10', 1]]);
        const utc = await aggregate(records, { ...week, timeZone: 'UTC' }, prices, resolver);

        expect(utc.buckets.map((bucket) => [bucket.slot, bucket.totals.calls])).toEqual([
            ['2026-09-09', 1],
            ['2026-09-10', 1]
        ]);
    });

    test('leaves out what falls outside the period', async () => {
        const records = [record({ at: '2026-09-10T09:00:00.000Z' }), record({ at: '2026-08-01T09:00:00.000Z' })];
        const { buckets, models } = await aggregate(records, week, prices, resolver);
        expect(buckets).toHaveLength(1);
        expect(models[0]!.totals.calls).toBe(1);
    });

    test('splits a slot per provider and per model and counts the sessions of each', async () => {
        const records = [
            record({ at: '2026-09-10T09:00:00.000Z' }),
            record({ at: '2026-09-10T10:00:00.000Z', sessionId: 's-2' }),
            record({ at: '2026-09-10T11:00:00.000Z', provider: 'codex', model: 'gpt-5.6', sessionId: 'c-1' })
        ];

        const { buckets, sessions } = await aggregate(records, week, prices, resolver);
        expect(buckets).toHaveLength(2);
        expect(buckets[0]!.sessions).toBe(2);
        expect(buckets[0]!.totals.calls).toBe(2);
        expect(sessions).toBe(3);
    });

    test('groups the hours of one day when that is what was asked', async () => {
        const today = { from: '2026-09-10', to: '2026-09-10', resolution: 'hour', timeZone: 'Europe/Amsterdam' } as const;
        const records = [record({ at: '2026-09-10T09:10:00.000Z' }), record({ at: '2026-09-10T09:50:00.000Z' }), record({ at: '2026-09-10T12:00:00.000Z' })];
        const { buckets } = await aggregate(records, today, prices, resolver);
        expect(buckets.map((bucket) => bucket.slot)).toEqual(['2026-09-10T11', '2026-09-10T14']);
        expect(buckets[0]!.totals.calls).toBe(2);
    });

    test('keeps the hours apart in a zone that is a quarter of an hour off', async () => {
        const today = { from: '2026-09-10', to: '2026-09-10', resolution: 'hour', timeZone: 'Asia/Kathmandu' } as const;
        const records = [record({ at: '2026-09-10T09:14:59.000Z' }), record({ at: '2026-09-10T09:15:00.000Z' }), record({ at: '2026-09-10T10:14:00.000Z' })];
        const { buckets } = await aggregate(records, today, prices, resolver);
        expect(buckets.map((bucket) => [bucket.slot, bucket.totals.calls])).toEqual([
            ['2026-09-10T14', 1],
            ['2026-09-10T15', 2]
        ]);
    });

    test('prices what it can and leaves the rest null with a basis that says why', async () => {
        const records = [record({ at: '2026-09-10T09:00:00.000Z' }), record({ at: '2026-09-10T09:00:00.000Z', model: 'model-nobody-sells' })];
        const { models, buckets } = await aggregate(records, week, prices, resolver);
        const unpriced = models.find((model) => model.model === 'model-nobody-sells')!;
        expect(unpriced.costUsd).toBeNull();
        expect(unpriced.priceBasis).toBe('unknown');
        // Unpriced sorts last, so the row with a number is on top.
        expect(models.at(-1)).toBe(unpriced);
        expect(buckets.find((bucket) => bucket.model === 'claude-opus-4-5')!.costUsd).toBeGreaterThan(0);
    });

    test('takes the cost a CLI reported over the price table, also for a model the table does not know', async () => {
        const records = [
            record({ at: '2026-09-10T09:00:00.000Z', provider: 'grok', model: 'grok-4.7-build-fast', costUsd: 0.25 }),
            record({ at: '2026-09-10T10:00:00.000Z', provider: 'grok', model: 'grok-4.7-build-fast', costUsd: 0.5 })
        ];

        const { models, buckets, projects } = await aggregate(records, week, prices, resolver);
        expect(models).toMatchObject([{ provider: 'grok', costUsd: 0.75, priceBasis: 'exact', pricedAs: null }]);
        expect(buckets[0]!.costUsd).toBe(0.75);
        expect(projects[0]!.byProvider.grok?.costUsd).toBe(0.75);
    });

    test('folds a directory onto the project it belongs to and keeps a share per provider', async () => {
        const known = [{ projectId: 'p1', name: 'Ruimte', folder: '/work/repo' }];

        const records = [
            record({ at: '2026-09-10T09:00:00.000Z' }),
            record({ at: '2026-09-10T09:00:00.000Z', provider: 'codex', model: 'gpt-5.6' }),
            record({ at: '2026-09-10T09:00:00.000Z', cwd: '/work/other' })
        ];

        const { projects } = await aggregate(records, week, prices, new ProjectResolver(known, stands));
        const mine = projects.find((project) => project.folder === '/work/repo')!;
        expect(mine.name).toBe('Ruimte');
        expect(mine.projectId).toBe('p1');
        expect(Object.keys(mine.byProvider).sort()).toEqual(['claude', 'codex']);
        expect(projects.find((project) => project.folder === '/work/other')!.projectId).toBeNull();
    });

    test('without a filter folds every account together, and with one splits buckets and models per account', async () => {
        const records = [
            record({ at: '2026-09-10T09:00:00.000Z' }),
            record({ at: '2026-09-10T09:00:00.000Z', account: 'claude_work' }),
            record({ at: '2026-09-10T09:00:00.000Z', account: 'claude_gone' })
        ];

        const folded = await aggregate(records, week, prices, resolver);
        expect(folded.buckets).toHaveLength(1);
        expect(folded.buckets[0]!.account).toBeUndefined();
        expect(folded.models).toHaveLength(1);

        const split = await aggregate(records, { ...week, accounts: ['claude', 'claude_work'] }, prices, resolver);

        expect(split.buckets.map((bucket) => [bucket.account, bucket.totals.calls])).toEqual([
            ['claude', 1],
            ['claude_work', 1]
        ]);
        expect(split.models.map((model) => model.account).sort()).toEqual(['claude', 'claude_work']);
        expect(split.projects[0]!.totals.calls).toBe(2);
        expect(split.sessions).toBe(1);
    });
});

describe('what the buckets cannot add up to', () => {
    const DAY_ONE = '2026-09-09T09:00:00.000Z';
    const DAY_TWO = '2026-09-10T09:00:00.000Z';

    test('counts a session that went on for two days once per model, project, provider and account', async () => {
        const records = [record({ at: DAY_ONE }), record({ at: DAY_TWO }), record({ at: DAY_TWO, sessionId: 's-2' })];
        const { buckets, models, projects, providers, sessions } = await aggregate(records, week, prices, resolver);
        expect(buckets.reduce((sum, bucket) => sum + bucket.sessions, 0)).toBe(3);
        expect(sessions).toBe(2);
        expect(models[0]!.sessions).toBe(2);
        expect(projects[0]).toMatchObject({ sessions: 2, byProvider: { claude: { sessions: 2 } }, models: [{ sessions: 2 }] });
        expect(providers).toMatchObject([{ provider: 'claude', sessions: 2, accounts: [{ account: 'claude', sessions: 2 }] }]);
    });

    test('counts a session that switched models for both, and once for its provider', async () => {
        const records = [record({ at: DAY_TWO }), record({ at: DAY_TWO, model: 'claude-sonnet-4-5' })];
        const { projects, providers, slots } = await aggregate(records, week, prices, resolver);
        expect(projects[0]!.models!.map((model) => model.sessions)).toEqual([1, 1]);
        expect(projects[0]!.byProvider.claude!.sessions).toBe(1);
        expect(providers[0]!.sessions).toBe(1);
        expect(slots[0]!.sessionsByProvider).toEqual({ claude: 1 });
    });

    test('keeps the sessions of two providers apart when they share an id', async () => {
        const records = [record({ at: DAY_TWO }), record({ at: DAY_TWO, provider: 'codex', model: 'gpt-5.6' })];
        const { projects, slots } = await aggregate(records, week, prices, resolver);
        expect(projects[0]!.sessions).toBe(2);
        expect(slots[0]!.sessionsByProvider).toEqual({ claude: 1, codex: 1 });
    });

    test('splits a project per provider and model into parts that add up to it', async () => {
        const records = [
            record({ at: DAY_ONE }),
            record({ at: DAY_TWO, model: 'claude-sonnet-4-5' }),
            record({ at: DAY_TWO, provider: 'codex', model: 'model-nobody-sells' })
        ];

        const [project] = (await aggregate(records, week, prices, resolver)).projects;
        expect(project!.models).toHaveLength(3);
        expect(project!.models!.reduce((sum, model) => sum + (model.costUsd ?? 0), 0)).toBeCloseTo(project!.costUsd);
        expect(project!.models!.reduce((sum, model) => sum + model.cacheSavingsUsd, 0)).toBeCloseTo(project!.cacheSavingsUsd!);
        expect(project!.models!.find((model) => model.model === 'model-nobody-sells')!.costUsd).toBeNull();
    });

    test('names the projects of every day', async () => {
        const records = [record({ at: DAY_ONE }), record({ at: DAY_TWO }), record({ at: DAY_TWO, cwd: '/work/other' })];
        const { slots, projects } = await aggregate(records, week, prices, resolver);

        expect(slots.map((slot) => [slot.slot, slot.projects.map((project) => project.folder)])).toEqual([
            ['2026-09-09', ['/work/repo']],
            ['2026-09-10', ['/work/repo', '/work/other']]
        ]);

        const own = slots.flatMap((slot) => slot.projects.filter((project) => project.folder === '/work/repo'));
        expect(own.reduce((sum, project) => sum + project.costUsd!, 0)).toBeCloseTo(projects.find((project) => project.folder === '/work/repo')!.costUsd);
        expect(own[0]).toMatchObject({ tokens: 1_190, output: 40, sessions: 1 });
    });

    test('splits a provider per account without a filter, and leaves the buckets folded', async () => {
        const records = [record({ at: DAY_TWO }), record({ at: DAY_TWO, account: 'claude_work', sessionId: 's-2' })];
        const { providers, buckets } = await aggregate(records, week, prices, resolver);
        expect(providers[0]!.accounts.map((account) => [account.account, account.sessions]).sort()).toEqual([
            ['claude', 1],
            ['claude_work', 1]
        ]);
        expect(buckets).toHaveLength(1);

        const filtered = await aggregate(records, { ...week, accounts: ['claude_work'] }, prices, resolver);
        expect(filtered.providers[0]!.accounts.map((account) => account.account)).toEqual(['claude_work']);
    });
});
