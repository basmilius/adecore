import type { UsageLimitsProvider } from '@adecore/agent-contracts';
import { formatPercent, useFormatLocale } from '@adecore/ui/format';
import { currentWindow } from '../agents/account-limits';
import { usageLevel, type UsageLevel } from './limit-groups';
import { OldAge } from './OldAge';
import { WindowRings } from './WindowRings';

const TEXT_TONES: Record<UsageLevel, string> = { spent: 'text-status-error', low: 'text-status-needs-you', ok: 'text-text-muted' };

/*
 * How much room an account has, at the end of a row that names it: the fullest window's percent and a ring per window,
 * as the usage popover draws a folded account, with the age of old numbers before them. When a window resets is left to the row's tooltip.
 */
export function AccountUsage({ entry, now }: { entry: UsageLimitsProvider | null; now: number }) {
    useFormatLocale();

    if (entry === null || entry.unavailable !== null || entry.windows.length === 0) {
        return null;
    }

    const windows = entry.windows.map((window) => currentWindow(window, now));
    const fullest = windows.reduce((most, window) => (window.used > most.used ? window : most));

    return (
        <span className="ml-auto flex shrink-0 items-center gap-2 pl-3 text-xs tabular-nums">
            <OldAge entry={entry} now={now} />
            <span aria-hidden className={TEXT_TONES[usageLevel(fullest.used)]}>
                {formatPercent(Math.round(fullest.used * 100))}
            </span>
            <WindowRings windows={windows} />
        </span>
    );
}
