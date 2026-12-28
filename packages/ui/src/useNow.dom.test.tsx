import { afterEach, expect, setSystemTime, test } from 'bun:test';
import { act } from 'react';
import { useNow } from './useNow.ts';

function Clock({ ticking }: { ticking: boolean }) {
    return useNow(60_000, ticking);
}

afterEach(() => {
    setSystemTime();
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
