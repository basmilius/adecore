import { asError } from './errors.ts';

export { KeyedSerializer, Serializer } from './serializer.ts';
export { SingleFlight } from './single-flight.ts';

/*
 * Resolves after `ms`, or at once when the signal is raised. An abort resolves instead of rejecting,
 * so a caller that must tell the two apart checks the signal itself.
 */
export function wait(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        if (signal?.aborted) {
            resolve();

            return;
        }

        const onAbort = (): void => {
            clearTimeout(timer);
            resolve();
        };

        // A long-lived signal outlives many waits, so each one takes its listener back.
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);

        signal?.addEventListener('abort', onAbort, { once: true });
    });
}

export interface DeadlineTimer {
    setTimeout(run: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

const SYSTEM_TIMER: DeadlineTimer = {
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>)
};

/* The timer is cleared either way, so a call that answers at once does not hold the process until its deadline. */
export function withDeadline<T>(promise: Promise<T>, ms: number, message: string, timer: DeadlineTimer = SYSTEM_TIMER): Promise<T> {
    return new Promise((resolve, reject) => {
        const handle = timer.setTimeout(() => reject(new Error(message)), ms);

        promise.then(
            (value) => {
                timer.clearTimeout(handle);
                resolve(value);
            },
            (e: unknown) => {
                timer.clearTimeout(handle);
                reject(asError(e));
            }
        );
    });
}

export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    return withDeadline(promise, ms, message);
}

/*
 * `work` over every item with at most `limit` running at once, answered in the order of `items`. The first failure
 * rejects the whole. Work that runs then is not stopped, and items that wait may still start.
 */
export async function mapLimited<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;

    const worker = async (): Promise<void> => {
        while (next < items.length) {
            const index = next++;
            results[index] = await work(items[index]!);
        }
    };

    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));

    return results;
}

/* Runs `run` after `ms` and answers how to call it off. */
export type Timer = (ms: number, run: () => void) => () => void;

export const cancellableTimeout: Timer = (ms, run) => {
    const timer = setTimeout(run, ms);

    return () => clearTimeout(timer);
};

/* The same, without holding the process open for it. */
export const unrefTimeout: Timer = (ms, run) => {
    const timer = setTimeout(run, ms);
    timer.unref?.();

    return () => clearTimeout(timer);
};
