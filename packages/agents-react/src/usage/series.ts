import type { UsageProvider } from '@adecore/agent-contracts';
import type { UsageMetric } from '../state/usage';
import { PROVIDER_COLORS } from './format';
import { byMetric, NO_FOLDER, sumFigures, type Figures, type ProjectRow, type UsageView } from './summary';

/* What a breakdown cuts the period into. A chart and the tabs under it each show one. */
export type Breakdown = 'projects' | 'models' | 'providers';

/* More lines than this are not told apart, so the smallest ones share the last. */
const MAX_SERIES = 6;

/* No row has this key: a folder and a provider never start with it. */
export const OTHER_KEY = '*other';

/* The accent leads, then the hues of the theme from the ones furthest apart. */
const PROJECT_COLORS = ['var(--chart-1)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--chart-2)', 'var(--chart-6)'];
const OTHER_COLOR = 'var(--text-faint)';

/* How much of the provider's color each next model or account keeps. */
const MODEL_TINTS = [100, 50, 34, 24];
const ACCOUNT_TINTS = [100, 74, 56, 42, 32, 24];

function tint(provider: UsageProvider, tints: readonly number[], rank: number): string {
    const share = tints[Math.min(rank, tints.length - 1)]!;
    const color = PROVIDER_COLORS[provider];

    return share === 100 ? color : `color-mix(in oklab, ${color} ${share}%, var(--surface))`;
}

export function accountTint(provider: UsageProvider, rank: number): string {
    return tint(provider, ACCOUNT_TINTS, rank);
}

/* A model keeps its color whichever metric is up, so the rank is always the one by cost. */
export function modelColors(view: UsageView): ReadonlyMap<string, string> {
    const ranks = new Map<UsageProvider, number>();

    return new Map(
        byMetric(view.models, 'cost').map(({ key, provider }) => {
            const rank = ranks.get(provider) ?? 0;
            ranks.set(provider, rank + 1);

            return [key, tint(provider, MODEL_TINTS, rank)];
        })
    );
}

export interface Series {
    key: string;
    /* The rows it draws: its own, or everything folded into the last one. */
    members: readonly string[];
    color: string;
    figures: Figures;
    slots: readonly Figures[];
}

interface Row {
    key: string;
    figures: Figures;
}

function projectColors(rows: readonly Row[]): ReadonlyMap<string, string> {
    return new Map(byMetric(rows, 'cost').map(({ key }, index) => [key, PROJECT_COLORS[index % PROJECT_COLORS.length]!]));
}

/* The largest rows by `metric`, with `keep` among them however small it is. Work of no project never stands among the projects. */
function pickRows(rows: readonly Row[], metric: UsageMetric, keep: string | null): { shown: Row[]; rest: Row[] } {
    const sorted = byMetric(rows, metric);
    const named = sorted.filter((row) => row.key !== NO_FOLDER);

    if (sorted.length <= MAX_SERIES) {
        return { shown: named, rest: sorted.filter((row) => row.key === NO_FOLDER) };
    }

    const shown = named.slice(0, MAX_SERIES - 1);
    const kept = named.find((row) => row.key === keep);

    if (kept !== undefined && !shown.includes(kept)) {
        shown[shown.length - 1] = kept;
    }

    return { shown, rest: sorted.filter((row) => !shown.includes(row)) };
}

function foldFigures(figures: readonly Figures[]): Figures {
    return figures.length === 1 ? figures[0]! : sumFigures(figures, 'shared');
}

/* What the chart stacks, from the bottom up. */
export function seriesOf(view: UsageView, split: Breakdown, metric: UsageMetric, keep: string | null): Series[] {
    const slots = { providers: view.slotProviders, models: view.slotModels, projects: view.slotProjects }[split];

    if (slots === null) {
        return [];
    }

    const rows: readonly Row[] = view[split];
    // Every provider has a color and a logo of its own, so none of them has to share.
    const { shown, rest } = split === 'providers' ? { shown: byMetric(rows, metric), rest: [] } : pickRows(rows, metric, keep);
    const colors = split === 'models' ? modelColors(view) : split === 'projects' ? projectColors(shown) : null;

    const slotsOf = (key: string): readonly Figures[] => slots.get(key) ?? view.slots.map(() => sumFigures([], 'apart'));

    const series = shown.map(({ key, figures }): Series => ({
        key,
        members: [key],
        color: colors === null ? PROVIDER_COLORS[key as UsageProvider] : colors.get(key)!,
        figures,
        slots: slotsOf(key)
    }));

    if (rest.length === 0) {
        return series;
    }

    const folded = rest.map((row) => slotsOf(row.key));

    return [
        ...series,
        {
            key: OTHER_KEY,
            members: rest.map((row) => row.key),
            color: OTHER_COLOR,
            figures: foldFigures(rest.map((row) => row.figures)),
            slots: view.slots.map((_, index) => foldFigures(folded.map((figures) => figures[index]!)))
        }
    ];
}

/*
 * How high each series stands in a slot. Two models can share a session, so stacking those counts
 * would pass the number of sessions there were; the stack is scaled to end at that number.
 */
export function stackHeights(series: readonly Series[], totals: readonly Figures[], split: Breakdown, metric: UsageMetric, view: UsageView): number[][] {
    const raw = series.map((entry) =>
        entry.slots.map((figures, index) => {
            const own = figures[metric];

            // Only the folded series has no count of its own; what its rows add up to is close enough for a height that is scaled anyway.
            if (own === null && metric === 'sessions') {
                const source = split === 'models' ? view.slotModels : view.slotProjects;

                return entry.members.reduce((sum, key) => sum + (source?.get(key)?.[index]?.sessions ?? 0), 0);
            }

            return Math.max(0, own ?? 0);
        })
    );

    if (metric !== 'sessions' || split === 'providers') {
        return raw;
    }

    return raw.map((values) =>
        values.map((value, index) => {
            const stacked = raw.reduce((sum, other) => sum + other[index]!, 0);

            return stacked === 0 ? 0 : (value / stacked) * (totals[index]!.sessions ?? 0);
        })
    );
}

/* One entry of the legend that is pointed at or held, as the rows under the chart read it. */
export interface UsageFilter {
    split: Breakdown;
    members: readonly string[];
    figures: Figures;
}

/* What a filter leaves of a row: null where it says nothing about that row. */
export interface Cover {
    dimmed: boolean;
    /* The parts of a project's bar that keep their color; null is all of them. */
    parts: ReadonlySet<string> | null;
    figures: Figures;
}

export function coverProject(row: ProjectRow, filter: UsageFilter): Cover | null {
    if (filter.split === 'projects') {
        return { dimmed: !filter.members.includes(row.key), parts: null, figures: row.figures };
    }

    if (filter.split === 'models' && row.parts.some((part) => part.model === null)) {
        return null;
    }

    const parts = row.parts.filter((part) => filter.members.includes(filter.split === 'providers' ? part.provider : part.key));

    const figures =
        filter.split === 'providers'
            ? sumFigures(
                  filter.members.flatMap((key) => row.byProvider[key as UsageProvider] ?? []),
                  'apart'
              )
            : sumFigures(
                  parts.map((part) => part.figures),
                  'shared'
              );

    return { dimmed: parts.length === 0, parts: new Set(parts.map((part) => part.key)), figures };
}
