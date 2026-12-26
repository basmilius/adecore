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
    key: string;
    version: number;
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
    const [version, setVersion] = useState(0);
    // Loading is not a state of its own. It means the last answer is not for this key and this version.
    const [state, setState] = useState<State<T>>({ key: '', version: -1, value: null, error: null });

    useEffect(() => {
        const controller = new AbortController();

        run(controller.signal).then(
            (value) => {
                if (!controller.signal.aborted) {
                    setState({ key, version, value, error: null });
                }
            },
            (error: unknown) => {
                if (!controller.signal.aborted) {
                    setState((now) => ({ key, version, value: now.value, error: messageOf(error) }));
                }
            }
        );

        return () => controller.abort();
    }, [key, version, run]);

    const answered = state.key === key && state.version === version;

    return {
        value: state.value,
        loading: !answered,
        error: answered ? state.error : null,
        reload: () => setVersion((now) => now + 1)
    };
}
