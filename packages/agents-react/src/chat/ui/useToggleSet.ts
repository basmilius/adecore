import { useState } from 'react';

interface ToggleSet {
    ids: ReadonlySet<string>;
    /* Opens what is closed and closes what is open, and tells `onToggle` a person did it. */
    toggle(id: string): void;
    /* Opens one without saying a person asked, for a jump that opens what it lands on. */
    add(id: string): void;
    remove(id: string): void;
}

/*
 * The ids of the folds a thread has open. `onToggle` is what a thread does about a person opening
 * one, which is to stop following the end: a fold is a deliberate look back, not a reason to jump.
 */
export function useToggleSet(onToggle?: () => void): ToggleSet {
    const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set());

    const toggle = (id: string): void => {
        setIds((current) => {
            const next = new Set(current);

            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }

            return next;
        });

        onToggle?.();
    };

    const add = (id: string): void => {
        setIds((current) => new Set(current).add(id));
    };

    const remove = (id: string): void => {
        setIds((current) => new Set([...current].filter((held) => held !== id)));
    };

    return { ids, toggle, add, remove };
}

interface OpenCalls {
    ids: ReadonlySet<string>;
    toggle(id: string, holds?: string): void;
}

/* The calls a person opened to watch what they print, so the thread goes on following its end. */
export function useOpenCalls(addGroup: (id: string) => void): OpenCalls {
    const { ids, toggle } = useToggleSet();

    return {
        ids,
        toggle: (id, holds) => {
            if (holds !== undefined) {
                addGroup(holds);
            }

            toggle(id);
        }
    };
}
