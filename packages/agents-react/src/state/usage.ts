import {
    UsageProviderSchema,
    UsageRateSchema,
    type UsageLimitsSnapshot,
    type UsageProvider,
    type UsageRate,
    type UsageSummaryPayload,
    type UsageSummaryResult
} from '@adecore/agent-contracts';
import type { Tolerant } from '@adecore/agent-contracts/tolerance';
import { localTimeZone } from '@adecore/ui/format';
import { persistedJson } from '../persisted-json';
import { useChatScope } from '../scope';
import { chatStorageKey, chatStorageLegacyKeys, createChatStore, onChatStorageConfiguration } from '../storage';

/* Dollars are what a price table is in; euros are what the page can be set to. */
export type UsageCurrency = 'USD' | 'EUR';

export type UsagePeriod = 'today' | '7d' | '30d' | '90d';
export type UsageMetric = 'cost' | 'tokens' | 'sessions' | 'output' | 'savings';

/* In the order the page lists them. */
export const USAGE_METRICS: readonly UsageMetric[] = ['cost', 'tokens', 'sessions', 'output', 'savings'];

/* Only the id and the length. A store has no words, so the page names a period in its own language. */
export const USAGE_PERIODS: readonly { id: UsagePeriod; days: number }[] = [
    { id: 'today', days: 1 },
    { id: '7d', days: 7 },
    { id: '30d', days: 30 },
    { id: '90d', days: 90 }
];

function storageKey(): string {
    return chatStorageKey('usage');
}

export let USAGE_PREFERENCES_KEY = storageKey();

onChatStorageConfiguration(() => {
    USAGE_PREFERENCES_KEY = storageKey();
});

interface Preferences {
    period: UsagePeriod;
    metric: UsageMetric;
    /* Dollars until someone asks for euros; it is the viewer's setting, not the project's. */
    currency: UsageCurrency;

    /* The last exchange rate a summary brought, so the settings can name it before the page is opened again. */
    rate: UsageRate | null;
}

const DEFAULTS: Preferences = { period: '7d', metric: 'cost', currency: 'USD', rate: null };

function parsePreferences(raw: string | null): Preferences {
    try {
        const stored = JSON.parse(raw ?? '{}') as Partial<Preferences>;

        return {
            period: USAGE_PERIODS.some((period) => period.id === stored.period) ? stored.period! : DEFAULTS.period,
            metric: USAGE_METRICS.find((metric) => metric === stored.metric) ?? DEFAULTS.metric,
            currency: stored.currency === 'EUR' ? 'EUR' : DEFAULTS.currency,
            rate: UsageRateSchema.safeParse(stored.rate).data ?? DEFAULTS.rate
        };
    } catch {
        return DEFAULTS;
    }
}

const storage = persistedJson(storageKey, parsePreferences, DEFAULTS, () => chatStorageLegacyKeys('usage'));

/* What is stored, out of the store, so a setter writes the rest back unchanged. */
function chosen(state: Preferences): Preferences {
    return { period: state.period, metric: state.metric, currency: state.currency, rate: state.rate };
}

function pad(value: number): string {
    return String(value).padStart(2, '0');
}

/* The viewer's own calendar day; the host may stand in another zone and buckets in this one. */
export function dayOf(date: Date): string {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/* What a period asks for: today in hours from local midnight, every other period a bar per calendar day. */
export function windowFor(period: UsagePeriod, now = new Date()): UsageSummaryPayload {
    const days = USAGE_PERIODS.find((entry) => entry.id === period)?.days ?? 7;
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));

    return {
        from: dayOf(from),
        to: dayOf(now),
        resolution: period === 'today' ? 'hour' : 'day',
        timeZone: localTimeZone() ?? 'UTC'
    };
}

/* A period, and only the usage of one account when one is picked; null is every account. */
export function summaryPayload(period: UsagePeriod, account: string | null, now = new Date()): UsageSummaryPayload {
    return account === null ? windowFor(period, now) : { ...windowFor(period, now), accounts: [account] };
}

/*
 * The same question about the days right before, for a page to compare with. Null for today, where it
 * would hold a day that is still going against a whole one.
 */
