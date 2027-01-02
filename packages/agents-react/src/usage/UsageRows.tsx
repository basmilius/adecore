import type { UsageAccount, UsageProject, UsageProvider } from '@adecore/agent-contracts';
import { Icon, Tooltip } from '@adecore/ui';
import { formatNumber, formatPercent } from '@adecore/ui/format';
import clsx from 'clsx';
import { ChevronRight, CircleHelp, Info } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { UsageMetric } from '../state/usage';
import { ChartLogo } from './ChartLogo';
import { PROVIDER_COLORS, PROVIDER_LABELS } from './format';
import { limitAccountKey, type LimitGroup } from './limit-groups';
import { useMetricFormat, useMoney } from './money';
import { useModelNames, useProjectLook } from './names';
import { ProjectContextMenu, ProjectMenuButton, type ChartToggle } from './ProjectMenu';
import { accountTint, coverProject, modelColors, type UsageFilter } from './series';
import { byMetric, NO_FOLDER, type Figures, type ModelRow, type ProjectRow, type ProviderRow, type UsageView } from './summary';

/* The columns are fixed, so the bars of every row start and end at the same place. A narrow page gives up the sessions first, then the share. */
const ROW =
    'grid w-full grid-cols-[200px_minmax(0,1fr)_104px_44px_88px] items-center gap-x-3 rounded-md px-2 text-left text-xs transition-opacity @max-2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_44px_88px] @max-md:grid-cols-[minmax(0,1fr)_64px_80px]';

const TALL = 'min-h-8 hover:bg-surface-hover';
const SHORT = 'min-h-6.5';
const DIMMED = 'opacity-40';

interface BarPart {
    key: string;
    provider: UsageProvider | null;
    color: string;
    value: number;
    dimmed: boolean;
}

/* A bar against the longest one of the list. A part that did something is always visible, however small it is. */
function Bar({ parts, top, thin = false, label }: { parts: readonly BarPart[]; top: number; thin?: boolean; label?: string }) {
    const shown = parts.filter((part) => part.value > 0);
    const total = shown.reduce((sum, part) => sum + part.value, 0);

    return (
        <span
            role={label === undefined ? undefined : 'img'}
            aria-label={label}
            aria-hidden={label === undefined ? true : undefined}
            className={clsx('flex rounded-xs', thin ? 'h-1.5' : 'h-2.5 bg-track')}
        >
            {total > 0 && (
                <span className="flex min-w-0.75 gap-px overflow-hidden rounded-xs" style={{ width: `${(total / top) * 100}%` }}>
                    {shown.map((part, index) => (
                        <span
                            key={part.key}
                            className={clsx(
                                'min-w-0.75 basis-0 transition-opacity',
                                index > 0 && shown[index - 1]!.provider !== part.provider && 'ml-0.5',
                                part.dimmed && 'opacity-20'
                            )}
                            style={{ flexGrow: part.value, background: part.color }}
                        />
                    ))}
                </span>
            )}
        </span>
    );
}

/* Models and accounts can share a session, so the parts of a bar are scaled to end at the number of sessions the whole row has. */
function sessionScale(parts: readonly { figures: Figures }[], sessions: number | null): number {
    const counted = parts.reduce((sum, part) => sum + (part.figures.sessions ?? 0), 0);

    return counted > 0 ? (sessions ?? 0) / counted : 1;
}

function shareOf(value: number | null, total: number | null): string {
    if (value === null || total === null || total <= 0) {
        return '';
    }

    const percent = Math.round((value / total) * 100);

    return percent === 0 && value > 0 ? `<${formatPercent(1)}` : formatPercent(percent);
}

/* What a row comes to: sessions, share and the picked metric. A number the host does not report stays blank. */
function Facts({ figures, metric, total }: { figures: Figures; metric: UsageMetric; total: number | null }) {
    const { t } = useTranslation('agent-usage');
    const format = useMetricFormat(metric);
    const money = useMoney();
    const value = figures[metric];
    const unpriced = figures.cost === null && (metric === 'cost' || metric === 'savings');

    // The sessions are the amount themselves when they are the metric, so what they cost takes their place.
    const beside =
        metric === 'sessions'
            ? figures.cost !== null && money(figures.cost)
            : figures.sessions !== null && t('rows.sessions', { count: figures.sessions, value: formatNumber(figures.sessions) });

    return (
        <>
            <span className="text-right whitespace-nowrap text-text-muted tabular-nums @max-2xl:hidden">{beside}</span>
            <span className="text-right text-text-muted tabular-nums @max-md:hidden">{shareOf(value, total)}</span>
            <span className="text-right whitespace-nowrap tabular-nums">
                {unpriced ? (
                    <Tooltip label={t('rows.noPrice')}>
                        <span className="inline-flex items-center gap-1 text-text-muted">
                            <Icon icon={CircleHelp} size={12} />
                            <span aria-hidden>?</span>
                            <span className="sr-only">{t('rows.noPrice')}</span>
                        </span>
                    </Tooltip>
                ) : (
                    value !== null && format.full(value)
                )}
            </span>
        </>
    );
}

