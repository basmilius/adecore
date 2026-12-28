import { EMPTY_TOTALS, totalTokensOf } from '@adecore/agent-contracts';
import type {
    UsageBucket,
    UsageModel,
    UsagePriceBasis,
    UsageProject,
    UsageProvider,
    UsageProviderTotals,
    UsageResolution,
    UsageSlot,
    UsageSummaryPayload,
    UsageTotals
} from '@adecore/agent-contracts';
import { cacheSavingsOf, costOf, type PriceBook, type PriceLookup } from './pricing.ts';
import type { ProjectResolver } from './projects.ts';
import { sessionKey, type UsageRecord } from './record.ts';

interface Aggregation {
    buckets: UsageBucket[];
    models: UsageModel[];
    projects: UsageProject[];
    providers: UsageProviderTotals[];
    slots: UsageSlot[];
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

export function emptyTotals(): UsageTotals {
    return { ...EMPTY_TOTALS };
}

/* Adds to a sum the caller made itself; `addTotals` makes a new one for every record. */
export function addInto(sum: UsageTotals, totals: UsageTotals): void {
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

/* A day or an hour of the chart, with its cells by directory and then by provider, model and account. */
interface Slot {
    name: string;
    cells: Map<string, Map<string, Cell>>;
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
                slot = slots.get(name) ?? { name, cells: new Map() };
                slots.set(name, slot);
            }

            quarters.set(quarter, slot);
        }

        return slot;
    };
}

