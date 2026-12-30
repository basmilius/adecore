import type { UsageLimitsSnapshot } from '@adecore/agent-contracts';
import { useEffect, useSyncExternalStore } from 'react';
import { useChatScope, type ChatScope } from '../scope';
import { useProviderAccounts } from '../state/provider-accounts';
import { useUsage, useUsageStore } from '../state/usage';
import { isConnectionError, whenOpen, type ChatTransport } from '../transport';
import { keptLimits, limitGroups, type LimitGroup } from './limit-groups';

interface Hold {
    /* How many things on screen show this host's plan windows; at zero it lets go. */
    readers: number;
    release(): void;
}

/* Asking the CLIs is expensive, so everything that shows the windows shares one read per host. */
const holds = new Map<string, Hold>();

/* Whether anything on screen shows this host's limits. One that nothing shows may be forgotten, so a late answer leaves it alone. */
export function showsLimits(scopeId: string): boolean {
    return holds.has(scopeId);
}

/* The snapshot a host last gave, for `failedRead` to compare with. */
export function knownLimits(scopeId: string): UsageLimitsSnapshot | null {
    return useUsageStore.getState().byScope[scopeId]?.limits ?? null;
}

/* Marks the numbers as old in every view after a request for new ones failed; `before` is what was known as it was sent. */
export function failedRead(scopeId: string, before: UsageLimitsSnapshot | null, error: unknown): void {
    // A link that dropped asks again once it is back, so the read still counts as under way.
    // Numbers that came in since are newer than this read.
    if (!isConnectionError(error) && knownLimits(scopeId) === before) {
        useUsageStore.getState().failLimits(scopeId);
    }
}

/* On the scope's transport as it stands: reading the windows never makes the host connect, so they fill once it is connected for another reason. */
function hold(scope: ChatScope): Hold {
    const link = scope.transport;
    const scopeId = scope.id;
    // The host may be forgotten once nothing shows it, and a late answer would put its limits back.
    let released = false;

    const offStatus = whenOpen(link, () => {
        const before = knownLimits(scopeId);

        link.request('usage.limits', {})
            .then((snapshot) => {
                if (!released) {
                    useUsageStore.getState().setLimits(scopeId, snapshot);
                }
            })
            .catch((error) => {
                if (!released) {
                    failedRead(scopeId, before, error);
                }
            });
    });

    // A running turn reports its own numbers, which is what keeps a bar moving between reads.
    const offChanged = link.on('usage.limitsChanged', (snapshot) => useUsageStore.getState().setLimits(scopeId, snapshot));

    return {
        readers: 0,
        release: () => {
            released = true;
            offChanged();
            offStatus();
        }
    };
}

/* Whether the link to the host is up, so a button that asks it something can be pressed. */
export function useAnswering(transport: ChatTransport): boolean {
    return useSyncExternalStore(
        (onChange: () => void) => transport.subscribeStatus(onChange),
        () => transport.status === 'open',
        () => false
    );
}

/* The snapshot of the host in scope, kept fresh for as long as anything shows it, its entries marked after a failed read. */
export function useUsageLimits(): UsageLimitsSnapshot | null {
    const limits = useUsage((s) => s.limits);
    const failed = useUsage((s) => s.limitsFailed);
    const scope = useChatScope();

    useEffect(() => {
        const held = holds.get(scope.id) ?? hold(scope);
        held.readers += 1;
        holds.set(scope.id, held);

        return () => {
            held.readers -= 1;

            if (held.readers === 0) {
                held.release();
                holds.delete(scope.id);
            }
        };
    }, [scope]);

    return limits === null ? null : keptLimits(limits, failed);
}

export function useLimitGroups(limits: UsageLimitsSnapshot | null): LimitGroup[] {
    const accounts = useProviderAccounts((row) => row.accounts);
    const failed = useUsage((usage) => usage.limitsFailed);

    return limits === null ? [] : limitGroups(keptLimits(limits, failed), accounts);
}
