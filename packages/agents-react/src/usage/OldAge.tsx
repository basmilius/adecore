import type { UsageLimitsProvider } from '@adecore/agent-contracts';
import { oldAge } from './limit-groups';

/* How old an account's numbers are, where they would otherwise read as current. */
export function OldAge({ entry, now }: { entry: UsageLimitsProvider; now: number }) {
    const age = oldAge(entry, now);

    return age === null ? null : <span className="text-xs whitespace-nowrap text-text-faint">{age}</span>;
}
