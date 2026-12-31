import { afterEach, expect, jest, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { useNow, useTickingText } from './useNow.ts';

function Clock({ ticking }: { ticking: boolean }) {
    return useNow(60_000, ticking);
}

/* Counts what a tick costs: a render of the one, a write of the other. */
function Clocks({ onRender, onWrite }: { onRender(): void; onWrite(): void }) {
    onRender();

    return (
        <>
            <b>{useNow(1_000)}</b>
            <span
                ref={useTickingText(() => {
                    onWrite();

                    return String(Date.now());
                })}
            />
        </>
    );
}

function setHidden(hidden: boolean): void {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
    setSystemTime();
    jest.useRealTimers();
    Reflect.deleteProperty(document, 'visibilityState');
});

test('reads the time at which it starts to tick, not the one it was mounted at', async () => {
    const { createRoot } = await import('react-dom/client');
    const container = document.createElement('div');
    const root = createRoot(container);

    setSystemTime(1_000);
    await act(async () => root.render(<Clock ticking={false} />));
    setSystemTime(3_601_000);
    await act(async () => root.render(<Clock ticking={false} />));
    expect(container.textContent).toBe('1000');

    await act(async () => root.render(<Clock ticking />));
    expect(container.textContent).toBe('3601000');
    await act(async () => root.unmount());
});

test('stands still while the page is hidden, and reads the time at once when it comes back', async () => {
    const { createRoot } = await import('react-dom/client');
    const container = document.createElement('div');
    const root = createRoot(container);
    let renders = 0;
    let writes = 0;
    // One act per second, since a page draws each of them.
    const pass = async (seconds: number): Promise<void> => {
        for (let second = 0; second < seconds; second++) {
            await act(async () => void jest.advanceTimersByTime(1_000));
        }
    };

    jest.useFakeTimers({ now: 0 });
    await act(async () => root.render(<Clocks onRender={() => (renders += 1)} onWrite={() => (writes += 1)} />));
    await pass(2);
    expect(container.querySelector('b')!.textContent).toBe('2000');
    expect(container.querySelector('span')!.textContent).toBe('2000');

    await act(async () => setHidden(true));
    renders = 0;
    writes = 0;
    await pass(60);
    expect([renders, writes, jest.getTimerCount()]).toEqual([0, 0, 0]);

    await act(async () => setHidden(false));
    expect(container.querySelector('b')!.textContent).toBe('62000');
    expect(container.querySelector('span')!.textContent).toBe('62000');
    await pass(1);
    expect(container.querySelector('b')!.textContent).toBe('63000');

    await act(async () => root.unmount());
    expect(jest.getTimerCount()).toBe(0);
});

test('a render in a hidden page writes nothing, and the page shows what it asked for', async () => {
    const { createRoot } = await import('react-dom/client');
    const container = document.createElement('div');
    const root = createRoot(container);

    function Label({ text }: { text: string }) {
        return <span ref={useTickingText(() => text)} />;
    }

    await act(async () => root.render(<Label text="1 minute" />));
    await act(async () => setHidden(true));
    await act(async () => root.render(<Label text="1 minuut" />));
    expect(container.textContent).toBe('1 minute');

    await act(async () => setHidden(false));
    expect(container.textContent).toBe('1 minuut');
    await act(async () => root.unmount());
});

test('mounted in a hidden page it waits for the page to show', async () => {
    const { createRoot } = await import('react-dom/client');
    const container = document.createElement('div');
    const root = createRoot(container);

    jest.useFakeTimers({ now: 0 });
    setHidden(true);
    await act(async () => root.render(<Clock ticking />));
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(90_000);
    await act(async () => setHidden(false));
    expect(container.textContent).toBe('90000');
    await act(async () => root.unmount());
});
