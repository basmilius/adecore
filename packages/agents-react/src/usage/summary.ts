import type { UsageBucket, UsageModel, UsagePriceBasis, UsageProject, UsageProvider, UsageSummaryResult, UsageTotals } from '@adecore/agent-contracts';
import { addTotals, EMPTY_TOTALS, totalTokensOf, USAGE_PROVIDERS } from '@adecore/agent-contracts';
import { dayOf, type UsageMetric } from '../state/usage';

/* Three or four round numbers up the side. The one piece of arithmetic a chart library would bring. */
export function niceScale(max: number, ticks = 4): { max: number; step: number } {
    if (!Number.isFinite(max) || max <= 0) {
        return { max: 1, step: 1 };
    }

    const rough = max / ticks;
    const magnitude = 10 ** Math.floor(Math.log10(rough));
    const normalized = rough / magnitude;
    const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;

    return { max: Math.ceil(max / step) * step, step };
}

/*
 * Every slot the period has, whether anything happened in it or not: an empty day keeps its place on
 * the axis, so a gap in the work reads as a gap and not as a shorter week.
 */
export function enumerateSlots(summary: Pick<UsageSummaryResult, 'from' | 'to' | 'resolution'>): string[] {
    if (summary.resolution === 'hour') {
        return Array.from({ length: 24 }, (_, hour) => `${summary.to}T${String(hour).padStart(2, '0')}`);
    }

    const slots: string[] = [];
    const at = new Date(`${summary.from}T00:00:00`);
    const end = new Date(`${summary.to}T00:00:00`);

    // A calendar loop rather than adding milliseconds, since a day is 23 or 25 hours long twice a year.
    while (at <= end && slots.length < 400) {
        slots.push(dayOf(at));
        at.setDate(at.getDate() + 1);
    }

    return slots;
}

/* One number per metric. Null is a number nobody can give: a cost without a known price, or a figure the host does not report. */
export type Figures = Readonly<Record<UsageMetric, number | null>>;

const NOTHING: Figures = { cost: 0, tokens: 0, sessions: 0, output: 0, savings: 0 };

function sumKnown(values: readonly (number | null)[]): number | null {
    const known = values.filter((value) => value !== null);

    return known.length === 0 && values.length > 0 ? null : known.reduce((sum, value) => sum + value, 0);
}

function sumAll(values: readonly (number | null)[]): number | null {
    return values.reduce<number | null>((sum, value) => (sum === null || value === null ? null : sum + value), 0);
}

/*
 * What several rows come to together. An amount leaves out what has no price, as the page always did.
 * Rows that may share a session, such as two models, have no known number of sessions between them.
 */
export function sumFigures(rows: readonly Figures[], sessions: 'apart' | 'shared'): Figures {
    return {
        cost: sumKnown(rows.map((row) => row.cost)),
        tokens: sumAll(rows.map((row) => row.tokens)),
        sessions: sessions === 'shared' && rows.length > 1 ? null : sumAll(rows.map((row) => row.sessions)),
        output: sumAll(rows.map((row) => row.output)),
        savings: sumKnown(rows.map((row) => row.savings))
    };
}

interface Counted {
    totals: UsageTotals;
    costUsd: number | null;
    cacheSavingsUsd: number;
}

function figuresOf({ totals, costUsd, cacheSavingsUsd }: Counted, sessions: number | null): Figures {
    // Without a price there are no savings to speak of either, and the host then reports zero.
    return { cost: costUsd, tokens: totalTokensOf(totals), sessions, output: totals.output, savings: costUsd === null ? null : cacheSavingsUsd };
}

function bucketFigures(buckets: readonly UsageBucket[], sessions: number | null): Figures {
    return {
        ...sumFigures(
            buckets.map((bucket) => figuresOf(bucket, null)),
            'apart'
        ),
        sessions
    };
}

export interface ProviderRow {
    key: UsageProvider;
    figures: Figures;
    /* Empty on a host that does not split a provider per account. */
    accounts: readonly { key: string; figures: Figures }[];
}

export interface ModelRow {
    key: string;
    provider: UsageProvider;
    model: string;
    figures: Figures;
    priceBasis: UsagePriceBasis;
    pricedAs: string | null;
}

