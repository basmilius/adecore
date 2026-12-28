import type { Disposable } from './protocol.ts';

/* Adds `listener` to `listeners` until the returned disposable is disposed. */
export function listen<T>(listeners: Set<T>, listener: T): Disposable {
    listeners.add(listener);

    return {
        dispose: () => {
            listeners.delete(listener);
        }
    };
}