function List({ label, children }: { label: string; children: ReactNode }) {
    return (
        <ul aria-label={label} className="@container -mx-2 flex flex-col">
            {children}
        </ul>
    );
}

function topOf(rows: readonly { figures: Figures }[], metric: UsageMetric): number {
    return Math.max(0, ...rows.map((row) => row.figures[metric] ?? 0));
}

interface RowsProps {
    view: UsageView;
    metric: UsageMetric;
    filter: UsageFilter | null;
}

interface ProjectLineProps extends Omit<RowsProps, 'view'> {
    row: ProjectRow;
    total: number | null;
    top: number;
    colors: ReadonlyMap<string, string>;
    /* Where each part stands in every bar, so the same model is at the same place in all of them. */
    order: ReadonlyMap<string, number>;
    actions: ReactNode;
    chart: ChartToggle | null;
}

function ProjectLine({ row, metric, filter, total, top, colors, order, actions, chart }: ProjectLineProps) {
    const look = useProjectLook(row);
    const nameOf = useModelNames();
    const { full } = useMetricFormat(metric);
    const cover = filter === null ? null : coverProject(row, filter);
    const figures = cover?.figures ?? row.figures;
    const share = cover === null || cover.parts === null ? total : filter!.figures[metric];

    const scale = metric === 'sessions' ? sessionScale(row.parts, row.figures.sessions) : 1;
    const known = row.parts.filter((part) => part.figures[metric] !== null).toSorted((a, b) => (order.get(a.key) ?? 0) - (order.get(b.key) ?? 0));

    const parts =
        known.length > 0
            ? known.map((part): BarPart => ({
                  key: part.key,
                  provider: part.provider,
                  color: colors.get(part.key) ?? PROVIDER_COLORS[part.provider],
                  value: part.figures[metric]! * scale,
                  dimmed: cover !== null && cover.parts !== null && !cover.parts.has(part.key)
              }))
            : // An older host says what a project comes to, but not which provider or model it went to.
              [{ key: 'all', provider: null, color: 'var(--text-muted)', value: row.figures[metric] ?? 0, dimmed: false }];

    const partName = (part: (typeof known)[number]): string => (part.model === null ? PROVIDER_LABELS[part.provider] : nameOf(part.provider, part.model));
    const legend = known
        .filter((part) => part.figures[metric]! > 0)
        .map((part) => ({ key: part.key, name: partName(part), value: full(part.figures[metric]!) }));

    const bar = <Bar parts={parts} top={top} label={legend.length === 0 ? undefined : legend.map((part) => `${part.name} ${part.value}`).join(', ')} />;

    const menu = { name: look.name, folder: row.project.folder, actions, chart };
    const hasMenu = actions !== null || chart !== null;

    const line = (
        <div className={clsx(ROW, TALL, 'group has-data-[popup-open]:bg-surface-hover', cover?.dimmed && DIMMED)}>
            <span className="flex min-w-0 items-center gap-2">
                <span className="flex size-4 shrink-0 items-center justify-center">{look.mark}</span>
                <span className="min-w-0 truncate">{look.name}</span>
                {hasMenu && <ProjectMenuButton {...menu} />}
            </span>
            <span className="@max-md:hidden">
                {legend.length === 0 ? (
                    bar
                ) : (
                    <Tooltip
                        label={
                            <span className="flex flex-col gap-0.5">
                                {legend.map((part) => (
                                    <span key={part.key} className="flex items-center gap-1.5">
                                        <span className="size-2 shrink-0 rounded-xs" style={{ background: colors.get(part.key) }} />
                                        {part.name}
                                        <span className="ml-auto pl-4 tabular-nums">{part.value}</span>
                                    </span>
                                ))}
                            </span>
                        }
                    >
                        {bar}
                    </Tooltip>
                )}
            </span>
            <Facts figures={figures} metric={metric} total={share} />
        </div>
    );

    return hasMenu ? <ProjectContextMenu {...menu}>{line}</ProjectContextMenu> : <li>{line}</li>;
}

