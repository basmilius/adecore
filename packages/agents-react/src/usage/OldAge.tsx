import type { UsageLimitsProvider } from '@adecore/agent-contracts';
import { formatAgo } from '@adecore/ui/format';
import { checkedAge, isOld } from './limit-groups';

/* How old an account's numbers are, before a ring that would otherwise read as current. */
export function OldAge({ entry, now }: { entry: UsageLimitsProvider; now: number }) {
    const age = checkedAge(entry, now);

    return age !== null && isOld(entry, now) ? <span className="text-xs whitespace-nowrap text-text-faint">{formatAgo(age)}</span> : null;
}
