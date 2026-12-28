import { UnfoldVertical } from 'lucide-react';
import { useState } from 'react';
import type { ThreadMenuAction } from '../../logic/thread-menu-actions';

type WholeState<T> = { status: 'idle' } | { status: 'loading' } | { status: 'loaded'; value: T } | { status: 'failed' };

export interface Whole<T> {
    state: WholeState<T>;
    /* Null where nothing can load it. */
    load: (() => void) | null;
}

/* The whole of what the thread keeps only the beginning of, loaded once a person asks; a failure can be tried again. */
export function useWhole<T>(fetch: (() => Promise<T>) | null): Whole<T> {
    const [state, setState] = useState<WholeState<T>>({ status: 'idle' });

    if (fetch === null) {
        return { state, load: null };
    }

    const load = (): void => {
        setState({ status: 'loading' });

        fetch().then(
            (value) => setState({ status: 'loaded', value }),
            () => setState({ status: 'failed' })
        );
    };

    return { state, load };
}

/* The rest of a beginning as the thread's menu offers it, on the beginning itself and on the line under it. */
export function wholeMenu<T>({ state, load }: Whole<T>, label: string): ThreadMenuAction[] {
    if (load === null || state.status === 'loaded') {
        return [];
    }

    return [{ id: 'work.whole', group: 'view', label, icon: UnfoldVertical, disabled: state.status === 'loading', run: load }];
}