export interface ProjectPart {
    key: string;
    provider: UsageProvider;
    /* Null on a host that splits a project per provider only. */
    model: string | null;
    figures: Figures;
}

export interface ProjectRow {
    key: string;
    project: UsageProject;
    figures: Figures;
    byProvider: Partial<Record<UsageProvider, Figures>>;
    /* The models of one provider stand together. */
    parts: readonly ProjectPart[];
}

/* The figures of every slot of the period, by the key of the row they belong to. */
type SlotFigures = ReadonlyMap<string, readonly Figures[]>;

export interface UsageView {
    slots: readonly string[];
    totals: Figures;
    providers: readonly ProviderRow[];
    models: readonly ModelRow[];
    projects: readonly ProjectRow[];
    slotTotals: readonly Figures[];
    slotProviders: SlotFigures;
    slotModels: SlotFigures;
    /* Null on a host that does not name the projects of a day. */
    slotProjects: SlotFigures | null;
}

export function modelKey(provider: UsageProvider, model: string): string {
    return `${provider}\0${model}`;
}

function groupBy<Value>(values: readonly Value[], keyOf: (value: Value) => string): Map<string, Value[]> {
    const groups = new Map<string, Value[]>();

    for (const value of values) {
        const key = keyOf(value);
        const group = groups.get(key);

        if (group === undefined) {
            groups.set(key, [value]);
        } else {
            group.push(value);
        }
    }

    return groups;
}

function modelRow(key: string, models: readonly UsageModel[], buckets: readonly UsageBucket[]): ModelRow {
    const first = models[0]!;
    const totals = models.reduce((sum, model) => addTotals(sum, model.totals), EMPTY_TOTALS);
    const costUsd = sumKnown(models.map((model) => model.costUsd));
    const cacheSavingsUsd = buckets.reduce((sum, bucket) => sum + bucket.cacheSavingsUsd, 0);

    return {
        key,
        provider: first.provider,
        model: first.model,
        figures: figuresOf({ totals, costUsd, cacheSavingsUsd }, models.length === 1 ? (first.sessions ?? null) : null),
        priceBasis: first.priceBasis,
        pricedAs: first.pricedAs
    };
}

function projectRow(project: UsageProject): ProjectRow {
    const { models } = project;
    const providers = USAGE_PROVIDERS.filter((provider) => project.byProvider[provider] !== undefined);

    const byProvider: Partial<Record<UsageProvider, Figures>> = {};

    for (const provider of providers) {
        const share = project.byProvider[provider]!;
        const own = models?.filter((model) => model.provider === provider).map((model) => figuresOf(model, null));

        byProvider[provider] = {
            output: null,
            savings: null,
            ...(own === undefined ? {} : sumFigures(own, 'apart')),
            cost: share.costUsd,
            tokens: share.tokens,
            sessions: share.sessions ?? null
        };
    }

    const parts = providers.flatMap((provider): ProjectPart[] =>
        models === undefined
            ? [{ key: provider, provider, model: null, figures: byProvider[provider]! }]
            : models
                  .filter((model) => model.provider === provider)
                  .map((model) => ({
                      key: modelKey(provider, model.model),
                      provider,
                      model: model.model,
                      figures: figuresOf(model, model.sessions)
                  }))
    );

    const unpriced = models !== undefined && models.length > 0 && models.every((model) => model.costUsd === null);

    return {
        key: project.folder,
        project,
        figures: {
            cost: unpriced ? null : project.costUsd,
            tokens: totalTokensOf(project.totals),
            sessions: project.sessions ?? null,
            output: project.totals.output,
            savings: unpriced ? null : (project.cacheSavingsUsd ?? null)
        },
        byProvider,
        parts
    };
}

/* The folder of work that belongs to no project: it ran outside any folder, or its folder is gone. */
export const NO_FOLDER = '';

