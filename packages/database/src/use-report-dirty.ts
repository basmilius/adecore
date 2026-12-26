import { useEffect } from 'react';
import { useStableCallback } from './use-stable-callback.ts';

/* Reports `dirty` as it changes. A view that goes away takes its changes with it, so it reports `false` then too. */
export function useReportDirty(dirty: boolean, onDirtyChange: ((dirty: boolean) => void) | undefined): void {
    const report = useStableCallback((next: boolean): void => onDirtyChange?.(next));

    useEffect(() => {
        if (!dirty) {
            return;
        }

        report(true);

        return () => report(false);
    }, [dirty, report]);
}
