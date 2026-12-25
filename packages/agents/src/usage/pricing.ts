import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { UsagePriceBasis, UsagePricing, UsageTotals } from '@adecore/agent-contracts';
import { isNotFound } from '@adecore/utils/errors';
import { writeAtomic } from '@adecore/utils/fs';
import { errorText } from '../error-text.ts';
import bundled from './prices-snapshot.json' with { type: 'json' };
import { asObject } from './record.ts';

export const LITELLM_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

/* A table a day old still prices everything anyone ran today, and nobody has to be online for it. */
const TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

/* What Anthropic charges over the base input rate when the table itself says nothing. */
const CACHE_READ_SHARE = 0.1;
const CACHE_WRITE_SHARE = 1.25;
const CACHE_WRITE_1H_SHARE = 2;

export interface TokenRates {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cacheWrite1h: number;
}

/* The rates of a whole request once its prompt holds more than `above` tokens. */
export interface LongContextRates extends TokenRates {
    above: number;
}

export interface ModelPrice extends TokenRates {
    /* Highest threshold first. */
    longContext?: LongContextRates[];
    tiers?: Partial<Record<string, ModelPrice>>;
}

type PriceTable = Map<string, ModelPrice>;

export interface PriceLookup {
    price: ModelPrice | null;
    basis: UsagePriceBasis;
    /* The key the price was found under, when that is not the model's own name. */
    pricedAs: string | null;
}

/* A bare family name prices nothing: `opus` and `sonnet` are several models with several prices. */
const AMBIGUOUS = new Set(['opus', 'sonnet', 'haiku', 'fable', 'gpt', 'codex', 'synthetic', '<synthetic>']);

const PROVIDERS = new Set(['anthropic', 'openai']);
const MODES = new Set(['chat', 'responses']);

interface LiteLlmEntry {
    [key: string]: unknown;
    input_cost_per_token?: unknown;
    output_cost_per_token?: unknown;
    cache_read_input_token_cost?: unknown;
    cache_creation_input_token_cost?: unknown;
    litellm_provider?: unknown;
    mode?: unknown;
    provider_specific_entry?: unknown;
}