function slotFigures<Value>(
    slots: readonly string[],
    groups: ReadonlyMap<string, readonly Value[]>,
    read: (value: Value) => [slot: string, figures: Figures]
): SlotFigures {
    const at = new Map(slots.map((slot, index) => [slot, index]));
    const rows = new Map<string, Figures[]>();

    for (const [key, values] of groups) {
        const row = slots.map(() => NOTHING);

        for (const value of values) {
            const [slot, figures] = read(value);
            const index = at.get(slot);

            if (index !== undefined) {
                row[index] = row[index] === NOTHING ? figures : sumFigures([row[index]!, figures], 'shared');
            }
        }

        rows.set(key, row);
    }

    return rows;
}

/*
 * What the page draws, out of one summary. A figure an older host leaves out is null here, so whatever
 * needs it can step aside instead of drawing a sum that counts a session twice.
 */
export function deriveUsage(summary: UsageSummaryResult): UsageView {
    const slots = enumerateSlots(summary);
    const byProvider = groupBy(summary.buckets, (bucket) => bucket.provider);
    const byModel = groupBy(summary.buckets, (bucket) => modelKey(bucket.provider, bucket.model));

    const sessionsAt = new Map(summary.slots?.map((slot) => [slot.slot, slot.sessionsByProvider]));

    const providerSlots = new Map(
        [...byProvider].map(([provider, buckets]) => {
            const bySlot = groupBy(buckets, (bucket) => bucket.slot);

            const figures = slots.map((slot) => {
                const sessions = summary.slots === undefined ? null : (sessionsAt.get(slot)?.[provider as UsageProvider] ?? 0);

                return bucketFigures(bySlot.get(slot) ?? [], sessions);
            });

            return [provider, figures] as const;
        })
    );

    const projectSlots = summary.slots?.flatMap(({ slot, projects }) => projects.map((project) => ({ slot, ...project })));

    return {
        slots,
        totals: bucketFigures(summary.buckets, summary.sessions),
        providers: USAGE_PROVIDERS.filter((provider) => byProvider.has(provider)).map((provider) => {
            const split = summary.providers?.find((entry) => entry.provider === provider);

            return {
                key: provider,
                figures: bucketFigures(byProvider.get(provider)!, split?.sessions ?? null),
                accounts: split?.accounts.map((account) => ({ key: account.account, figures: figuresOf(account, account.sessions) })) ?? []
            };
        }),
        models: [...groupBy(summary.models, (model) => modelKey(model.provider, model.model))].map(([key, models]) =>
            modelRow(key, models, byModel.get(key) ?? [])
        ),
        projects: summary.projects.map(projectRow),
        slotTotals: slots.map((_, index) =>
            sumFigures(
                [...providerSlots.values()].map((figures) => figures[index]!),
                'apart'
            )
        ),
        slotProviders: providerSlots,
        slotModels: slotFigures(slots, byModel, (bucket) => [bucket.slot, figuresOf(bucket, bucket.sessions)]),
        slotProjects:
            projectSlots === undefined
                ? null
                : slotFigures(
                      slots,
                      groupBy(projectSlots, (project) => project.folder),
                      ({ slot, tokens, output, costUsd, cacheSavingsUsd, sessions }) => [
                          slot,
                          { cost: costUsd, tokens, sessions, output, savings: costUsd === null ? null : cacheSavingsUsd }
                      ]
                  )
    };
}

/* The metrics a chart can draw per slot; the rest of the figures are read, not picked. */
export function canChart(view: UsageView, metric: UsageMetric): boolean {
    return metric !== 'sessions' || view.slotTotals.every((figures) => figures.sessions !== null);
}

/* How far a figure moved against the period before, in whole percent; null where there is nothing to hold it against. */
export function changeOf(now: number | null, before: number | null): number | null {
    return now === null || before === null || before <= 0 ? null : Math.round((now / before - 1) * 100);
}

/* The figures of a period on their own, for the period a page is compared with. */
export function periodTotals(summary: Pick<UsageSummaryResult, 'buckets' | 'sessions'>): Figures {
    return bucketFigures(summary.buckets, summary.sessions);
}

/* The largest first, and what has no number last. */
export function byMetric<Row extends { figures: Figures }>(rows: readonly Row[], metric: UsageMetric): Row[] {
    return [...rows].sort((a, b) => (b.figures[metric] ?? -Infinity) - (a.figures[metric] ?? -Infinity) || 0);
}
