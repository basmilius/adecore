import { describe, expect, test } from 'bun:test';
import bundled from './prices-snapshot.json' with { type: 'json' };
import { cacheSavingsOf, costOf, lookupPrice, parsePriceTable } from './pricing.ts';

function entry(input: number, output: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        litellm_provider: 'anthropic',
        mode: 'chat',
        input_cost_per_token: input,
        output_cost_per_token: output,
        ...extra
    };
}

const table = parsePriceTable({
    'claude-opus-4-5': entry(0.000005, 0.000025, { cache_read_input_token_cost: 0.0000005, cache_creation_input_token_cost: 0.00000625 }),
    'anthropic/claude-fable-5-1': entry(0.000003, 0.000015),
    'gpt-5.6': { ...entry(0.000001, 0.000008), litellm_provider: 'openai', mode: 'responses' },
    'half-priced': { litellm_provider: 'openai', mode: 'chat', input_cost_per_token: 0.000001 },
    'gemini-3-pro': { ...entry(0.000002, 0.000009), litellm_provider: 'vertex_ai' },
    'claude-opus-4-5-batches': entry(0.0000025, 0.0000125)
});

describe('the price table', () => {
    test('keeps the models the readers can meet and drops the rest', () => {
        expect(table.has('claude-opus-4-5')).toBe(true);
        expect(table.has('gpt-5.6')).toBe(true);
        expect(table.has('half-priced')).toBe(false);
        expect(table.has('gemini-3-pro')).toBe(false);
    });

    test('a name behind a provider prefix is reachable under its bare name too', () => {
        expect(table.get('claude-fable-5-1')).toEqual(table.get('anthropic/claude-fable-5-1')!);
    });

    test('fills in the cache rates the table leaves out', () => {
        const price = table.get('claude-fable-5-1')!;
        expect(price.cacheRead).toBeCloseTo(0.0000003, 12);
        expect(price.cacheWrite).toBeCloseTo(0.00000375, 12);
        expect(price.cacheWrite1h).toBeCloseTo(0.000006, 12);
    });
});

describe('looking a model up', () => {
    test('takes an exact name, then the same name without its date', () => {
        expect(lookupPrice(table, 'claude-opus-4-5')).toMatchObject({ basis: 'exact', pricedAs: null });
        expect(lookupPrice(table, 'claude-opus-4-5-20251101')).toMatchObject({ basis: 'exact', pricedAs: 'claude-opus-4-5' });
    });

    test('falls back to the longest family the table knows', () => {
        const found = lookupPrice(table, 'gpt-5.6-sol-preview');
        expect(found.basis).toBe('family');
        expect(found.pricedAs).toBe('gpt-5.6');
        expect(found.price).toEqual(table.get('gpt-5.6')!);
    });

    test('leaves a name nobody prices and a bare family name unpriced', () => {
        expect(lookupPrice(table, 'some-model-nobody-sells')).toMatchObject({ price: null, basis: 'unknown' });
        expect(lookupPrice(table, 'opus')).toMatchObject({ price: null, basis: 'unknown' });
        expect(lookupPrice(table, '')).toMatchObject({ price: null, basis: 'unknown' });
    });

    test('ignores a context window suffix', () => {
        expect(lookupPrice(table, 'claude-opus-4-5[1m]')).toMatchObject({ basis: 'exact', pricedAs: null });
    });
});

describe('what a call costs', () => {
    const price = table.get('claude-opus-4-5')!;
    const totals = { calls: 1, input: 1_000, cacheRead: 10_000, cacheWrite: 2_000, cacheWrite1h: 500, output: 400, reasoning: 100 };

    test('charges the one hour cache writes at their own rate and reasoning at none', () => {
        const expected = 1_000 * 0.000005 + 10_000 * 0.0000005 + 1_500 * 0.00000625 + 500 * 0.00001 + 400 * 0.000025;
        expect(costOf(totals, price)).toBeCloseTo(expected, 10);
        expect(costOf({ ...totals, reasoning: 0 }, price)).toBeCloseTo(expected, 10);
    });

    test('counts the saving of a cache read against sending the tokens again', () => {
        expect(cacheSavingsOf(totals, price)).toBeCloseTo(10_000 * (0.000005 - 0.0000005), 10);
    });
});