function rate(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

const LONG_CONTEXT_KEY = /^input_cost_per_token_above_(\d+)k_tokens$/;

/* The long context rates of one service tier, named by the suffix its fields carry. A rate the table leaves out stays at `base`. */
function longContextOf(entry: LiteLlmEntry, suffix: string, base: TokenRates, multiplier: number): LongContextRates[] {
    const found: LongContextRates[] = [];

    for (const key of Object.keys(entry)) {
        const thousands = LONG_CONTEXT_KEY.exec(key)?.[1];

        if (thousands === undefined) {
            continue;
        }

        const read = (field: string): number | null => {
            const named = `${field}_above_${thousands}k_tokens`;
            const own = rate(entry[`${named}${suffix}`]);

            if (own !== null) {
                return own;
            }

            const standard = rate(entry[named]);

            return standard === null ? null : standard * multiplier;
        };

        const input = read('input_cost_per_token') ?? base.input;

        found.push({
            above: Number(thousands) * 1000,
            input,
            output: read('output_cost_per_token') ?? base.output,
            cacheRead: read('cache_read_input_token_cost') ?? base.cacheRead,
            cacheWrite: read('cache_creation_input_token_cost') ?? base.cacheWrite,
            cacheWrite1h: input * CACHE_WRITE_1H_SHARE
        });
    }

    return found.sort((a, b) => b.above - a.above);
}

function withLongContext(rates: TokenRates, longContext: LongContextRates[]): ModelPrice {
    return longContext.length === 0 ? rates : { ...rates, longContext };
}

function scaled(rates: TokenRates, multiplier: number): TokenRates {
    return {
        input: rates.input * multiplier,
        output: rates.output * multiplier,
        cacheRead: rates.cacheRead * multiplier,
        cacheWrite: rates.cacheWrite * multiplier,
        cacheWrite1h: rates.cacheWrite1h * multiplier
    };
}

/* Fast mode of Claude is one factor over every rate, the long context ones included. */
function fastPrice(entry: LiteLlmEntry, price: ModelPrice): ModelPrice | null {
    const multiplier = rate(asObject(entry.provider_specific_entry)?.fast);

    if (multiplier === null) {
        return null;
    }

    const longContext = (price.longContext ?? []).map((long) => ({ ...scaled(long, multiplier), above: long.above }));

    return withLongContext(scaled(price, multiplier), longContext);
}

/*
 * The LiteLLM table as the host needs it: the Anthropic and OpenAI chat and responses models, keyed
 * by the lowercase name and by the bare name behind a provider prefix. A model priced on one side
 * only is dropped, because half a price reads as a cheap model rather than an unknown one.
 */
export function parsePriceTable(document: unknown): PriceTable {
    const table: PriceTable = new Map();

    if (typeof document !== 'object' || document === null) {
        return table;
    }

    for (const [name, value] of Object.entries(document as Record<string, LiteLlmEntry>)) {
        if (typeof value !== 'object' || value === null) {
            continue;
        }

        if (typeof value.litellm_provider !== 'string' || !PROVIDERS.has(value.litellm_provider)) {
            continue;
        }

        if (typeof value.mode !== 'string' || !MODES.has(value.mode)) {
            continue;
        }

        const input = rate(value.input_cost_per_token);
        const output = rate(value.output_cost_per_token);

        if (input === null || output === null) {
            continue;
        }

        const base: TokenRates = {
            input,
            output,
            cacheRead: rate(value.cache_read_input_token_cost) ?? input * CACHE_READ_SHARE,
            cacheWrite: rate(value.cache_creation_input_token_cost) ?? input * CACHE_WRITE_SHARE,
            cacheWrite1h: input * CACHE_WRITE_1H_SHARE
        };

        const price = withLongContext(base, longContextOf(value, '', base, 1));
        const tiers: Partial<Record<string, ModelPrice>> = {};

        for (const [tier, multiplier] of [
            ['priority', 2],
            ['flex', 0.5],
            ['ultrafast', 6]
        ] as const) {
            const rates: TokenRates = {
                input: rate(value[`input_cost_per_token_${tier}`]) ?? input * multiplier,
                output: rate(value[`output_cost_per_token_${tier}`]) ?? output * multiplier,
                cacheRead: rate(value[`cache_read_input_token_cost_${tier}`]) ?? price.cacheRead * multiplier,
                cacheWrite: rate(value[`cache_creation_input_token_cost_${tier}`]) ?? price.cacheWrite * multiplier,
                cacheWrite1h: price.cacheWrite1h * multiplier
            };

            tiers[tier] = withLongContext(rates, longContextOf(value, `_${tier}`, rates, multiplier));
        }

        if (value.litellm_provider === 'openai') {
            price.tiers = tiers;
        } else {
            const fast = fastPrice(value, price);

            if (fast !== null) {
                price.tiers = { fast };
            }
        }

        const key = name.trim().toLowerCase();
        table.set(key, price);
        const bare = key.slice(key.lastIndexOf('/') + 1);

        if (bare !== key && !table.has(bare)) {
            table.set(bare, price);
        }
    }

    return table;
}

/* `claude-opus-4-5-20251101` is the same model as `claude-opus-4-5`, dated. */
function withoutDate(key: string): string | null {
    const match = /^(.*)-\d{6,8}$/.exec(key);

    return match === null ? null : match[1]!;
}

// The internal review alias has no published price; expose ccusage's dated estimate as a family match.
// https://github.com/ccusage/ccusage/blob/main/rust/adapters/codex/src/codex-auto-review-fallbacks.json
const REVIEW_MODELS = [
    ['2026-07-30', 'gpt-5.6-luna'],
    ['2026-03-05', 'gpt-5.4'],
    ['2026-02-05', 'gpt-5.3-codex'],
    ['2025-12-11', 'gpt-5.2-codex'],
    ['2025-11-13', 'gpt-5.1-codex'],
    ['2025-09-15', 'gpt-5-codex'],
    ['2025-08-07', 'gpt-5']
] as const;

export function lookupPrice(table: PriceTable, model: string, serviceTier?: string, timestampMs?: number): PriceLookup {
    const found = lookupBasePrice(table, model, timestampMs);
    const tiers = found.price?.tiers;
    // Codex calls its priority tier `fast`, where Claude has a Fast mode with a rate of its own.
    const tier = serviceTier === 'fast' && tiers?.fast === undefined ? 'priority' : serviceTier;

    return { ...found, price: (tier === undefined ? undefined : tiers?.[tier]) ?? found.price };
}

function lookupBasePrice(table: PriceTable, model: string, timestampMs?: number): PriceLookup {
    const key = model.trim().toLowerCase().split('[')[0]!;
    const bare = key.slice(key.lastIndexOf('/') + 1);

    if (bare === '' || AMBIGUOUS.has(bare)) {
        return { price: null, basis: 'unknown', pricedAs: null };
    }

    const exact = table.get(key) ?? table.get(bare);

    if (exact !== undefined) {
        return { price: exact, basis: 'exact', pricedAs: null };
    }

    if (bare === 'codex-auto-review' && timestampMs !== undefined && Number.isFinite(timestampMs)) {
        const date = new Date(timestampMs).toISOString().slice(0, 10);
        const fallback = REVIEW_MODELS.find(([released]) => date >= released)?.[1] ?? 'gpt-5';
        const found = lookupBasePrice(table, fallback);

        return { price: found.price, basis: found.price === null ? 'unknown' : 'family', pricedAs: found.price === null ? null : fallback };
    }

    const dated = withoutDate(bare);
    const undated = dated === null ? undefined : table.get(dated);

    if (undated !== undefined && dated !== null) {
        return { price: undated, basis: 'exact', pricedAs: dated };
    }

    for (let family = dated ?? bare; family.includes('-');) {
        family = family.slice(0, family.lastIndexOf('-'));
        const found = AMBIGUOUS.has(family) ? undefined : table.get(family);

        if (found !== undefined) {
            return { price: found, basis: 'family', pricedAs: family };
        }
    }

    return { price: null, basis: 'unknown', pricedAs: null };
}

/*
 * The threshold goes by the prompt of one request, so a record that sums several calls keeps the
 * base rates: how its prompt tokens were spread over them is unknown.
 */
function ratesFor(totals: UsageTotals, price: ModelPrice): TokenRates {
    if (totals.calls > 1) {
        return price;
    }

    const prompt = totals.input + totals.cacheRead + totals.cacheWrite;

    return price.longContext?.find((long) => prompt > long.above) ?? price;
}

/* Reasoning tokens are a part of the output and are never charged a second time. */
export function costOf(totals: UsageTotals, price: ModelPrice): number {
    const rates = ratesFor(totals, price);

    return (
        totals.input * rates.input +
        totals.cacheRead * rates.cacheRead +
        Math.max(0, totals.cacheWrite - totals.cacheWrite1h) * rates.cacheWrite +
        totals.cacheWrite1h * rates.cacheWrite1h +
        totals.output * rates.output
    );
}

/* What reading from the cache saved against sending the same tokens again. The premium a write
   costs is not taken off: it was paid for the turn that wrote, not for the ones that read. */
export function cacheSavingsOf(totals: UsageTotals, price: ModelPrice): number {
    const rates = ratesFor(totals, price);

    return totals.cacheRead * (rates.input - rates.cacheRead);
}

interface Snapshot {
    fetchedAt: number;
    document: unknown;
}

/*
 * One price table for the whole host. It starts on the snapshot that ships with the app, so the
 * first page ever opened already carries prices, then reads the newer copy on disk, then asks
 * LiteLLM once a day. Every step is optional: with the fetch off and nothing on disk the bundled
 * table is what prices everything.
 */
export class PriceBook {
    private readonly home: string;
    private readonly allowFetch: boolean;
    private table: PriceTable;
    private source: UsagePricing['source'] = 'snapshot';
    private fetchedAt: number | null = null;
    private stored: Promise<void> | null = null;
    private inFlight: Promise<boolean> | null = null;

    constructor(home: string, allowFetch = true) {
        this.home = home;
        this.allowFetch = allowFetch;
        this.table = parsePriceTable(bundled);
    }

    get pricing(): UsagePricing {
        return { source: this.table.size === 0 ? 'none' : this.source, fetchedAt: this.fetchedAt, models: this.table.size };
    }

    look(model: string, serviceTier?: string, timestampMs?: number): PriceLookup {
        return lookupPrice(this.table, model, serviceTier, timestampMs);
    }

    /* Reads the table an earlier run stored, once; asking LiteLLM is left to `ensure`. */
    load(): Promise<void> {
        this.stored ??= this.readStored();

        return this.stored;
    }

    /* Refreshes at most one table at a time, a second caller waiting for the first one's answer; true when a newer table came in. */
    ensure(): Promise<boolean> {
        this.inFlight ??= this.load()
            .then(() => this.fetchFresh())
            .finally(() => {
                this.inFlight = null;
            });

        return this.inFlight;
    }

    private get file(): string {
        return join(this.home, 'usage', 'prices.json');
    }

    private async readStored(): Promise<void> {
        try {
            const snapshot = JSON.parse(await readFile(this.file, 'utf8')) as Snapshot;
            const table = parsePriceTable(snapshot?.document);

            if (table.size > 0 && typeof snapshot.fetchedAt === 'number') {
                this.table = table;
                this.source = 'litellm';
                this.fetchedAt = snapshot.fetchedAt;
            }
        } catch (e) {
            if (!isNotFound(e)) {
                console.warn('The stored price table would not read; using the bundled one:', errorText(e));
            }
        }
    }

    private async fetchFresh(): Promise<boolean> {
        if (!this.allowFetch || (this.fetchedAt !== null && Date.now() - this.fetchedAt < TTL_MS)) {
            return false;
        }

        let changed = false;

        try {
            const response = await fetch(LITELLM_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });

            if (!response.ok) {
                throw new Error(`LiteLLM answered ${response.status}`);
            }

            const document: unknown = await response.json();
            const table = parsePriceTable(document);

            if (table.size === 0) {
                throw new Error('The LiteLLM table held no model the host prices');
            }

            this.table = table;
            this.source = 'litellm';
            this.fetchedAt = Date.now();
            changed = true;
            await mkdir(join(this.home, 'usage'), { recursive: true, mode: 0o700 });
            await writeAtomic(this.file, JSON.stringify({ fetchedAt: this.fetchedAt, document } satisfies Snapshot));
        } catch (e) {
            // Whatever is loaded keeps pricing; a table that could not be refreshed is not a failure.
            console.warn('Could not refresh the price table:', errorText(e));
        }

        return changed;
    }
}
