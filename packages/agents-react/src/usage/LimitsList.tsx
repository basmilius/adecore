import { evenPace, type PaceStanding, type UsageLimitsSnapshot, type UsageWindow } from '@adecore/agent-contracts';
import { Icon, Tooltip } from '@adecore/ui';
import { formatCountdown, formatPercent } from '@adecore/ui/format';
import clsx from 'clsx';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { currentWindow, lastKnownWindow, limitsAccountId } from '../agents/account-limits';
import { accountColor } from '../agents/accounts';
import { ProviderLogo } from '../agents/ProviderLogo';
import { useChatHost } from '../host/host';
import { ChartLogo } from './ChartLogo';
import { PROVIDER_COLORS, PROVIDER_LABELS } from './format';
import {
    accountNote,
    emptyWindows,
    explain,
    isLastKnown,
    isSignedOut,
    limitAccountKey,
    noteIsWarning,
    paceText,
    resetAtLabel,
    showsWindows,
    TEXT_TONES,
    usageLevel,
    type LimitAccount,
    type LimitGroup,
    type UsageLevel
} from './limit-groups';
import { LimitProvenance } from './LimitProvenance';
import { OldAge } from './OldAge';
import { WindowRings } from './WindowRings';

// Room to spare is not news, so it takes the text color.
const FILL_TONES: Record<UsageLevel, string> = { spent: 'bg-status-error', low: 'bg-status-needs-you', ok: 'bg-text' };

function resetInLabel(resetsAt: number, now: number): string | null {
    return resetsAt <= now ? null : formatCountdown(resetsAt - now);
}

const PACE_LINES: Record<PaceStanding, string> = {
    ahead: 'limits.faster',
    behind: 'limits.slower',
    even: 'limits.even'
};

interface WindowBarProps {
    window: UsageWindow;
    now: number;
    compact: boolean;

    /* The window is from before a read that failed, so it keeps the use it was read at past its reset. */
    lastKnown?: boolean;
}

export function WindowBar({ window: read, now, compact, lastKnown = false }: WindowBarProps) {
    const { t } = useTranslation('agent-usage');
    const window = lastKnown ? lastKnownWindow(read, now) : currentWindow(read, now);
    const percent = Math.round(window.used * 100);
    // The bar fills as the quota is spent, so the mark beside it is how much of the window has run.
    const pace = evenPace(window, now);
    const mark = pace?.percent ?? null;
    const resetsAt = window.resetsAt === null ? null : resetAtLabel(window.resetsAt, now);
    const resetsIn = window.resetsAt === null ? null : resetInLabel(window.resetsAt, now);

    const bar = (
        <div
            role="progressbar"
            aria-label={t('limits.bar', { window: window.label, percent })}
            aria-valuenow={percent}
            aria-valuetext={paceText(window, now)}
            aria-valuemin={0}
            aria-valuemax={100}
            className={clsx('relative cursor-default', compact ? 'h-4' : 'h-6')}
        >
            <div className={clsx('absolute inset-x-0 rounded-full bg-track', compact ? 'inset-y-1' : 'inset-y-1.5')} />
            <div
                className={clsx('absolute left-0 rounded-full', compact ? 'inset-y-1' : 'inset-y-1.5', FILL_TONES[usageLevel(window.used)])}
                style={{ width: `${Math.min(100, percent)}%` }}
            />
            {/* Past the mark is spending faster than the window gives back, short of it slower. */}
            {mark !== null && (
                // Inside the fill the line has to be cut out of it, outside it drawn on the track.
                <span
                    aria-hidden
                    className={clsx('absolute inset-y-0.5 w-px -translate-x-1/2', mark <= percent ? 'bg-surface' : 'bg-text-muted')}
                    style={{ left: `${mark}%` }}
                />
            )}
        </div>
    );

    return (
        <div className="flex flex-col gap-1">
            <div className="flex items-baseline gap-2 text-xs">
                <span className="text-text">{window.label}</span>
                <span className="ml-auto tabular-nums text-text-muted">{t('limits.used', { percent })}</span>
            </div>
            {compact ? (
                bar
            ) : (
                <Tooltip
                    label={
                        <span className="flex flex-col gap-0.5">
                            <span>
                                {t('limits.used', { percent })}
                                {mark !== null && ` · ${t('limits.windowPassed', { percent: mark })}`}
                            </span>
                            {pace !== null && <span className="text-text-muted">{t(PACE_LINES[pace.standing])}</span>}
                        </span>
                    }
                >
                    {bar}
                </Tooltip>
            )}
            {/* Under the bar: a weekday and a countdown are too long to share the label's line. */}
            {resetsAt !== null && (
                <p className="text-xs whitespace-nowrap text-text-faint">
                    {t('limits.resets', { at: resetsAt })}
                    {resetsIn !== null && ` · ${resetsIn}`}
                </p>
            )}
        </div>
    );
}

interface LimitsListProps {
    limits: UsageLimitsSnapshot;
    now: number;
    /* Shorter bars, and no tooltip of their own, what a list that is itself a hover card needs. */
    compact?: boolean;
}

