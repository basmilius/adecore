import { useEffect, useLayoutEffect } from 'react';
import { warnMissingKey } from './access.ts';

/* Before paint on a page, and a plain effect on the server, where a layout effect has nothing to wait for. */
export const useBeforePaint = typeof document === 'undefined' ? useEffect : useLayoutEffect;

/*
 * Tells the root about a part on every render, before paint, and takes it out on unmount. The removal
 * stays apart from the update, or every update would move the part to the end.
 */
export function useRegistration<Entry>(set: (id: string, entry: Entry | null) => void, id: string, entry: NoInfer<Entry>): void {
    useBeforePaint(() => {
        set(id, entry);
    });

    useBeforePaint(() => () => set(id, null), [set, id]);
}

/* The warning of a key the rows do not have, once the data is there. */
export function useKeyCheck(accessor: unknown, data: readonly unknown[], part: string): void {
    useEffect(() => {
        warnMissingKey(accessor, data, part);
    }, [accessor, data, part]);
}
