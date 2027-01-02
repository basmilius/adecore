import type { UsageLimitsSnapshot, UsageProject, UsageProvider, UsageSummaryResult } from '@adecore/agent-contracts';
import { EmptyState, FormError, Pill, Segmented, Tabs, useNow } from '@adecore/ui';
import { formatNumber, formatPercent } from '@adecore/ui/format';
import { useState, type ReactNode } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { dayOf, useUsage, type UsageMetric } from '../state/usage';
import { fullestWindow, hasPlans, resetAtLabel, spentAccounts, TEXT_TONES, usageLevel, type LimitGroup } from './limit-groups';
import { LimitCards } from './LimitCards';
import { useLimitGroups } from './limits';
import { useMetricFormat } from './money';
import { seriesOf, stackHeights, type Breakdown } from './series';
import { canChart, type Figures, type UsageView } from './summary';
import { UsageChart } from './UsageChart';
import { UsageFigures } from './UsageFigures';
import { UsageLegend } from './UsageLegend';
import { ModelRows, ProjectRows, ProviderRows } from './UsageRows';

const MINUTE_MS = 60_000;

type Tab = Breakdown | 'limits';

/* What a person picked on the page. Null is what the page picks itself, out of what the period has. */
export interface ReportChoices {
    tab: Tab | null;
    split: Breakdown | null;
    /* The entry of the legend that is held as a filter. */
    pinned: string | null;
    /* The providers folded out to their accounts. */
    open: ReadonlySet<UsageProvider>;
}

/* The ways to cut the period that leave something to compare; one that has a single part says nothing. */
function splitsOf(view: UsageView, projects: boolean): Breakdown[] {
    return [
        ...(view.providers.length > 1 ? (['providers'] as const) : []),
        ...(view.models.length > 1 ? (['models'] as const) : []),
        ...(projects && view.slotProjects !== null && view.projects.length > 1 ? (['projects'] as const) : [])
    ];
}

function tabsOf(view: UsageView, projects: boolean, limits: boolean): Tab[] {
    const providers = view.providers.length > 1 || view.providers.some((provider) => provider.accounts.length > 1);
    // The only model is told by the figures above it, unless its row has to say that it has no price.
    const models = view.models.length > 1 || (!projects && !providers) || view.models.some((model) => model.figures.cost === null);

    return [
        ...(projects ? (['projects'] as const) : []),
        ...(models ? (['models'] as const) : []),
        ...(providers ? (['providers'] as const) : []),
        ...(limits ? (['limits'] as const) : [])
    ];
}

/* The account nearest its limit, on the page whatever tab is up, since it is the one number here that can stop the work. */
function LimitMessage({ groups, now, onOpen }: { groups: readonly LimitGroup[]; now: number; onOpen(): void }) {
    const { t } = useTranslation('agent-usage');
    const fullest = fullestWindow(groups, now);

    if (fullest === null) {
        return null;
    }

    const { name, window } = fullest;
    const percent = formatPercent(Math.round(window.used * 100));
    const at = window.resetsAt === null ? null : resetAtLabel(window.resetsAt, now);

    return (
        <button type="button" className="rounded-sm text-xs whitespace-nowrap text-text-muted hover:text-text max-[760px]:hidden" onClick={onOpen}>
            <Trans
                t={t}
                i18nKey={at === null ? 'limits.near' : 'limits.nearUntil'}
                values={{ name, percent, at }}
                components={{ level: <span className={TEXT_TONES[usageLevel(window.used)]} /> }}
            />
        </button>
    );
}

interface PlaneProps {
    view: UsageView;
    /* The slots that can have something in them by now. */
    count: number;
    hours: boolean;
    metric: UsageMetric;
    before: Figures | null;
    split: Breakdown;
    splits: readonly Breakdown[];
    series: ReturnType<typeof seriesOf>;
    pinned: string | null;
    active: string | null;
    onOver(key: string | null): void;
    onChoose(change: Partial<ReportChoices>): void;
}

/* The figures and the chart. Pointing at a slot changes only this, so the rows under it are not drawn again for every one. */
function UsagePlane({ view, count, hours, metric, before, split, splits, series, pinned, active, onOver, onChoose }: PlaneProps) {
    const { t } = useTranslation('agent-usage');
    const format = useMetricFormat(metric);
    const [pointed, setPointed] = useState<number | null>(null);
    const slot = pointed !== null && pointed < count ? pointed : null;
    const heights = stackHeights(series, view.slotTotals, split, metric, view);

    return (
        <div className="shrink-0 border-b border-border bg-surface pt-2">
            <div className="px-6 pb-4 max-[960px]:px-4">
                <UsageFigures view={view} metric={metric} slot={slot} before={before} />
            </div>
            {/* The legend can take a second line. The chart gives up that height, so nothing under it moves. */}
            <div className="flex min-h-83 flex-col gap-2">
                <div className="flex items-start justify-between gap-4 px-6 max-[960px]:px-4 max-[640px]:flex-col max-[640px]:gap-2">
                    <UsageLegend
                        split={split}
                        series={series}
                        view={view}
                        metric={metric}
                        slot={slot}
                        pinned={pinned}
                        active={active}
                        onOver={onOver}
                        onPin={(key) => onChoose({ pinned: key })}
                    />
                    {splits.length > 1 && (
                        <Segmented
                            value={split}
                            options={splits.map((id) => ({ id, label: t(`tabs.${id}`) }))}
                            onValueChange={(id) => onChoose({ split: id, pinned: null })}
                            label={t('chart.split')}
                            size="sm"
                            className="shrink-0"
                        />
                    )}
                </div>
                <UsageChart
                    label={t(hours ? 'chart.hours' : 'chart.days')}
                    slots={view.slots}
                    count={count}
                    hours={hours}
                    series={series.map(({ key, color }, index) => ({ key, color, heights: heights[index]! }))}
                    lit={active === null ? null : [active]}
                    format={format}
                    average={hours ? null : (value) => t('chart.average', { value })}
                    slot={slot}
                    onSlotChange={setPointed}
                />
            </div>
        </div>
    );
}

