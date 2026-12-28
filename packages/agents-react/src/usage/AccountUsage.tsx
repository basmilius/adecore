import type { UsageLimitsProvider } from '@adecore/agent-contracts';
import { useNow } from '@adecore/ui';
import { formatPercent } from '@adecore/ui/format';
import { currentWindow } from '../agents/account-limits';
import { usageLevel, type UsageLevel } from './limit-groups';
import { WindowRings } from './WindowRings';

const MINUTE_MS = 60_000;

const TEXT_TONES: Record<UsageLevel, string> = { spent: 'text-status-error', low: 'text-status-needs-you', ok: 'text-text-muted' };

/*
 * How much room an account has, at the end of a row that names it: the fullest window's percent and a ring per window,
 * as the usage popover draws a folded account. When a window resets is left to the row's tooltip.
 */
export function AccountUsage({ entry }: { entry: UsageLimitsProvider | null }) {
    // The entry stays the same when a window resets, so the time has to draw the row again.
    const now = useNow(MINUTE_MS);

    if (entry === null || entry.unavailable !== null || entry.windows.length === 0) {
        return null;
    }

    const windows = entry.windows.map((window) => currentWindow(window, now));
    const fullest = windows.reduce((most, window) => (window.used > most.used ? window : most));

    return (
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-3 text-xs tabular-nums">
            <span aria-hidden className={TEXT_TONES[usageLevel(fullest.used)]}>
                {formatPercent(Math.round(fullest.used * 100))}
            </span>
            <WindowRings windows={windows} />
        </span>
    );
}