/* A price holds for a model and tier on one day, since the review alias goes by the date. */
export function priceReader(prices: PriceBook): (record: UsageRecord) => PriceLookup {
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

/* What a group of records adds up to. The sessions are kept by key, since one that returns on another day or under another model counts once. */
interface Tally {
    totals: UsageTotals;
    costUsd: number;
    priced: boolean;
    cacheSavingsUsd: number;
    sessions: Set<string>;
}

interface ModelTally extends Tally {
    provider: UsageProvider;
    model: string;
}

/* The smallest group: what one model did under one account, in one directory and one slot. Every other group is a sum of these. */
interface Cell extends ModelTally {
    slot: string;
    cwd: string;
    account: string;
    /* The basis of the first record of a model prices the whole row: a model has one price. */
    basis: UsagePriceBasis;
    pricedAs: string | null;
}

interface ProjectTally extends Tally {
    folder: string;
    name: string;
    projectId: string | null;
    byProvider: Map<UsageProvider, Tally>;
    models: Map<string, ModelTally>;
}

interface SlotTally {
    slot: string;
    byProvider: Map<UsageProvider, Tally>;
    projects: Map<string, Tally>;
}

function emptyTally(): Tally {
    return { totals: emptyTotals(), costUsd: 0, priced: false, cacheSavingsUsd: 0, sessions: new Set() };
}

function tallyInto(tally: Tally, cell: Tally): void {
    addInto(tally.totals, cell.totals);
    tally.costUsd += cell.costUsd;
    tally.priced ||= cell.priced;
    tally.cacheSavingsUsd += cell.cacheSavingsUsd;

    for (const session of cell.sessions) {
        tally.sessions.add(session);
    }
}

function reach<Key, Value>(map: Map<Key, Value>, key: Key, make: () => Value): Value {
    let value = map.get(key);

    if (value === undefined) {
        value = make();
        map.set(key, value);
    }

    return value;
}

/* Counts one record, straight into its cell: there are far more records than cells, so only this runs for each. */
function countInto(cell: Cell, record: UsageRecord, { price }: PriceLookup): void {
    addInto(cell.totals, record.totals);
    cell.costUsd += record.costUsd ?? (price === null ? 0 : costOf(record.totals, price));
    cell.priced ||= price !== null || record.costUsd !== undefined;
    cell.cacheSavingsUsd += price === null ? 0 : cacheSavingsOf(record.totals, price);

    if (record.sessionId !== '') {
        cell.sessions.add(sessionKey(record.provider, record.sessionId));
    }
}

function tallied({ totals, costUsd, priced, cacheSavingsUsd, sessions }: Tally) {
    return { totals, costUsd: priced ? costUsd : null, cacheSavingsUsd, sessions: sessions.size };
}

function dearestFirst(a: { costUsd: number | null }, b: { costUsd: number | null }): number {
    return (b.costUsd ?? -1) - (a.costUsd ?? -1);
}

function providerTotals(provider: UsageProvider, accounts: ReadonlyMap<string, Tally>): UsageProviderTotals {
    const sessions = new Set([...accounts.values()].flatMap((account) => [...account.sessions]));

    return {
        provider,
        sessions: sessions.size,
        accounts: [...accounts].map(([account, tally]) => ({ account, ...tallied(tally) })).sort(dearestFirst)
    };
}

function projectRow({ folder, name, projectId, byProvider, models, ...tally }: ProjectTally): UsageProject {
    return {
        folder,
        name,
        projectId,
        byProvider: Object.fromEntries(
            [...byProvider].map(([provider, { costUsd, totals, sessions }]) => [provider, { costUsd, tokens: totalTokensOf(totals), sessions: sessions.size }])
        ),
        ...tallied(tally),
        costUsd: tally.costUsd,
        models: [...models.values()].map(({ provider, model, ...rest }) => ({ provider, model, ...tallied(rest) })).sort(dearestFirst)
    };
}

function slotRow({ slot, byProvider, projects }: SlotTally): UsageSlot {
    return {
        slot,
        sessionsByProvider: Object.fromEntries([...byProvider].map(([provider, { sessions }]) => [provider, sessions.size])),
        projects: [...projects].map(([folder, tally]) => {
            const { totals, ...rest } = tallied(tally);

            return { folder, tokens: totalTokensOf(totals), output: totals.output, ...rest };
        })
    };
}

/* The account a record was made under, the default one under its CLI's kind. */
export function accountOfRecord(record: UsageRecord): string {
    return record.account ?? record.provider;
}

/*
 * Every record of the period, first counted into cells of one slot, directory, model and account,
 * then folded per slot for the chart, per model, per folder and per account. The cells stay here:
 * all of them together are a table nobody reads.
 */
export async function aggregate(
    records: readonly UsageRecord[],
    payload: UsageSummaryPayload,
    prices: PriceBook,
    resolver: ProjectResolver
): Promise<Aggregation> {
    const slotAt = slotReader(payload);
    const priceOf = priceReader(prices);
    const cells: Cell[] = [];
    // A filter splits buckets and models per account; without one they fold the way they did before accounts.
    const only = payload.accounts === undefined ? null : new Set(payload.accounts);

    for (const record of records) {
        const account = accountOfRecord(record);

        if (only !== null && !only.has(account)) {
            continue;
        }

        const slot = slotAt(record.timestampMs);

        if (slot === null) {
            continue;
        }

        const { provider, model, cwd } = record;
        const lookup = priceOf(record);
        const inFolder = reach(slot.cells, cwd, () => new Map<string, Cell>());

        const cell = reach(inFolder, `${provider}\0${model}\0${account}`, () => {
            // A cost the CLI reported is the bill itself, not a price looked up for the model.
            const { basis, pricedAs } = record.costUsd === undefined ? lookup : { basis: 'exact' as const, pricedAs: null };
            const made: Cell = { slot: slot.name, cwd, provider, model, account, basis, pricedAs, ...emptyTally() };
            cells.push(made);

            return made;
        });

        countInto(cell, record, lookup);
    }

    const buckets = new Map<string, Cell>();
    const models = new Map<string, Cell>();
    const projects = new Map<string, ProjectTally>();
    const providers = new Map<UsageProvider, Map<string, Tally>>();
    const slots = new Map<string, SlotTally>();
    const sessions = new Set<string>();
    // The cells name the same handful of directories over and over, and resolving one reads the disk.
    const folders = new Map<string, string>();

    for (const cell of cells) {
        const { provider, model, account, cwd } = cell;
        const key = `${provider}\0${model}\0${only === null ? '' : account}`;
        tallyInto(
            reach(buckets, `${cell.slot}\0${key}`, () => ({ ...cell, ...emptyTally() })),
            cell
        );
        tallyInto(
            reach(models, key, () => ({ ...cell, ...emptyTally() })),
            cell
        );

        const accounts = reach(providers, provider, () => new Map<string, Tally>());
        tallyInto(reach(accounts, account, emptyTally), cell);

        let folder = folders.get(cwd);

        if (folder === undefined) {
            const resolved = await resolver.resolve(cwd);
            folder = resolved.folder;
            folders.set(cwd, folder);
            reach(projects, folder, () => ({ ...resolved, byProvider: new Map(), models: new Map(), ...emptyTally() }));
        }

        const project = projects.get(folder)!;
        tallyInto(project, cell);
        tallyInto(reach(project.byProvider, provider, emptyTally), cell);
        tallyInto(
            reach(project.models, `${provider}\0${model}`, () => ({ provider, model, ...emptyTally() })),
            cell
        );

        const slot = reach(slots, cell.slot, (): SlotTally => ({ slot: cell.slot, byProvider: new Map(), projects: new Map() }));
        tallyInto(reach(slot.byProvider, provider, emptyTally), cell);
        tallyInto(reach(slot.projects, folder, emptyTally), cell);

        for (const session of cell.sessions) {
            sessions.add(session);
        }
    }

    const accountOf = ({ account }: Cell): { account?: string } => (only === null ? {} : { account });

    return {
        buckets: [...buckets.values()]
            .map((bucket) => ({ slot: bucket.slot, provider: bucket.provider, model: bucket.model, ...accountOf(bucket), ...tallied(bucket) }))
            .sort(
                (a, b) =>
                    a.slot.localeCompare(b.slot) ||
                    a.provider.localeCompare(b.provider) ||
                    a.model.localeCompare(b.model) ||
                    (a.account ?? '').localeCompare(b.account ?? '')
            ),
        models: [...models.values()]
            .map((row) => ({
                provider: row.provider,
                model: row.model,
                ...accountOf(row),
                totals: row.totals,
                costUsd: row.priced ? row.costUsd : null,
                priceBasis: row.basis,
                pricedAs: row.pricedAs,
                sessions: row.sessions.size
            }))
            .sort(dearestFirst),
        projects: [...projects.values()].map(projectRow).sort(dearestFirst),
        providers: [...providers].map(([provider, accounts]) => providerTotals(provider, accounts)),
        slots: [...slots.values()].map(slotRow).sort((a, b) => a.slot.localeCompare(b.slot)),
        sessions: sessions.size
    };
}
