import { afterEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { cancellableTimeout, mapLimited, unrefTimeout, wait, type Timer } from './async.ts';

afterEach(() => {
    jest.useRealTimers();
});

describe('wait', () => {
    test('resolves at once on a signal raised before the call', async () => {
        jest.useFakeTimers();
        const controller = new AbortController();
        controller.abort();
        let done = false;
        void wait(60_000, controller.signal).then(() => {
            done = true;
        });
        await Promise.resolve();

        expect(done).toBe(true);
    });

    test('takes its abort listener back once the time is up', async () => {
        jest.useFakeTimers();
        const signal = new AbortController().signal;
        const removing = spyOn(signal, 'removeEventListener');
        const waited = wait(100, signal);
        jest.advanceTimersByTime(100);
        await waited;

        expect(removing.mock.calls.map(([type]) => type)).toEqual(['abort']);
    });
});

describe('mapLimited', () => {
    test('runs at most so many at once and answers in order', async () => {
        let running = 0;
        let most = 0;

        const doubled = await mapLimited([1, 2, 3, 4, 5, 6, 7], 3, async (value) => {
            running++;
            most = Math.max(most, running);
            await Promise.resolve();
            running--;

            return value * 2;
        });

        expect(doubled).toEqual([2, 4, 6, 8, 10, 12, 14]);
        expect(most).toBe(3);
    });

    test('rejects with the first failure', async () => {
        const failing = mapLimited([1, 2, 3], 2, async (value) => {
            if (value === 2) {
                throw new Error('two');
            }

            return value;
        });

        await expect(failing).rejects.toThrow('two');
    });
});

describe.each<[string, Timer]>([
    ['cancellableTimeout', cancellableTimeout],
    ['unrefTimeout', unrefTimeout]
])('%s', (_name, timer) => {
    test('runs after the delay', () => {
        jest.useFakeTimers();
        let ran = 0;
        timer(100, () => ran++);
        jest.advanceTimersByTime(99);
        expect(ran).toBe(0);
        jest.advanceTimersByTime(1);

        expect(ran).toBe(1);
    });

    test('the function it answers calls the run off', () => {
        jest.useFakeTimers();
        let ran = 0;
        const cancel = timer(100, () => ran++);
        cancel();
        jest.advanceTimersByTime(200);

        expect(ran).toBe(0);
    });
});