interface ProjectRowsProps extends RowsProps {
    actions?(project: UsageProject): ReactNode;
    /* Draws a project on its own in the chart; null where the chart has no projects. */
    onShow: ((key: string | null) => void) | null;
}

export function ProjectRows({ view, metric, filter, actions, onShow }: ProjectRowsProps) {
    const { t } = useTranslation('agent-usage');
    const tints = modelColors(view);
    const providers = byMetric(view.providers, 'cost').map((provider) => provider.key);
    const colors = new Map([...tints, ...providers.map((provider) => [provider, PROVIDER_COLORS[provider]] as const)]);

    const order = new Map(
        providers.flatMap((provider) => [provider, ...[...tints.keys()].filter((key) => key.startsWith(`${provider}\0`))]).map((key, index) => [key, index])
    );

    const rows = byMetric(view.projects, metric);

    return (
        <List label={t('tabs.projects')}>
            {[...rows.filter((row) => row.key !== NO_FOLDER), ...rows.filter((row) => row.key === NO_FOLDER)].map((row) => {
                const inProject = row.key !== NO_FOLDER;
                const shown = filter?.split === 'projects' && filter.members.length === 1 && filter.members[0] === row.key;

                return (
                    <ProjectLine
                        key={row.key}
                        row={row}
                        metric={metric}
                        filter={filter}
                        total={view.totals[metric]}
                        top={topOf(view.projects, metric)}
                        colors={colors}
                        order={order}
                        actions={(inProject ? actions?.(row.project) : null) ?? null}
                        chart={onShow === null || !inProject ? null : { shown, toggle: () => onShow(shown ? null : row.key) }}
                    />
                );
            })}
        </List>
    );
}

function PriceNote({ row }: { row: ModelRow }) {
    const { t } = useTranslation('agent-usage');
    const nameOf = useModelNames();

    if (row.priceBasis !== 'family' || row.pricedAs === null) {
        return null;
    }

    return (
        <Tooltip label={t('rows.pricedAs', { model: nameOf(row.provider, row.pricedAs) })}>
            <span className="shrink-0 text-text-muted">
                <Icon icon={Info} size={12} />
            </span>
        </Tooltip>
    );
}

export function ModelRows({ view, metric, filter }: RowsProps) {
    const { t } = useTranslation('agent-usage');
    const nameOf = useModelNames();
    const colors = modelColors(view);
    const top = topOf(view.models, metric);

    const dimmed = (row: ModelRow): boolean =>
        (filter?.split === 'models' && !filter.members.includes(row.key)) || (filter?.split === 'providers' && !filter.members.includes(row.provider));

    return (
        <List label={t('tabs.models')}>
            {byMetric(view.models, metric).map((row) => (
                <li key={row.key} className={clsx(ROW, TALL, dimmed(row) && DIMMED)}>
                    <span className="flex min-w-0 items-center gap-2">
                        <ChartLogo provider={row.provider} className="shrink-0" />
                        <span className="min-w-0 truncate">{nameOf(row.provider, row.model)}</span>
                        <PriceNote row={row} />
                        {/* Two providers can sell the same model; the logo alone says that to nobody who cannot see it. */}
                        {view.models.some((other) => other.model === row.model && other.key !== row.key) && (
                            <span className="min-w-0 truncate text-text-muted">{PROVIDER_LABELS[row.provider]}</span>
                        )}
                    </span>
                    <span className="@max-md:hidden">
                        <Bar
                            parts={[{ key: row.key, provider: row.provider, color: colors.get(row.key)!, value: row.figures[metric] ?? 0, dimmed: false }]}
                            top={top}
                        />
                    </span>
                    <Facts figures={row.figures} metric={metric} total={view.totals[metric]} />
                </li>
            ))}
        </List>
    );
}

interface ProviderLineProps {
    row: ProviderRow;
    metric: UsageMetric;
    dimmed: boolean;
    total: number | null;
    top: number;
    open: boolean;
    accounts: readonly UsageAccount[];
    plans: ReadonlyMap<string, string>;
    onToggle(): void;
}

