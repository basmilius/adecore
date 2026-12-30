import type { UsageLimitsSnapshot } from '@adecore/agent-contracts';
import { useEffect, useSyncExternalStore } from 'react';
import { useChatScope, type ChatScope } from '../scope';
import { useProviderAccounts } from '../state/provider-accounts';
import { limitsTurn, usageLifetime, useUsage, useUsageStore } from '../state/usage';
import { isConnectionError, whenOpen, type ChatRequestMap, type ChatTransport } from '../transport';
import { keptLimits, limitGroups, type LimitGroup } from './limit-groups';

interface Hold {
    /* How many things on screen show this host's plan windows; at zero it lets go. */
    readers: number;
    release(): void;
}

/* Asking the CLIs is expensive, so everything that shows the windows shares one read per host. */
const holds = new Map<string, Hold>();

/* The snapshot a host last gave. */
export function knownLimits(scopeId: string): UsageLimitsSnapshot | null {
    return useUsageStore.getState().byScope[scopeId]?.limits ?? null;
}

interface LimitsRead {
    keep(snapshot: ChatRequestMap['usage.limits']['result']): void;

    /* Marks the numbers as old in every view, unless the link dropped, since the reconnect asks again. */
    fail(error: unknown): void;

    /* Failed without a mark, where the numbers are still good for what they show. */
    miss(): void;
}

/* Begin one as a request for limits is sent, and hand it the outcome. After the host was forgotten it does nothing. */
export function beginLimitsRead(scopeId: string): LimitsRead {
    const lifetime = usageLifetime(scopeId);
    const turn = limitsTurn();

    const failed = (marked: boolean): void => {
        if (!lifetime.aborted) {
            useUsageStore.getState().failLimits(scopeId, turn, marked);
        }
    };

    return {
        keep: (snapshot) => {
            if (!lifetime.aborted) {
                useUsageStore.getState().setLimits(scopeId, snapshot, turn);
            }
        },
        fail: (error) => failed(!isConnectionError(error)),
        miss: () => failed(false)
    };
}

/* On the scope's transport as it stands: reading the windows never makes the host connect, so they fill once it is connected for another reason. */
function hold(scope: ChatScope): Hold {
    const link = scope.transport;
    const scopeId = scope.id;

    const offStatus = whenOpen(link, () => {
        const read = beginLimitsRead(scopeId);
        link.request('usage.limits', {}).then(read.keep).catch(read.fail);
    });

    // A running turn reports its own numbers, which is what keeps a bar moving between reads.
    const offChanged = link.on('usage.limitsChanged', (snapshot) => useUsageStore.getState().setLimits(scopeId, snapshot));

    return {
        readers: 0,
        release: () => {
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
