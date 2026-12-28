import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { askedKey, previousPayload, reloadUsagePreferences, summaryPayload, USAGE_PREFERENCES_KEY, useUsageStore } from './usage';

type Summary = Parameters<ReturnType<typeof useUsageStore.getState>['receive']>[2];
type Limits = Parameters<ReturnType<typeof useUsageStore.getState>['setLimits']>[1];

describe('what a newer host reads', () => {
    test('leaves out a row of a provider this version has no name for, and keeps the rest', () => {
        const bucket = (provider: string) => ({ slot: 'day', provider, model: 'model', totals: {}, costUsd: 1, cacheSavingsUsd: 0, sessions: 1 });
        const window = (kind: string) => ({ kind, plan: null, windows: [], unavailable: null });

        try {
            useUsageStore.getState().receive('scope', 'asked', {
                rate: null,
                buckets: [bucket('claude'), bucket('future-cli')],
                models: [],
                projects: [{ folder: '/work', models: [bucket('future-cli'), bucket('codex')] }],
                providers: [{ provider: 'future-cli' }, { provider: 'claude' }],
                roots: []
            } as unknown as Summary);
            useUsageStore.getState().setLimits('scope', { providers: [window('future-cli'), window('codex')] } as unknown as Limits);

            const summary = useUsageStore.getState().byScope.scope?.summary;
            expect(summary?.buckets.map((row) => row.provider)).toEqual(['claude']);
            expect(summary?.projects[0]!.models!.map((row) => row.provider)).toEqual(['codex']);
            expect(summary?.providers!.map((row) => row.provider)).toEqual(['claude']);
            expect(useUsageStore.getState().byScope.scope?.limits?.providers.map((row) => row.kind)).toEqual(['codex']);
        } finally {
            useUsageStore.getState().forget('scope');
        }
    });
});

describe('the summary question', () => {
    test('a picked account is part of what was asked', () => {
        const now = new Date(2026, 8, 25, 12);
        expect(summaryPayload('7d', 'claude_work', now).accounts).toEqual(['claude_work']);
        expect(summaryPayload('7d', null, now).accounts).toBeUndefined();
        expect(askedKey(summaryPayload('7d', 'claude_work', now))).not.toBe(askedKey(summaryPayload('7d', null, now)));
    });

    test('the period before is as long and ends the day before this one, also over a change of the clock', () => {
        const now = new Date(2026, 9, 28, 12);
        expect(previousPayload(summaryPayload('7d', 'claude_work', now))).toMatchObject({ from: '2026-10-15', to: '2026-10-21', accounts: ['claude_work'] });
        expect(previousPayload(summaryPayload('today', null, now))).toBeNull();
    });
});

describe('the usage preferences', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    let stored: Map<string, string>;

    beforeEach(() => {
        stored = new Map();
        const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) };
        Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
    });

    afterEach(() => {
        useUsageStore.getState().forget('scope');

        if (previous) {
            Object.defineProperty(globalThis, 'localStorage', previous);
        } else {
            delete (globalThis as { localStorage?: unknown }).localStorage;
        }
    });

    test('follow what another window wrote', () => {
        stored.set(USAGE_PREFERENCES_KEY, JSON.stringify({ period: '30d', metric: 'tokens', currency: 'EUR' }));
        reloadUsagePreferences();
        expect(useUsageStore.getState()).toMatchObject({ period: '30d', metric: 'tokens', currency: 'EUR' });
        stored.set(USAGE_PREFERENCES_KEY, JSON.stringify({ period: 'forever' }));
        reloadUsagePreferences();
        expect(useUsageStore.getState()).toMatchObject({ period: '7d', metric: 'cost', currency: 'USD' });
    });

    test('keep the last exchange rate a summary brought, for a window that has not asked for one yet', () => {
        const rate = { currency: 'EUR', rate: 0.92, date: '2026-11-03', fetchedAt: 1 };
        useUsageStore.getState().receive('scope', 'asked', { rate, buckets: [], models: [], projects: [], roots: [] } as unknown as Summary);
        useUsageStore.setState({ rate: null });
        reloadUsagePreferences();
        expect(useUsageStore.getState().rate).toEqual(rate);

        stored.set(USAGE_PREFERENCES_KEY, JSON.stringify({ rate: { currency: 'EUR' } }));
        reloadUsagePreferences();
        expect(useUsageStore.getState().rate).toBeNull();
    });
});
