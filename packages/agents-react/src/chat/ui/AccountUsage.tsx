import type { UsageLimitsProvider } from '@adecore/agent-contracts';
import { formatPercent } from '@adecore/ui/format';
import clsx from 'clsx';
import { WindowRings } from '../../usage/WindowRings';

/* Red where a window is nearly spent, amber where it is worth knowing, as the usage bars have it. */
function toneOf(used: number): string {
    return used >= 0.9 ? 'text-status-error' : used >= 0.7 ? 'text-status-needs-you' : 'text-text-muted';
}

/*
 * How much room an account has, at the end of a row that names it: the fullest window's percent and a ring per window,
 * as the usage popover draws a folded account. When a window resets is left to that popover.
 */
export function AccountUsage({ entry }: { entry: UsageLimitsProvider | null }) {
    if (entry === null || entry.unavailable !== null || entry.windows.length === 0) {
        return null;
    }

    const fullest = entry.windows.reduce((most, window) => (window.used > most.used ? window : most));

    return (
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-3 text-xs tabular-nums">
            <span aria-hidden className={clsx(toneOf(fullest.used))}>
                {formatPercent(Math.round(fullest.used * 100))}
            </span>
            <WindowRings windows={entry.windows} />
        </span>
    );
}
