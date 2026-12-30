import type { UsageLimitsSnapshot } from '@adecore/agent-contracts';
import { useEffect, useRef, useState } from 'react';
import { useChatScope } from '../scope';
import { usageLifetime, useUsage, useUsageStore } from '../state/usage';
import { failedRead, knownLimits } from './limits';

export interface LimitsRefresh {
    busy: boolean;
    /* The last read failed and nothing newer came in since. */
    failed: boolean;
    read(): Promise<void>;
}

/* Has the host ask every CLI for its limits again. One read at a time, since each starts the CLIs. */
export function useLimitsRefresh(): LimitsRefresh {
    const scope = useChatScope();
    const limits = useUsage((usage) => usage.limits);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<{ snapshot: UsageLimitsSnapshot | null } | null>(null);
    const pending = useRef(false);
    const alive = useRef(true);

    useEffect(() => {
        alive.current = true;

        return () => {
            alive.current = false;
        };
    }, []);

    const read = async (): Promise<void> => {
        if (pending.current || scope.transport.status !== 'open') {
            return;
        }

        pending.current = true;
        setBusy(true);
        setFailure(null);
        const lifetime = usageLifetime(scope.id);
        const before = knownLimits(scope.id);

        try {
            const snapshot = await scope.transport.request('usage.refreshLimits', {});

            if (!lifetime.aborted) {
                useUsageStore.getState().setLimits(scope.id, snapshot);
            }
        } catch (error) {
            if (!lifetime.aborted) {
                failedRead(scope.id, before, error);
            }

            if (alive.current) {
                setFailure({ snapshot: knownLimits(scope.id) });
            }
        } finally {
            pending.current = false;

            if (alive.current) {
                setBusy(false);
            }
        }
    };

    return { busy, failed: failure !== null && failure.snapshot === limits, read };
}
