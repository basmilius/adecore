import {
    evenPace,
    USAGE_PROVIDERS,
    type ProviderAccounts,
    type ProviderAccountStatus,
    type UsageLimitsProvider,
    type UsageLimitsSnapshot,
    type UsageProvider,
    type UsageWindow
} from '@adecore/agent-contracts';
import { formatAgo, formatClock, formatWeekdayClock, isSameDay } from '@adecore/ui/format';
import i18next from 'i18next';
import { currentWindow, limitsAccountId } from '../agents/account-limits';
import { accountName, accountsOfKind, accountStatusLine } from '../agents/accounts';
import { PROVIDER_LABELS } from './format';

const MINUTE = 60_000;

/* The host reads an account in use every five minutes, so older numbers missed a read. */
const OLD_AFTER_MS = 10 * MINUTE;

export interface LimitAccount {
    id: string;
    kind: UsageProvider;
    name: string;
    color: string | undefined;
    /* Null for an account the machine does not read, which is one that is not signed in. */
    entry: UsageLimitsProvider | null;
    /* Null for a machine from before accounts, and for an account the machine has not described yet. */
    status: ProviderAccountStatus | null;
}

export interface LimitGroup {
    kind: UsageProvider;
    accounts: LimitAccount[];
}

/*
 * The plan numbers per CLI, one row per account. The machine only reads an account that is signed in,
 * so an account that is on but signed out comes from the account list, where it can say why it has
 * no numbers. An account that is off is left out, also when an older machine still reads it.
 * A CLI the machine reads no plan of, or that is not installed there, has no group, whatever accounts it has.
 */
export function limitGroups(snapshot: UsageLimitsSnapshot, accounts: ProviderAccounts | null): LimitGroup[] {
    return USAGE_PROVIDERS.flatMap((kind) => {
        const entries = snapshot.providers.filter((entry) => entry.kind === kind && entry.unavailable?.reason !== 'not-installed');

        if (entries.length === 0) {
            return [];
        }

        const known = accountsOfKind(accounts, kind);

        const read = entries.flatMap((entry): LimitAccount[] => {
            const id = limitsAccountId(entry);
            const account = known.find((each) => each.id === id);

            if (account?.account.enabled === false) {
                return [];
            }

            return [
                {
                    id,
                    kind,
                    name: account === undefined ? (entry.account?.label ?? PROVIDER_LABELS[kind]) : accountName(account, PROVIDER_LABELS[kind]),
                    color: account === undefined ? entry.account?.color : account.account.color,
                    entry,
                    status: account?.status ?? null
                }
            ];
        });

        const unread = known
            .filter((account) => account.account.enabled !== false && !read.some((row) => row.id === account.id))
            .map((account): LimitAccount => ({
                id: account.id,
                kind,
                name: accountName(account, PROVIDER_LABELS[kind]),
                color: account.account.color,
                entry: null,
                status: account.status
            }));

        // In the person's order, as every other list of accounts; a read account the list does not know yet goes last.
        const place = (id: string): number => {
            const index = known.findIndex((account) => account.id === id);

            return index === -1 ? known.length : index;
        };

        const rows = [...read, ...unread].sort((a, b) => place(a.id) - place(b.id));

        return rows.length === 0 ? [] : [{ kind, accounts: rows }];
    });
}

/* Whether any CLI has more than one account, which is when the limits name the account of every row. */
export function hasSeveralAccounts(groups: readonly LimitGroup[]): boolean {
    return groups.some((group) => group.accounts.length > 1);
}

export function isSignedOut(account: LimitAccount): boolean {
    return account.status?.state === 'signed-out';
}

/* An account in a list across CLIs, where two CLIs may name an account alike. */
export function limitAccountKey(account: LimitAccount): string {
    return `${account.kind}:${account.id}`;
}

/* Whether an account's words are a problem to solve, rather than how the account simply is. */
export function noteIsWarning(account: LimitAccount): boolean {
    return isSignedOut(account) || account.entry?.unavailable?.reason === 'failed';
}

/* The windows a signed-in account with no numbers yet will have, as far as another account of its CLI shows them. */
export function emptyWindows(group: LimitGroup, account: LimitAccount): readonly UsageWindow[] {
    if (isSignedOut(account) || account.entry === null || account.entry.unavailable !== null || account.entry.windows.length > 0) {
        return [];
    }

    return group.accounts.find((other) => (other.entry?.windows.length ?? 0) > 0)?.entry?.windows ?? [];
}

/* The windows a folded account draws a ring for. Three fit; past that the ones nearest their limit. */
export function ringWindows(windows: readonly UsageWindow[]): readonly UsageWindow[] {
    if (windows.length <= 3) {
        return windows;
    }

    const fullest = [...windows].sort((a, b) => b.used - a.used).slice(0, 3);

    return windows.filter((window) => fullest.includes(window));
}

export type UsageLevel = 'spent' | 'low' | 'ok';

/* Decides the color of a window's use wherever it is drawn: red where it is nearly spent, amber where it is worth knowing. */
export function usageLevel(used: number): UsageLevel {
    return used >= 0.9 ? 'spent' : used >= 0.7 ? 'low' : 'ok';
}

/* Room to spare is not news, so it takes the text color. */
export const TEXT_TONES: Record<UsageLevel, string> = { spent: 'text-status-error', low: 'text-status-needs-you', ok: 'text-text' };