/* Every provider with what its plan has left. */
export function LimitsList({ limits, now, compact = false }: LimitsListProps) {
    return (
        <div className={clsx('flex flex-col', compact ? 'gap-4' : 'gap-6')}>
            {limits.providers.map((provider) => {
                const note = explain(provider);

                return (
                    <div key={limitsAccountId(provider)} className="flex flex-col gap-2">
                        <p className="flex items-center gap-2 text-xs font-medium">
                            <ChartLogo provider={provider.kind} />
                            {PROVIDER_LABELS[provider.kind]}
                            {provider.plan !== null && <span className="text-text-muted capitalize">· {provider.plan}</span>}
                        </p>
                        <LimitProvenance entry={provider} now={now} />
                        {note !== null && <p className="text-xs text-text-muted">{note}</p>}
                        {showsWindows(provider) && (
                            <div className={clsx('flex flex-col', compact ? 'gap-3' : 'gap-4')}>
                                {provider.windows.map((window) => (
                                    <WindowBar key={window.id} window={window} now={now} compact={compact} lastKnown={isLastKnown(provider)} />
                                ))}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

/* A thin bar with the elapsed mark. `cut` is the ground under it, in which the mark is cut out of the fill; past the fill it is drawn on the track. */
export function WindowTrack({ window, now, cut }: { window: UsageWindow; now: number; cut: string }) {
    const { t } = useTranslation('agent-usage');
    const percent = Math.round(window.used * 100);
    const mark = evenPace(window, now)?.percent ?? null;

    return (
        <div
            role="progressbar"
            aria-label={t('limits.bar', { window: window.label, percent })}
            aria-valuenow={percent}
            aria-valuetext={paceText(window, now)}
            aria-valuemin={0}
            aria-valuemax={100}
            className="relative h-1.5 rounded-full bg-track"
        >
            <div
                className={clsx('absolute inset-y-0 left-0 rounded-full', FILL_TONES[usageLevel(window.used)])}
                style={{ width: `${Math.min(100, percent)}%` }}
            />
            {mark !== null && (
                <span
                    aria-hidden
                    className={clsx('absolute -inset-y-0.5 w-px -translate-x-1/2', mark <= percent ? cut : 'bg-text-muted')}
                    style={{ left: `${mark}%` }}
                />
            )}
        </div>
    );
}

/* One window in a card: its name over the bar, and what is used and when it resets at the end of that line. */
export function WindowMeter({ window: read, now, lastKnown = false }: { window: UsageWindow; now: number; lastKnown?: boolean }) {
    const { t } = useTranslation('agent-usage');
    const window = lastKnown ? lastKnownWindow(read, now) : currentWindow(read, now);
    const percent = Math.round(window.used * 100);
    const pace = evenPace(window, now);
    const resetsIn = window.resetsAt === null ? null : resetInLabel(window.resetsAt, now);

    return (
        <Tooltip
            label={
                <span className="flex flex-col gap-0.5">
                    <span>
                        {t('limits.used', { percent })}
                        {pace !== null && ` · ${t('limits.windowPassed', { percent: pace.percent })}`}
                    </span>
                    {pace !== null && <span className="text-text-muted">{t(PACE_LINES[pace.standing])}</span>}
                    {window.resetsAt !== null && <span className="text-text-muted">{t('limits.resets', { at: resetAtLabel(window.resetsAt, now) })}</span>}
                </span>
            }
        >
            <div className="flex cursor-default flex-col gap-1.5 text-xs">
                <div className="flex items-baseline gap-2">
                    <span className="min-w-0 truncate">{window.label}</span>
                    <span className="ml-auto whitespace-nowrap text-text-muted tabular-nums">
                        <span className={TEXT_TONES[usageLevel(window.used)]}>{formatPercent(percent)}</span>
                        {resetsIn !== null && ` · ${resetsIn}`}
                    </span>
                </div>
                <WindowTrack window={window} now={now} cut="bg-surface" />
            </div>
        </Tooltip>
    );
}

const WINDOW_LINE = 'grid grid-cols-[104px_minmax(0,1fr)_34px_50px] items-center gap-x-2';

/* One window on one line. The columns are fixed, so the bars of every account line up, unless `className` sets others. */
export function WindowLine({
    window: read,
    now,
    lastKnown = false,
    className = WINDOW_LINE
}: {
    window: UsageWindow;
    now: number;
    lastKnown?: boolean;
    className?: string;
}) {
    const { t } = useTranslation('agent-usage');
    const window = lastKnown ? lastKnownWindow(read, now) : currentWindow(read, now);
    const percent = Math.round(window.used * 100);
    const resetsIn = window.resetsAt === null ? null : resetInLabel(window.resetsAt, now);

    return (
        <div className={className}>
            <span className="truncate text-text-muted">{window.label}</span>
            <WindowTrack window={window} now={now} cut="bg-surface-raised" />
            {/* The bar already says the percent, and a bare countdown does not say what it counts to. */}
            <span aria-hidden className={clsx('text-right tabular-nums', TEXT_TONES[usageLevel(window.used)])}>
                {formatPercent(percent)}
            </span>
            <span className="relative text-right whitespace-nowrap text-text-faint tabular-nums">
                <span aria-hidden>{resetsIn ?? '-'}</span>
                {resetsIn !== null && <span className="sr-only">{t('limits.resetsIn', { time: resetsIn })}</span>}
            </span>
        </div>
    );
}

function EmptyWindowLine({ label }: { label: string }) {
    return (
        <div className={WINDOW_LINE}>
            <span className="truncate text-text-muted">{label}</span>
            <div className="h-1.5 rounded-full bg-track" />
            <span className="text-right text-text-faint">-</span>
            <span className="text-right text-text-faint">-</span>
        </div>
    );
}

function AccountLogo({ account, className }: { account: LimitAccount; className?: string }) {
    const { accents } = useChatHost();

    return (
        <span className={className} style={{ color: accountColor(account.color, accents.all) ?? PROVIDER_COLORS[account.kind] }}>
            <ProviderLogo provider={account.kind} />
        </span>
    );
}

interface AccountRowProps {
    group: LimitGroup;
    account: LimitAccount;
    now: number;
    folded: boolean;
    onToggle: () => void;
}

function AccountRow({ group, account, now, folded, onToggle }: AccountRowProps) {
    const { t } = useTranslation('agent-usage');
    const empty = emptyWindows(group, account);
    const note = isSignedOut(account) ? t('limits.signedOut') : accountNote(account);

    const retained = showsWindows(account.entry);

    if (note !== null && empty.length === 0 && !retained) {
        return (
            <p className="flex min-h-7 min-w-0 items-center gap-2 px-1.5">
                <AccountLogo account={account} className="grid size-3.5 shrink-0" />
                <span className="max-w-1/2 shrink-0 truncate font-medium">{account.name}</span>
                <span className={clsx('ml-auto min-w-0 text-right', noteIsWarning(account) ? 'text-status-needs-you' : 'text-text-faint')}>{note}</span>
            </p>
        );
    }

    const windows = empty.length > 0 ? empty : (account.entry?.windows ?? []);

    return (
        <div className="flex flex-col">
            <button
                type="button"
                aria-expanded={!folded}
                className="group flex min-h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left hover:bg-surface-hover focus-visible:bg-surface-hover"
                onClick={onToggle}
            >
                <span className="grid size-3.5 shrink-0">
                    <AccountLogo account={account} className="grid group-hover:hidden group-focus-visible:hidden" />
                    <Icon
                        icon={ChevronRight}
                        size={14}
                        className={clsx('hidden text-text-muted group-hover:block group-focus-visible:block', !folded && 'rotate-90')}
                    />
                </span>
                <span className="min-w-0 truncate font-medium">{account.name}</span>
                {account.entry?.plan && <span className="shrink-0 text-text-muted capitalize">{account.entry.plan}</span>}
                {folded &&
                    (retained && note !== null ? (
                        <span className="ml-auto shrink-0 text-xs text-status-needs-you">{t('limits.lastKnown')}</span>
                    ) : (
                        <span className="ml-auto flex shrink-0 items-center gap-2">
                            {account.entry !== null && empty.length === 0 && <OldAge entry={account.entry} now={now} />}
                            <WindowRings windows={windows.map((window) => currentWindow(window, now))} empty={empty.length > 0} />
                        </span>
                    ))}
            </button>
            {!folded && (
                <div className="flex flex-col gap-0.75 pt-0.5 pr-1.5 pb-2 pl-7">
                    {retained && account.entry !== null && <LimitProvenance entry={account.entry} now={now} />}
                    {retained && note !== null && <p className="text-xs text-status-needs-you">{note}</p>}
                    {empty.length > 0
                        ? empty.map((window) => <EmptyWindowLine key={window.id} label={window.label} />)
                        : windows.map((window) => <WindowLine key={window.id} window={window} now={now} lastKnown={isLastKnown(account.entry)} />)}
                </div>
            )}
        </div>
    );
}

interface AccountLimitsListProps {
    groups: readonly LimitGroup[];
    now: number;
    /* The accounts folded to their row, by `limitAccountKey`; held by the caller, so they stay folded when the list is drawn again. */
    folded: ReadonlySet<string>;
    onFoldedChange: (folded: ReadonlySet<string>) => void;
}

/* A flat list of accounts for a hover card, whichever CLI they belong to; the logo says which. */
export function AccountLimitsList({ groups, now, folded, onFoldedChange }: AccountLimitsListProps) {
    const toggle = (key: string) => {
        const next = new Set(folded);

        if (!next.delete(key)) {
            next.add(key);
        }

        onFoldedChange(next);
    };

    return (
        <div className="flex flex-col gap-0.5 text-xs">
            {groups.flatMap((group) =>
                group.accounts.map((account) => {
                    const key = limitAccountKey(account);

                    return <AccountRow key={key} group={group} account={account} now={now} folded={folded.has(key)} onToggle={() => toggle(key)} />;
                })
            )}
        </div>
    );
}
