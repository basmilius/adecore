import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { act } from 'react';
import type { Root } from 'react-dom/client';
import { SlidingColumn } from './SlidingColumn.tsx';

describe('a sliding column that moves', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(async () => {
        jest.useFakeTimers();
        const { createRoot } = await import('react-dom/client');
        container = document.createElement('div');
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        jest.useRealTimers();
    });

    test('keeps its contents until a close is over, also when the opening before it never ended', async () => {
        const draw = (open: boolean): Promise<void> =>
            act(async () =>
                root.render(
                    <SlidingColumn open={open} width={380} bounds={{ min: 320, max: () => 800 }} onWidthChange={() => {}}>
                        Panel
                    </SlidingColumn>
                )
            );

        await draw(false);
        expect(container.textContent).toBe('');

        await draw(true);
        await draw(false);
        expect(container.textContent).toBe('Panel');

        await act(async () => jest.advanceTimersByTime(1000));
        expect(container.textContent).toBe('');
    });
});