/* When a window resets, by the clock today and with the weekday on another day. */
export function resetAtLabel(resetsAt: number, now: number): string {
    return isSameDay(resetsAt, now) ? formatClock(resetsAt) : formatWeekdayClock(resetsAt);
}

/* The windows that hold an account back, as they stand now; none after a failed read, whose numbers are old. */
function runningWindows({ entry }: LimitAccount, now: number): readonly UsageWindow[] {
    return entry === null || entry.unavailable !== null ? [] : entry.windows.map((window) => currentWindow(window, now));
}

/* How many accounts have a window that is nearly spent. */
export function spentAccounts(groups: readonly LimitGroup[], now: number): number {
    return groups.flatMap((group) => group.accounts).filter((account) => runningWindows(account, now).some((window) => usageLevel(window.used) === 'spent'))
        .length;
}

/* The window nearest its limit across every account, once it is worth knowing; null while there is room everywhere. */
export function fullestWindow(groups: readonly LimitGroup[], now: number): { name: string; window: UsageWindow } | null {
    const [fullest] = groups
        .flatMap((group) =>
            group.accounts.flatMap((account) =>
                runningWindows(account, now).map((window) => ({
                    name: group.accounts.length > 1 ? account.name : PROVIDER_LABELS[group.kind],
                    window
                }))
            )
        )
        .sort((a, b) => b.window.used - a.window.used);

    return fullest === undefined || usageLevel(fullest.window.used) === 'ok' ? null : fullest;
}

/* Whether any account has a plan to speak of; one on an API key has none, and never will. */
export function hasPlans(groups: readonly LimitGroup[]): boolean {
    return groups.some((group) => group.accounts.some((account) => account.entry?.unavailable?.reason !== 'no-subscription'));
}

/* The bar as words for whoever cannot see the mark: how much is used and how that stands against an even pace. */
export function paceText(window: UsageWindow, now: number): string {
    const percent = Math.round(window.used * 100);
    const pace = evenPace(window, now);

    return pace === null
        ? i18next.t('agent-usage:limits.used', { percent })
        : i18next.t(`agent-usage:limits.pace.${pace.standing}`, { percent, pace: pace.percent });
}

export function checkedAge(entry: UsageLimitsProvider, now: number): number | null {
    if (!Number.isFinite(entry.checkedAt) || entry.checkedAt <= 0 || entry.checkedAt > now + MINUTE) {
        return null;
    }

    return Math.max(0, now - entry.checkedAt);
}

/* Whether the numbers may no longer be right, since nobody read them for a while. */
export function isOld(entry: UsageLimitsProvider, now: number): boolean {
    return (checkedAge(entry, now) ?? 0) >= OLD_AFTER_MS;
}

/* The age of numbers that may no longer be right, in words; null while they are recent. */
export function oldAge(entry: UsageLimitsProvider, now: number): string | null {
    const age = checkedAge(entry, now);

    return age !== null && isOld(entry, now) ? formatAgo(age) : null;
}

/* The numbers are from before a read that failed. */
export function isLastKnown(entry: UsageLimitsProvider | null): boolean {
    return entry?.unavailable?.reason === 'failed' && entry.windows.length > 0;
}

export function showsWindows(entry: UsageLimitsProvider | null): boolean {
    return entry !== null && entry.windows.length > 0 && (entry.unavailable === null || isLastKnown(entry));
}

/* A snapshot kept after the host did not answer: every entry reads as one whose own read failed. */
export function keptLimits(limits: UsageLimitsSnapshot, failed: boolean): UsageLimitsSnapshot {
    return failed
        ? { providers: limits.providers.map((entry) => ({ ...entry, unavailable: entry.unavailable ?? { reason: 'failed', message: null } })) }
        : limits;
}

/* When the numbers came in and from where: a read of the machine's own, or a turn that reported them. Null before the first read. */
export function checkedLabel(entry: UsageLimitsProvider, now: number): string | null {
    const past = checkedAge(entry, now);

    if (past === null) {
        return null;
    }

    const when = formatAgo(past);

    return entry.source === 'event' ? i18next.t('agent-usage:limits.checked.fromTurn', { when }) : when;
}

/* What the numbers beside a failed read are, and how old. */
export function lastKnownLabel(entry: UsageLimitsProvider, now: number): string {
    const age = checkedAge(entry, now);

    return age === null ? `${i18next.t('agent-usage:limits.lastKnown')}.` : i18next.t('agent-usage:limits.lastKnownWhen', { when: formatAgo(age) });
}

export function explain(provider: UsageLimitsProvider): string | null {
    if (provider.unavailable === null) {
        return provider.windows.length === 0 ? i18next.t('agent-usage:limits.none') : null;
    }

    if (provider.unavailable.reason === 'not-installed') {
        return i18next.t('agent-usage:limits.notInstalled');
    }

    if (provider.unavailable.reason === 'no-subscription') {
        // A provider that knows why it has no plan says so; the rest are accounts on an API key.
        return provider.unavailable.message ?? i18next.t('agent-usage:limits.noSubscription');
    }

    return i18next.t('agent-usage:limits.unreachable');
}

/* The explanation for an account, including a failed read beside retained bars. An account the machine does not read says what its login is doing. */
export function accountNote(account: LimitAccount): string | null {
    return account.entry === null ? accountStatusLine(account.status, true).text : explain(account.entry);
}