function ProviderLine({ row, metric, dimmed, total, top, open, accounts, plans, onToggle }: ProviderLineProps) {
    const { t } = useTranslation('agent-usage');
    const several = row.accounts.length > 1;
    const scale = metric === 'sessions' ? sessionScale(row.accounts, row.figures.sessions) : 1;

    const split = byMetric(row.accounts, metric).map((account, index) => ({ account, color: accountTint(row.key, index) }));

    const parts = several
        ? split.map(({ account, color }): BarPart => ({
              key: account.key,
              provider: row.key,
              color,
              value: (account.figures[metric] ?? 0) * scale,
              dimmed: false
          }))
        : [{ key: row.key, provider: row.key, color: PROVIDER_COLORS[row.key], value: row.figures[metric] ?? 0, dimmed: false }];

    const cells = (
        <>
            <span className="flex min-w-0 items-center gap-2">
                <span className="grid size-4 shrink-0 place-items-center">
                    <ChartLogo provider={row.key} className={several ? 'group-hover:hidden group-focus-visible:hidden' : undefined} />
                    {several && (
                        <Icon
                            icon={ChevronRight}
                            size={14}
                            className={clsx('hidden text-text-muted group-hover:block group-focus-visible:block', open && 'rotate-90')}
                        />
                    )}
                </span>
                <span className="min-w-0 truncate">{PROVIDER_LABELS[row.key]}</span>
                {several && (
                    <span className="shrink-0 text-text-muted">
                        {t('rows.accounts', { count: row.accounts.length, value: formatNumber(row.accounts.length) })}
                    </span>
                )}
            </span>
            <span className="@max-md:hidden">
                <Bar parts={parts} top={top} />
            </span>
            <Facts figures={row.figures} metric={metric} total={total} />
        </>
    );

    if (!several) {
        return <li className={clsx(ROW, TALL, dimmed && DIMMED)}>{cells}</li>;
    }

    return (
        <li className={clsx('transition-opacity', dimmed && DIMMED)}>
            <button type="button" aria-expanded={open} className={clsx(ROW, TALL, 'group')} onClick={onToggle}>
                {cells}
            </button>
            {open && (
                <ul aria-label={PROVIDER_LABELS[row.key]} className="pb-1.5">
                    {split.map(({ account, color }) => {
                        const plan = plans.get(`${row.key}:${account.key}`);

                        return (
                            <li key={account.key} className={clsx(ROW, SHORT)}>
                                <span className="flex min-w-0 items-center gap-2 pl-6">
                                    <span className="size-2.5 shrink-0 rounded-xs" style={{ background: color }} />
                                    <span className="min-w-0 truncate">{accounts.find((each) => each.id === account.key)?.label ?? account.key}</span>
                                    {plan !== undefined && <span className="shrink-0 text-text-muted capitalize">{plan}</span>}
                                </span>
                                <span className="@max-md:hidden">
                                    <Bar
                                        parts={[{ key: account.key, provider: row.key, color, value: account.figures[metric] ?? 0, dimmed: false }]}
                                        top={top}
                                        thin
                                    />
                                </span>
                                <Facts figures={account.figures} metric={metric} total={row.figures[metric]} />
                            </li>
                        );
                    })}
                </ul>
            )}
        </li>
    );
}

interface ProviderRowsProps extends RowsProps {
    accounts: readonly UsageAccount[];
    groups: readonly LimitGroup[];
    open: ReadonlySet<UsageProvider>;
    onOpenChange(open: ReadonlySet<UsageProvider>): void;
}

export function ProviderRows({ view, metric, filter, accounts, groups, open, onOpenChange }: ProviderRowsProps) {
    const { t } = useTranslation('agent-usage');

    const plans = new Map(
        groups.flatMap((group) => group.accounts.flatMap((account) => (account.entry?.plan ? [[limitAccountKey(account), account.entry.plan] as const] : [])))
    );

    const toggle = (provider: UsageProvider): void => {
        const next = new Set(open);

        if (!next.delete(provider)) {
            next.add(provider);
        }

        onOpenChange(next);
    };

    return (
        <List label={t('tabs.providers')}>
            {byMetric(view.providers, metric).map((row) => (
                <ProviderLine
                    key={row.key}
                    row={row}
                    metric={metric}
                    dimmed={filter?.split === 'providers' && !filter.members.includes(row.key)}
                    total={view.totals[metric]}
                    top={topOf(view.providers, metric)}
                    open={open.has(row.key)}
                    accounts={accounts}
                    plans={plans}
                    onToggle={() => toggle(row.key)}
                />
            ))}
        </List>
    );
}
