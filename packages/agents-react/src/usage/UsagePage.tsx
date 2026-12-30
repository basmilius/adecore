import { USAGE_PROVIDERS, type UsageAccount, type UsageProject, type UsageSummaryResult } from '@adecore/agent-contracts';
import { Button, CloseButton, Dialog, EmptyState, FormError, IconButton, ScrollArea, Segmented, Select, Skeleton } from '@adecore/ui';
import { formatClock, formatDay, formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import { ChartNoAxesColumn, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AccountDot } from '../agents/AccountDot';
import { useChatHost } from '../host/host';
import { useChatScope } from '../scope';
import { useProviders } from '../state/providers';
import { askedKey, knownSummary, previousPayload, summaryPayload, USAGE_PERIODS, useUsage, useUsageStore, type UsagePeriod } from '../state/usage';
import { whenOpen, type ChatTransport } from '../transport';
import { formatRateDate, PROVIDER_LABELS } from './format';
import { useAnswering, useUsageLimits } from './limits';
import { useLimitsRefresh } from './limits-refresh';
import { deriveUsage, periodTotals, type Figures } from './summary';
import { UsageReport, type ReportChoices } from './UsageReport';

/* The picker's value for every account, which no account id can be: an id starts with a letter. */
const ALL_ACCOUNTS = '*';

/* Over the whole popup rather than the body under the header, so an empty state stands in the middle of the dialog. */
const DIALOG_CENTER = 'pointer-events-none absolute inset-0';

/*
 * Which agent CLIs the host has, under an empty usage page: no usage is what a host without any
 * agent looks like too, and the way to fix that is the agent settings.
 */
function HostAgents() {
    const host = useChatHost();
    const { t } = useTranslation('agent-usage');
    const { providers, loaded } = useProviders((row) => row);
    const installed = providers.filter((provider) => provider.installed);

    if (!loaded) {
        return null;
    }

    return (
        <div className="flex flex-col items-center gap-2">
            <p className="text-xs text-text-muted">
                {installed.length === 0 ? t('agents.none') : t('agents.installed', { list: installed.map((provider) => provider.name).join(', ') })}
            </p>
            <Button size="sm" variant="secondary" onClick={() => host.openSettings('agents')}>
                {t('agents.settings')}
            </Button>
        </div>
    );
}

/* The question each host was asked last. Outside the page, since a page that closes leaves its request for the next one to meet. */
const lastAsked = new Map<string, string>();

/*
 * Keeps the answer under the key of the question it answers, and tells the host to keep scanning while
 * the page is here. Answers can cross, so one to a question before the last, or its failure, is
 * dropped.
 */
function useSummary(scopeId: string, transport: ChatTransport, period: UsagePeriod, account: string | null): () => void {
    useEffect(() => {
        // A host knows its followers per link, so every connection has to be told again, on a reconnect and on a move to another host.
        const off = whenOpen(transport, () => void transport.request('usage.subscribe', {}).catch(() => undefined));

        return () => {
            off();
            void transport.request('usage.unsubscribe', {}).catch(() => undefined);
        };
    }, [transport]);

    const load = useCallback((): void => {
        const payload = summaryPayload(period, account);
        const asked = askedKey(payload);
        lastAsked.set(scopeId, asked);
        useUsageStore.getState().setLoading(scopeId, true);

        transport
            .request('usage.summary', payload)
            .then((summary) => {
                if (lastAsked.get(scopeId) === asked) {
                    useUsageStore.getState().receive(scopeId, asked, summary);
                }
            })
            .catch(() => {
                if (lastAsked.get(scopeId) === asked) {
                    useUsageStore.getState().fail(scopeId);
                }
            });
    }, [transport, scopeId, period, account]);

    useEffect(() => {
        // Until the other host answers there is nothing to ask, and what is on screen is the host that left.
        const offStatus = whenOpen(transport, load);
        // A scan that found something is the sign to ask again; nothing else changes the numbers.
        const offChanged = transport.on('usage.changed', load);

        return () => {
            offChanged();
            offStatus();
        };
    }, [transport, load]);

    return load;
}

/*
 * What the days right before the shown ones came to, asked once those are in, so the page never waits
 * for it. Null until it is known, for today, and on a host that does not answer.
 */
function useBefore(transport: ChatTransport, period: UsagePeriod, account: string | null, shown: UsageSummaryResult | null): Figures | null {
    const [read, setRead] = useState<{ asked: string; figures: Figures } | null>(null);
    const payload = previousPayload(summaryPayload(period, account));
    const asked = payload === null ? null : askedKey(payload);

    useEffect(() => {
        const question = previousPayload(summaryPayload(period, account));

        if (question === null || shown === null) {
            return;
        }

        let current = true;
        const key = askedKey(question);

        transport
            .request('usage.summary', question)
            .then((summary) => {
                if (current) {
                    setRead({ asked: key, figures: periodTotals(knownSummary(summary)) });
                }
            })
            .catch(() => {
                if (current) {
                    setRead(null);
                }
            });

        return () => {
            current = false;
        };
    }, [transport, period, account, shown]);

    return read !== null && read.asked === asked ? read.figures : null;
}

/* `shown` says whether numbers stand above it; without them a failure is told in their place. */
function Provenance({ shown }: { shown: boolean }) {
    const { t } = useTranslation('agent-usage');
    const summary = useUsage((s) => s.summary);
    const currency = useUsage((s) => s.currency);
    const failed = useUsage((s) => s.failed);

    if (failed) {
        return shown ? <FormError className="mt-auto px-6 pt-2 pb-5 text-center">{t('provenance.failed')}</FormError> : null;
    }

    if (summary === null) {
        return null;
    }

    const prices =
        summary.pricing.fetchedAt === null ? t('provenance.bundledPrices') : t('provenance.fetchedPrices', { date: formatDay(summary.pricing.fetchedAt) });

    // The rate is named only when it is being used, so a page in dollars says nothing about euros.
    const rate =
        currency === 'USD' || summary.rate === null ? null : t('provenance.rate', { currency: summary.rate.currency, date: formatRateDate(summary.rate.date) });

    return (
        <p className="mt-auto px-6 pt-2 pb-5 text-center text-xs text-text-muted">
            {t('provenance.scanned', { count: summary.scan.files, time: formatClock(summary.scan.at), files: formatNumber(summary.scan.files) })} · {prices}
            {rate !== null && ` · ${rate}`}
        </p>
    );
}

function LoadingBody() {
    return (
        <>
            <div className="flex shrink-0 flex-col gap-4 border-b border-border bg-surface px-6 pt-2 pb-4 max-[960px]:px-4">
                <div className="flex flex-wrap items-end justify-between gap-6">
                    <div className="flex flex-col gap-2">
                        <Skeleton className="w-56" />
                        <Skeleton className="h-10 w-44" />
                    </div>
                    <Skeleton className="h-14 w-full max-w-110 rounded-lg" />
                </div>
                <Skeleton className="h-78 w-full" />
            </div>
            <div className="flex flex-col gap-4 px-6 pt-6 pb-6 max-[960px]:px-4">
                {[0, 1, 2, 3].map((row) => (
                    <Skeleton key={row} className="h-4 w-full" />
                ))}
            </div>
        </>
    );
}

/*
 * Every account of the host, once a CLI has more than one: picking one narrows the page to what that
 * account spent. The chart keeps its split per CLI, since an account's color is a dot and not a series.
 * It stays while one is picked, whatever the list came down to, as the way back to every account.
 */
function AccountPicker({ accounts, value, onChange }: { accounts: readonly UsageAccount[]; value: string | null; onChange(account: string | null): void }) {
    const { t } = useTranslation('agent-usage');

    if (value === null && !USAGE_PROVIDERS.some((kind) => accounts.filter((account) => account.kind === kind).length > 1)) {
        return null;
    }

    const isListed = value === null || accounts.some((account) => account.id === value);

    return (
        <Select
            value={value ?? ALL_ACCOUNTS}
            items={[
                { value: ALL_ACCOUNTS, label: t('dialog.accounts.all') },
                ...accounts.map((account) => ({
                    value: account.id,
                    label: account.label,
                    icon: <AccountDot color={account.color} />,
                    description: account.label === PROVIDER_LABELS[account.kind] ? undefined : PROVIDER_LABELS[account.kind]
                })),
                // The menu drops a picked item that leaves its list while it is on screen. One the host no longer lists goes by its id.
                ...(isListed ? [] : [{ value, label: value }])
            ]}
            onValueChange={(id) => onChange(id === ALL_ACCOUNTS ? null : id)}
            label={t('dialog.accounts.label')}
            align="end"
        />
    );
}

interface UsagePageProps {
    /* Drawn first among the controls of the header, such as a picker of the host these numbers are of. */
    pickers?: ReactNode;
    /* A line over the numbers about the host itself, such as that it does not answer; `stale` is true while older numbers stand under it. */
    notice?(stale: boolean): ReactNode;
    /* Splits the usage per project too, for an app whose chats run in folders a person knows. */
    projects?: boolean;
    /* What a project can do in the app: the `Menu.Item`s of the menu on its row, or null for none. Work outside any folder is never asked for. */
    projectActions?(project: UsageProject): ReactNode;
}

const NO_CHOICES: ReportChoices = { tab: null, split: null, pinned: null, open: new Set() };

/*
 * What the CLIs of one host cost and how much of their plans is left: the host of the scope this is
 * rendered in. It is the body of a dialog (`UsageDialog`); the page remounts per host, so nothing of
 * one outlives a switch to another.
 */
export function UsagePage({ pickers, notice, projects = false, projectActions }: UsagePageProps) {
    const { t } = useTranslation('agent-usage');
    const scope = useChatScope();
    const period = useUsage((s) => s.period);
    const summary = useUsage((s) => s.summary);
    const asked = useUsage((s) => s.asked);
    const loading = useUsage((s) => s.loading);
    const failed = useUsage((s) => s.failed);
    // Per host, since account ids are a host's own.
    const [account, setAccount] = useState<string | null>(null);
    // Held here, so another period comes up on the tab and the split that were picked.
    const [choices, setChoices] = useState<ReportChoices>(NO_CHOICES);
    const reload = useSummary(scope.id, scope.transport, period, account);
    const answering = useAnswering(scope.transport);
    const limits = useUsageLimits();
    const limitsRefresh = useLimitsRefresh();

    const shown = summary !== null && asked === askedKey(summaryPayload(period, account)) ? summary : null;
    const before = useBefore(scope.transport, period, account, shown);
    const noRoots = shown !== null && shown.roots.every((root) => root.status === 'missing');
    const waiting = shown === null && answering && (loading || !failed);
    const reported = shown !== null && !noRoots;

    const refresh = (): void => {
        reload();

        // The scan reads what was used; what is left of a plan is a question to the CLIs, asked only by whoever is looking at it.
        if (choices.tab === 'limits') {
            void limitsRefresh.read();
        }
    };

    return (
        <div className="flex min-h-0 grow flex-col">
            <header
                className={clsx(
                    'flex shrink-0 flex-wrap items-center gap-3 py-3 pr-3 pl-6 max-[960px]:pl-4',
                    // One plane with the figures and the chart under it.
                    reported || waiting ? 'bg-surface' : 'border-b border-border'
                )}
            >
                <Dialog.Title>{t('dialog.title')}</Dialog.Title>
                <div className="ml-auto flex flex-wrap items-center gap-2">
                    {pickers}
                    <AccountPicker accounts={summary?.accounts ?? []} value={account} onChange={setAccount} />
                    <Segmented
                        value={period}
                        options={USAGE_PERIODS.map((entry) => ({ id: entry.id, label: t(`dialog.periods.${entry.id}`) }))}
                        onValueChange={(id) => useUsageStore.getState().setPeriod(id)}
                        label={t('dialog.period')}
                    />
                    <IconButton
                        icon={RefreshCw}
                        label={t('dialog.rescan')}
                        busy={loading || limitsRefresh.busy}
                        onClick={refresh}
                        disabled={loading || limitsRefresh.busy || !answering}
                    />
                    <CloseButton label={t('dialog.close')} dialog />
                </div>
            </header>
            <ScrollArea className="grow" viewportClassName="flex flex-col">
                <div className={clsx('px-6 pt-1 pb-3 empty:hidden max-[960px]:px-4', (reported || waiting) && 'bg-surface')}>{notice?.(shown !== null)}</div>
                {noRoots && (
                    <EmptyState className={DIALOG_CENTER} icon={ChartNoAxesColumn} action={<HostAgents />}>
                        {t('empty.noTranscripts')}
                    </EmptyState>
                )}
                {/* The skeleton is the wait for an answer; without a link, or once it failed, there is no answer on the way. */}
                {waiting && <LoadingBody />}
                {shown === null && answering && !loading && failed && (
                    <EmptyState className={DIALOG_CENTER} icon={ChartNoAxesColumn}>
                        {t('empty.failed')}
                    </EmptyState>
                )}
                {shown === null && !answering && (
                    <EmptyState className={DIALOG_CENTER} icon={ChartNoAxesColumn} action={<HostAgents />}>
                        {t('empty.noUsage')}
                    </EmptyState>
                )}
                {reported && (
                    <UsageReport
                        summary={shown}
                        view={deriveUsage(shown)}
                        before={before}
                        limits={limits}
                        limitsFailed={limitsRefresh.failed}
                        projects={projects}
                        projectActions={projectActions}
                        choices={choices}
                        onChoose={(change) => setChoices((current) => ({ ...current, ...change }))}
                    />
                )}
                {/* Last in a column that fills the dialog, so it sits at the bottom even under a short page. */}
                <Provenance shown={shown !== null} />
            </ScrollArea>
        </div>
    );
}
