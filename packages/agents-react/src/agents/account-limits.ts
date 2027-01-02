import type { AgentKind, ProviderAccounts, UsageLimitsProvider, UsageLimitsSnapshot, UsageWindow } from '@adecore/agent-contracts';
import { accountsOfKind, type AccountEntry } from './accounts';

/* The account a plan entry is of; an entry from a machine before accounts is its CLI's default account. */
export function limitsAccountId(entry: UsageLimitsProvider): string {
    return entry.account?.id ?? entry.kind;
}

export function limitsOfAccount(snapshot: UsageLimitsSnapshot | null, id: string): UsageLimitsProvider | null {
    return snapshot?.providers.find((entry) => limitsAccountId(entry) === id) ?? null;
}

/* A window that has reset since it was read is empty again, and when it resets next is not known until the next read. */
export function currentWindow(window: UsageWindow, now: number): UsageWindow {
    return window.resetsAt === null || window.resetsAt > now ? window : { ...window, used: 0, resetsAt: null };
}

/* A window as it was last read. A reset time that has passed is left out, and the pace with it. */
export function lastKnownWindow(window: UsageWindow, now: number): UsageWindow {
    return window.resetsAt === null || window.resetsAt > now ? window : { ...window, resetsAt: null };
}

/* The numbers were read, and no window of the plan is spent. An account never read has no known room. */
function hasRoom(entry: UsageLimitsProvider | null, now: number): entry is UsageLimitsProvider {
    return (
        entry !== null &&
        entry.checkedAt > 0 &&
        entry.unavailable === null &&
        entry.windows.length > 0 &&
        entry.windows.every((window) => currentWindow(window, now).used < 1)
    );
}

/* What a turn of this account would run into first: its session window, else its fullest one. */
function pressure(entry: UsageLimitsProvider, now: number): number {
    const windows = entry.windows.map((window) => currentWindow(window, now));

    return windows.find((window) => window.kind === 'session')?.used ?? Math.max(...windows.map((window) => window.used));
}

/* The other accounts of the CLI a chat could go on under right now: on, and signed in. */
function others(accounts: ProviderAccounts | null, kind: AgentKind, current: string | undefined): AccountEntry[] {
    return accountsOfKind(accounts, kind).filter(
        (entry) => entry.id !== (current ?? kind) && entry.account.enabled !== false && entry.status?.state === 'ready'
    );
}

/*
 * The accounts a chat that stopped on a limit could go on under: the others of its CLI that are on,
 * signed in and have room, the one with the least of its session spent first. Empty when none has
 * room, or none was read yet; the choice is only ever offered, never made.
 */
export function continueTargets(
    accounts: ProviderAccounts | null,
    snapshot: UsageLimitsSnapshot | null,
    kind: AgentKind,
    current: string | undefined,
    now: number
): AccountEntry[] {
    const roomy = others(accounts, kind, current).flatMap((entry) => {
        const limits = limitsOfAccount(snapshot, entry.id);

        return hasRoom(limits, now) ? [{ entry, pressure: pressure(limits, now) }] : [];
    });

    roomy.sort((a, b) => a.pressure - b.pressure);

    return roomy.map((target) => target.entry);
}

/* Whether another account needs a first read or a retry before its room can be offered. */
export function hasUnreadAccount(
    accounts: ProviderAccounts | null,
    snapshot: UsageLimitsSnapshot | null,
    kind: AgentKind,
    current: string | undefined
): boolean {
    return others(accounts, kind, current).some((entry) => {
        const reading = limitsOfAccount(snapshot, entry.id);

        return (reading?.checkedAt ?? 0) === 0 || reading?.unavailable?.reason === 'failed';
    });
}
