import { messageOf } from '@adecore/ui';
import { useEffect, useState } from 'react';
import { useStableCallback } from '../use-stable-callback.ts';

interface Loaded<T> {
    /* The last value that arrived; stays while the next one loads, so a page does not vanish under a reload. */
    value: T | null;
    loading: boolean;
    error: string | null;
    reload(): void;
}

interface State<T> {
    request: number;
    value: T | null;
    error: string | null;
}

/*
 * Runs `load` when `key` changes or `reload` is called, and aborts the run that is still going.
 * `key` has to name everything `load` reads, since `load` itself is a new function on every render.
 * A value belongs to the hook's owner, which is remounted for a different subject, so it outlives a key change.
 */
export function useLoaded<T>(load: (signal: AbortSignal) => Promise<T>, key: string): Loaded<T> {
    const run = useStableCallback(load);
    // Every load has a number of its own. A key that comes back is asked again, and its old answer does not count for it.
    const [asked, setAsked] = useState({ key, request: 0 });
    // Loading is not a state of its own. It means the last answer is not the one to the last request.
    const [state, setState] = useState<State<T>>({ request: -1, value: null, error: null });

    if (asked.key !== key) {
        setAsked({ key, request: asked.request + 1 });
    }

    const request = asked.request;

    useEffect(() => {
        const controller = new AbortController();

        run(controller.signal).then(
            (value) => {
                if (!controller.signal.aborted) {
                    setState({ request, value, error: null });
                }
            },
            (error: unknown) => {
                if (!controller.signal.aborted) {
                    setState((now) => ({ request, value: now.value, error: messageOf(error) }));
                }
            }
        );

        return () => controller.abort();
    }, [request, run]);

    const answered = asked.key === key && state.request === request;

    return {
        value: state.value,
        loading: !answered,
        error: answered ? state.error : null,
        reload: () => setAsked((now) => ({ ...now, request: now.request + 1 }))
    };
}