interface UsageReportProps {
    summary: UsageSummaryResult;
    view: UsageView;
    before: Figures | null;
    limits: UsageLimitsSnapshot | null;
    /* The person asked for the limits again and the host could not read them. */
    limitsFailed: boolean;
    projects: boolean;
    projectActions?(project: UsageProject): ReactNode;
    choices: ReportChoices;
    onChoose(change: Partial<ReportChoices>): void;
}

/* The numbers of one period: the figures and the chart on a plane, and what they are made of under it, a tab per way to cut them. */
export function UsageReport({ summary, view, before, limits, limitsFailed, projects, projectActions, choices, onChoose }: UsageReportProps) {
    const { t } = useTranslation('agent-usage');
    const wanted = useUsage((s) => s.metric);
    const unread = useUsage((s) => s.limitsFailed);
    const groups = useLimitGroups(limits);
    const now = useNow(MINUTE_MS);
    const [over, setOver] = useState<string | null>(null);

    // A host that does not count sessions per day has nothing to draw for them.
    const metric = canChart(view, wanted) ? wanted : 'cost';
    const hours = summary.resolution === 'hour';
    const count = hours && dayOf(new Date(now)) === summary.to ? new Date(now).getHours() + 1 : view.slots.length;

    const splits = splitsOf(view, projects);
    const split = choices.split !== null && splits.includes(choices.split) ? choices.split : (splits[0] ?? 'providers');
    const series = seriesOf(view, split, metric, split === choices.split ? choices.pinned : null);
    const pinned = series.some((entry) => entry.key === choices.pinned) ? choices.pinned : null;
    const active = series.find((entry) => entry.key === over) ?? series.find((entry) => entry.key === pinned) ?? null;
    const filter = active === null ? null : { split, members: active.members, figures: active.figures };

    const tabs = tabsOf(view, projects, hasPlans(groups) || (limits === null && unread));
    const tab = choices.tab !== null && tabs.includes(choices.tab) ? choices.tab : (tabs[0] ?? 'models');
    const spent = spentAccounts(groups, now);
    const rows = { view, metric, filter };

    return (
        <>
            <UsagePlane
                view={view}
                count={count}
                hours={hours}
                metric={metric}
                before={before}
                split={split}
                splits={splits}
                series={series}
                pinned={pinned}
                active={active?.key ?? null}
                onOver={setOver}
                onChoose={onChoose}
            />
            <Tabs.Root value={tab} onValueChange={(value) => onChoose({ tab: value as Tab })} className="px-6 pt-5 pb-4 max-[960px]:px-4">
                <Tabs.List
                    aria-label={t('tabs.label')}
                    end={tab === 'limits' ? undefined : <LimitMessage groups={groups} now={now} onOpen={() => onChoose({ tab: 'limits' })} />}
                >
                    {tabs.map((id) => (
                        <Tabs.Tab key={id} value={id}>
                            {t(`tabs.${id}`)}
                            {id === 'limits' && spent > 0 && (
                                <Pill tone="error" size="sm" className="tabular-nums">
                                    <span aria-hidden>{formatNumber(spent)}</span>
                                    <span className="sr-only">{t('tabs.spent', { count: spent, value: formatNumber(spent) })}</span>
                                </Pill>
                            )}
                        </Tabs.Tab>
                    ))}
                </Tabs.List>
                <Tabs.Panel value={tab} className="pt-3">
                    {tab === 'limits' ? (
                        <div className="flex flex-col gap-3 pt-1">
                            {limitsFailed && <FormError>{t('limits.refreshFailed')}</FormError>}
                            {limits === null ? <EmptyState>{t('limits.failed')}</EmptyState> : <LimitCards groups={groups} now={now} />}
                        </div>
                    ) : view.models.length === 0 && view.projects.length === 0 ? (
                        <EmptyState>{t('empty.period')}</EmptyState>
                    ) : tab === 'projects' ? (
                        <ProjectRows
                            {...rows}
                            actions={projectActions}
                            onShow={splits.includes('projects') ? (key) => onChoose({ split: 'projects', pinned: key }) : null}
                        />
                    ) : tab === 'providers' ? (
                        <ProviderRows
                            {...rows}
                            accounts={summary.accounts ?? []}
                            groups={groups}
                            open={choices.open}
                            onOpenChange={(open) => onChoose({ open })}
                        />
                    ) : (
                        <ModelRows {...rows} />
                    )}
                </Tabs.Panel>
            </Tabs.Root>
        </>
    );
}