export function previousPayload(payload: UsageSummaryPayload): UsageSummaryPayload | null {
    if (payload.resolution === 'hour') {
        return null;
    }

    const from = new Date(`${payload.from}T00:00:00`);
    const to = new Date(`${payload.to}T00:00:00`);
    // Rounded, since a period with a change of the clock is an hour longer or shorter.
    const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
    const dayBefore = (date: Date, count: number): string => dayOf(new Date(date.getFullYear(), date.getMonth(), date.getDate() - count));

    return { ...payload, from: dayBefore(from, days), to: dayBefore(from, 1) };
}

/* What was asked, so an answer to the question before this one is never drawn over a newer one. */
export function askedKey(payload: UsageSummaryPayload): string {
    return `${payload.from}\0${payload.to}\0${payload.resolution}\0${payload.timeZone}\0${payload.accounts?.join(',') ?? ''}`;
}

/* The numbers of one host: its transcripts, priced by it. */
interface UsageRow {
    /* The question the summary on screen answers, or null while nothing has come back yet. */
    asked: string | null;
    summary: UsageSummaryResult | null;
    loading: boolean;
    /* The last request failed; the summary before it stays on screen under a red line. */
    failed: boolean;
    limits: UsageLimitsSnapshot | null;
    /* The host did not answer the last read of its limits. */
    limitsFailed: boolean;
    /* When the limits here were asked for, by `limitsTurn`. */
    limitsTurn: number;
}

/* A row of a provider a newer host reads is left off: this version has no name, color or price basis for it. */
function isUsageProvider(word: string): word is UsageProvider {
    return (UsageProviderSchema.options as readonly string[]).includes(word);
}

function knownProvider<Row extends { provider: string }>(row: Row): row is Row & { provider: UsageProvider } {
    return isUsageProvider(row.provider);
}

function knownKind<Row extends { kind: string }>(row: Row): row is Row & { kind: UsageProvider } {
    return isUsageProvider(row.kind);
}

export function knownSummary(summary: Tolerant<UsageSummaryResult>): UsageSummaryResult {
    const { accounts, providers, ...rest } = summary;

    return {
        ...rest,
        buckets: summary.buckets.filter(knownProvider),
        models: summary.models.filter(knownProvider),
        projects: summary.projects.map(({ models, ...project }) => ({ ...project, ...(models === undefined ? {} : { models: models.filter(knownProvider) }) })),
        roots: summary.roots.filter(knownProvider),
        ...(providers === undefined ? {} : { providers: providers.filter(knownProvider) }),
        ...(accounts === undefined ? {} : { accounts: accounts.filter(knownKind) })
    };
}

function knownLimits(limits: Tolerant<UsageLimitsSnapshot>): UsageLimitsSnapshot {
    return { providers: limits.providers.filter(knownKind) };
}

let turns = 0;

/* The place of a request for limits among everything that brings them, taken as it is sent. */
export function limitsTurn(): number {
    return ++turns;
}

/* Whether `next` holds a reading the host made after those in `kept`, by the host's own clock. */
function hasNewerReading(next: UsageLimitsSnapshot, kept: UsageLimitsSnapshot): boolean {
    const readings = new Map(kept.providers.map((entry) => [entry.account?.id ?? entry.kind, entry.checkedAt]));

    const gains = next.providers.map((entry) => entry.checkedAt - (readings.get(entry.account?.id ?? entry.kind) ?? entry.checkedAt));

    return gains.some((gain) => gain > 0) && gains.every((gain) => gain >= 0);
}

/* One object for a host nothing was read from yet, so a selector gets a stable snapshot. */
const EMPTY: UsageRow = { asked: null, summary: null, loading: false, failed: false, limits: null, limitsFailed: false, limitsTurn: 0 };