describe('a prompt above a long context threshold', () => {
    const long = parsePriceTable({
        'gpt-long': {
            ...entry(0.000002, 0.00001, {
                cache_read_input_token_cost: 0.0000001,
                cache_creation_input_token_cost: 0.0000025,
                input_cost_per_token_above_272k_tokens: 0.000004,
                output_cost_per_token_above_272k_tokens: 0.000015,
                cache_read_input_token_cost_above_272k_tokens: 0.0000002,
                cache_creation_input_token_cost_above_272k_tokens: 0.000005,
                input_cost_per_token_above_272k_tokens_priority: 0.000008
            }),
            litellm_provider: 'openai'
        }
    });
    const totals = { calls: 1, input: 20_000, cacheRead: 250_000, cacheWrite: 10_000, cacheWrite1h: 0, output: 1_000, reasoning: 0 };

    test('charges the whole request at the higher rates, counting what the cache holds as prompt', () => {
        const price = lookupPrice(long, 'gpt-long').price!;
        expect(costOf(totals, price)).toBeCloseTo(20_000 * 0.000004 + 250_000 * 0.0000002 + 10_000 * 0.000005 + 1_000 * 0.000015, 10);
        expect(cacheSavingsOf(totals, price)).toBeCloseTo(250_000 * (0.000004 - 0.0000002), 10);
    });

    test('keeps the base rates up to the threshold', () => {
        const price = lookupPrice(long, 'gpt-long').price!;
        const atThreshold = { ...totals, input: 12_000 };
        expect(costOf(atThreshold, price)).toBeCloseTo(12_000 * 0.000002 + 250_000 * 0.0000001 + 10_000 * 0.0000025 + 1_000 * 0.00001, 10);
    });

    test('keeps the base rates for a record that sums several calls', () => {
        const price = lookupPrice(long, 'gpt-long').price!;
        expect(costOf({ ...totals, calls: 3 }, price)).toBeCloseTo(20_000 * 0.000002 + 250_000 * 0.0000001 + 10_000 * 0.0000025 + 1_000 * 0.00001, 10);
    });

    test('has a long context rate per service tier', () => {
        const price = lookupPrice(long, 'gpt-long', 'fast').price!;
        expect(costOf(totals, price)).toBeCloseTo(20_000 * 0.000008 + 250_000 * 0.0000004 + 10_000 * 0.00001 + 1_000 * 0.00003, 10);
    });
});

describe('Claude fast mode', () => {
    const fast = parsePriceTable({ 'claude-opus-5-5': entry(0.000004, 0.00002, { provider_specific_entry: { us: 1.1, fast: 2 } }) });
    const totals = { calls: 1, input: 1_000, cacheRead: 10_000, cacheWrite: 2_000, cacheWrite1h: 500, output: 400, reasoning: 0 };

    test('multiplies every rate by what the table says', () => {
        const standard = costOf(totals, lookupPrice(fast, 'claude-opus-5-5').price!);
        expect(costOf(totals, lookupPrice(fast, 'claude-opus-5-5', 'fast').price!)).toBeCloseTo(standard * 2, 10);
    });
});

describe('the bundled table', () => {
    const shipped = parsePriceTable(bundled);
    const totals = { calls: 1, input: 300_000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output: 0, reasoning: 0 };

    test('prices long context and fast mode without a fetch', () => {
        const sol = lookupPrice(shipped, 'gpt-6.1-sol').price!;
        expect(costOf(totals, sol)).toBeGreaterThan(totals.input * sol.input);
        const opus = lookupPrice(shipped, 'claude-opus-5-5');
        expect(lookupPrice(shipped, 'claude-opus-5-5', 'fast').price!.input).toBe(opus.price!.input * 2);
    });
});
