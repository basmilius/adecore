import { EMPTY_TOTALS, totalTokensOf } from '@adecore/agent-contracts';
import type {
    UsageBucket,
    UsageModel,
    UsagePriceBasis,
    UsageProject,
    UsageProvider,
    UsageResolution,
    UsageSummaryPayload,
    UsageTotals
} from '@adecore/agent-contracts';
import { cacheSavingsOf, costOf, type ModelPrice, type PriceBook, type PriceLookup } from './pricing.ts';
import { ProjectResolver, type KnownProject } from './projects.ts';
import type { UsageRecord } from './record.ts';

interface Aggregation {
    buckets: UsageBucket[];
    models: UsageModel[];
    projects: UsageProject[];
    sessions: number;
}

/*
 * The calendar day a moment falls in, as the viewer's clock reads it. The host may stand in
 * another zone than the person looking, so the zone travels with the request and every boundary
 * here is local wall clock, never UTC.
 */
function slotFormatter(timeZone: string, resolution: UsageResolution): Intl.DateTimeFormat {
    const options: Intl.DateTimeFormatOptions =
        resolution === 'hour'
            ? { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }
            : { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' };

    try {
        return new Intl.DateTimeFormat('en-CA', options);
    } catch {
        // A zone this machine does not know degrades to UTC rather than failing the whole request.
        return new Intl.DateTimeFormat('en-CA', { ...options, timeZone: 'UTC' });
    }
}

/* `2026-09-10` for a day, `2026-09-10T14` for an hour: the day is always the first ten characters. */
function slotOf(format: Intl.DateTimeFormat, timestampMs: number, resolution: UsageResolution): string {
    const parts = format.formatToParts(new Date(timestampMs));

    const at = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? '';

    const day = `${at('year')}-${at('month')}-${at('day')}`;

    return resolution === 'hour' ? `${day}T${at('hour')}` : day;
}

function emptyTotals(): UsageTotals {
    return { ...EMPTY_TOTALS };
}

/* Adds to a sum of this module's own; `addTotals` makes a new one for every record. */
function addInto(sum: UsageTotals, totals: UsageTotals): void {
    sum.calls += totals.calls;
    sum.input += totals.input;
    sum.cacheRead += totals.cacheRead;
    sum.cacheWrite += totals.cacheWrite;
    sum.cacheWrite1h += totals.cacheWrite1h;
    sum.output += totals.output;
    sum.reasoning += totals.reasoning;
}

const QUARTER_MS = 15 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/* A day or an hour of the chart, with its buckets by provider, model and account. */
interface Slot {
    name: string;
    buckets: Map<string, BucketAccumulator>;
}

/*
 * The slot of a moment, null outside the period. The formatter costs more than all the sums of a
 * record together, so it is asked once per quarter of an hour, which no zone in use splits.
 */
function slotReader({ timeZone, resolution, from, to }: UsageSummaryPayload): (timestampMs: number) => Slot | null {
    const format = slotFormatter(timeZone, resolution);
    const quarters = new Map<number, Slot | null>();
    const slots = new Map<string, Slot>();

    return (timestampMs) => {
        const quarter = Math.floor(timestampMs / QUARTER_MS);
        let slot = quarters.get(quarter);

        if (slot === undefined) {
            const name = slotOf(format, timestampMs, resolution);
            const day = name.slice(0, 10);

            if (day < from || day > to) {
                slot = null;
            } else {
                slot = slots.get(name) ?? { name, buckets: new Map() };
                slots.set(name, slot);
            }

            quarters.set(quarter, slot);
        }

        return slot;
    };
}

/* A price holds for a model and tier on one day, since the review alias goes by the date. */
function priceReader(prices: PriceBook): (record: UsageRecord) => PriceLookup {
    const days = new Map<number, Map<string, PriceLookup>>();

    return ({ model, serviceTier, timestampMs }) => {
        const day = Math.floor(timestampMs / DAY_MS);
        let known = days.get(day);

        if (known === undefined) {
            known = new Map();
            days.set(day, known);
        }

        const key = serviceTier === undefined ? model : `${model}\0${serviceTier}`;
        let lookup = known.get(key);

        if (lookup === undefined) {
            lookup = prices.look(model, serviceTier, timestampMs);
            known.set(key, lookup);
        }

        return lookup;
    };
}

interface BucketAccumulator {
    slot: string;
    provider: UsageProvider;
    model: string;
    account: string | null;
    totals: UsageTotals;
    costUsd: number;
    priced: boolean;
    cacheSavingsUsd: number;
    sessions: Set<string>;
}

interface ProjectAccumulator {
    folder: string;
    name: string;
    projectId: string | null;
    byProvider: Map<UsageProvider, { costUsd: number; tokens: number }>;
    totals: UsageTotals;
    costUsd: number;
}

interface ModelRow {
    provider: UsageProvider;
    model: string;
    account: string | null;
    totals: UsageTotals;
    costUsd: number;
    priced: boolean;
    /* The basis of the first record of a model prices the whole row: a model has one price. */
    basis: UsagePriceBasis;
    pricedAs: string | null;
}

function foldBucket(
    buckets: BucketAccumulator[],
    slot: Slot,
    key: string,
    record: UsageRecord,
    account: string | null,
    price: ModelPrice | null,
    cost: number
): void {
    let bucket = slot.buckets.get(key);

    if (bucket === undefined) {
        bucket = {
            slot: slot.name,
            provider: record.provider,
            model: record.model,
            account,
            totals: emptyTotals(),
            costUsd: 0,
            priced: false,
            cacheSavingsUsd: 0,
            sessions: new Set()
        };

        slot.buckets.set(key, bucket);
        buckets.push(bucket);
    }

    addInto(bucket.totals, record.totals);
    bucket.costUsd += cost;
    bucket.priced ||= price !== null || record.costUsd !== undefined;
    bucket.cacheSavingsUsd += price === null ? 0 : cacheSavingsOf(record.totals, price);

    if (record.sessionId !== '') {
        bucket.sessions.add(record.sessionId);
    }
}

function foldModel(models: Map<string, ModelRow>, key: string, record: UsageRecord, account: string | null, lookup: PriceLookup, cost: number): void {
    let model = models.get(key);

    if (model === undefined) {
        model = {
            provider: record.provider,
            model: record.model,
            account,
            totals: emptyTotals(),
            costUsd: 0,
            priced: false,
            // A cost the CLI reported is the bill itself, not a price looked up for the model.
            basis: record.costUsd === undefined ? lookup.basis : 'exact',
            pricedAs: record.costUsd === undefined ? lookup.pricedAs : null
        };

        models.set(key, model);
    }

    addInto(model.totals, record.totals);
    model.costUsd += cost;
    model.priced ||= lookup.price !== null || record.costUsd !== undefined;
}

function foldProject(project: ProjectAccumulator, record: UsageRecord, cost: number): void {
    addInto(project.totals, record.totals);
    project.costUsd += cost;
    const share = project.byProvider.get(record.provider) ?? { costUsd: 0, tokens: 0 };
    share.costUsd += cost;
    share.tokens += totalTokensOf(record.totals);
    project.byProvider.set(record.provider, share);
}

/* The account a record was made under, the default one under its CLI's kind. */
export function accountOfRecord(record: UsageRecord): string {
    return record.account ?? record.provider;
}

/*
 * Every record of the period folded three ways at once: per slot for the chart, per model for the
 * breakdown and its price basis, and per folder for the projects. The three cannot be derived from
 * one another without a bucket per slot times model times project, which is a table nobody reads.
 */
export async function aggregate(
    records: readonly UsageRecord[],
    payload: UsageSummaryPayload,
    prices: PriceBook,
    known: readonly KnownProject[]
): Promise<Aggregation> {
    const slotAt = slotReader(payload);
    const priceOf = priceReader(prices);
    const buckets: BucketAccumulator[] = [];
    const models = new Map<string, ModelRow>();
    const projects = new Map<string, ProjectAccumulator>();
    const sessions = new Set<string>();
    const resolver = new ProjectResolver(known);
    // The records name the same handful of directories tens of thousands of times, and resolving one reads the disk.
    const folders = new Map<string, string>();
    // A filter splits buckets and models per account; without one they fold the way they did before accounts.
    const only = payload.accounts === undefined ? null : new Set(payload.accounts);

    for (const record of records) {
        const account = only === null ? null : accountOfRecord(record);

        if (only !== null && !only.has(account!)) {
            continue;
        }

        const slot = slotAt(record.timestampMs);

        if (slot === null) {
            continue;
        }

        const lookup = priceOf(record);
        const cost = record.costUsd ?? (lookup.price === null ? 0 : costOf(record.totals, lookup.price));
        const key = `${record.provider}\0${record.model}\0${account ?? ''}`;
        foldBucket(buckets, slot, key, record, account, lookup.price, cost);
        foldModel(models, key, record, account, lookup, cost);

        if (record.sessionId !== '') {
            sessions.add(`${record.provider}\0${record.sessionId}`);
        }

        let folder = folders.get(record.cwd);

        if (folder === undefined) {
            const resolved = await resolver.resolve(record.cwd);
            folder = resolved.folder;
            folders.set(record.cwd, folder);

            if (!projects.has(folder)) {
                projects.set(folder, { folder, name: resolved.name, projectId: resolved.projectId, byProvider: new Map(), totals: emptyTotals(), costUsd: 0 });
            }
        }

        foldProject(projects.get(folder)!, record, cost);
    }

    return {
        buckets: buckets
            .map((bucket) => ({
                slot: bucket.slot,
                provider: bucket.provider,
                model: bucket.model,
                ...(bucket.account === null ? {} : { account: bucket.account }),
                totals: bucket.totals,
                costUsd: bucket.priced ? bucket.costUsd : null,
                cacheSavingsUsd: bucket.cacheSavingsUsd,
                sessions: bucket.sessions.size
            }))
            .sort(
                (a, b) =>
                    a.slot.localeCompare(b.slot) ||
                    a.provider.localeCompare(b.provider) ||
                    a.model.localeCompare(b.model) ||
                    (a.account ?? '').localeCompare(b.account ?? '')
            ),
        models: [...models.values()]
            .map((model) => ({
                provider: model.provider,
                model: model.model,
                ...(model.account === null ? {} : { account: model.account }),
                totals: model.totals,
                costUsd: model.priced ? model.costUsd : null,
                priceBasis: model.basis,
                pricedAs: model.pricedAs
            }))
            .sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1)),
        projects: [...projects.values()]
            .map((project) => ({
                folder: project.folder,
                name: project.name,
                projectId: project.projectId,
                byProvider: Object.fromEntries(project.byProvider),
                totals: project.totals,
                costUsd: project.costUsd
            }))
            .sort((a, b) => b.costUsd - a.costUsd),
        sessions: sessions.size
    };
}