interface UsageStore extends Preferences {
    byScope: Record<string, UsageRow>;
    /*
     * The host the usage page shows, by scope id, or null for the one around it. Not stored: a
     * remembered host outlives this client's knowledge of it. It does survive closing the page.
     */
    chosen: string | null;
    choose(scopeId: string | null): void;
    setPeriod(period: UsagePeriod): void;
    setMetric(metric: UsageMetric): void;
    setCurrency(currency: UsageCurrency): void;
    setLoading(scopeId: string, loading: boolean): void;
    receive(scopeId: string, asked: string, summary: Tolerant<UsageSummaryResult>): void;
    fail(scopeId: string): void;
    /*
     * `turn` is that of the request the limits answer; without one they are what the host says now. An answer to
     * a request from before the limits kept here is dropped, unless the host read its plans again for it, as a slow refresh does.
     */
    setLimits(scopeId: string, limits: Tolerant<UsageLimitsSnapshot>, turn?: number): void;
    failLimits(scopeId: string): void;
    /* A host that is forgotten takes its numbers with it; the three preferences are the viewer's and stay. */
    forget(scopeId: string): void;
}

const lifetimes = new Map<string, AbortController>();

/*
 * Runs from the first ask until the host is forgotten, which aborts it. A host that comes back under the same id has a new
 * one, so whoever asked a host something takes this along and drops an answer that comes in after it aborted.
 */
export function usageLifetime(scopeId: string): AbortSignal {
    let lifetime = lifetimes.get(scopeId);

    if (lifetime === undefined) {
        lifetime = new AbortController();
        lifetimes.set(scopeId, lifetime);
    }

    return lifetime.signal;
}

/* Reads the period, metric and currency again, once another window of the same origin wrote them. */
export function reloadUsagePreferences(): void {
    useUsageStore.setState(storage.read());
}

export const useUsageStore = createChatStore<UsageStore>(
    (set, get) => {
        const choosePreference = (change: Partial<Preferences>): void => {
            storage.write({ ...chosen(get()), ...change });
            set(change);
        };

        const patchRow = (scopeId: string, change: Partial<UsageRow>): void => {
            set({ byScope: { ...get().byScope, [scopeId]: { ...(get().byScope[scopeId] ?? EMPTY), ...change } } });
        };

        return {
            ...DEFAULTS,
            byScope: {},
            chosen: null,
            choose(scopeId) {
                set({ chosen: scopeId });
            },
            setPeriod(period) {
                choosePreference({ period });
            },
            setMetric(metric) {
                choosePreference({ metric });
            },
            setCurrency(currency) {
                choosePreference({ currency });
            },
            setLoading(scopeId, loading) {
                patchRow(scopeId, { loading });
            },
            receive(scopeId, asked, read) {
                const summary = knownSummary(read);

                patchRow(scopeId, { asked, summary, loading: false, failed: false });

                if (summary.rate !== null && JSON.stringify(summary.rate) !== JSON.stringify(get().rate)) {
                    choosePreference({ rate: summary.rate });
                }
            },
            fail(scopeId) {
                patchRow(scopeId, { loading: false, failed: true });
            },
            setLimits(scopeId, read, turn = limitsTurn()) {
                const limits = knownLimits(read);
                const row = get().byScope[scopeId] ?? EMPTY;

                if (row.limits !== null && turn < row.limitsTurn && !hasNewerReading(limits, row.limits)) {
                    return;
                }

                patchRow(scopeId, { limits, limitsFailed: false, limitsTurn: Math.max(turn, row.limitsTurn) });
            },
            failLimits(scopeId) {
                patchRow(scopeId, { limitsFailed: true });
            },
            forget(scopeId) {
                lifetimes.get(scopeId)?.abort();
                lifetimes.delete(scopeId);
                const { [scopeId]: _gone, ...rest } = get().byScope;
                set({ byScope: rest });
            }
        };
    },
    (store) => store.setState(storage.read())
);

/*
 * The viewer's preferences over the numbers of the host in scope. The usage page renders its picked
 * host as a scope of its own, so browsing another host's spend never moves the limit bars outside it.
 */
type UsageView = Preferences & UsageRow;

export function useUsage<T>(select: (view: UsageView) => T): T {
    const { id } = useChatScope();

    return useUsageStore((s) => select({ period: s.period, metric: s.metric, currency: s.currency, rate: s.rate, ...(s.byScope[id] ?? EMPTY) }));
}
