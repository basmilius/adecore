import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Tooltip } from './Tooltip.tsx';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    jest.useFakeTimers();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(() => {
    act(() => root.unmount());
    container.remove();
    jest.useRealTimers();
});

const tooltips = (): Element[] => [...document.querySelectorAll('[role="tooltip"]')];

const hover = async (target: Element): Promise<void> => {
    await act(async () => {
        target.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerType: 'mouse' }));
        target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
        target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }));
    });
};

test('a tooltip is not in the page until the pointer rests on its trigger, and opens after its delay', async () => {
    act(() =>
        root.render(
            <Tooltip label="Save the file">
                <button type="button">Save</button>
            </Tooltip>
        )
    );

    expect(tooltips()).toHaveLength(0);
    const trigger = container.querySelector('button')!;
    await hover(trigger);
    expect(tooltips()).toHaveLength(0);
    await act(async () => jest.advanceTimersByTime(200));
    expect(tooltips().map((tooltip) => tooltip.textContent)).toEqual(['Save the file']);
    expect(tooltips()[0]!.parentElement === document.body).toBe(true);
});

test('a controlled tooltip shows at once, and keeps the trigger its own name unless it asks for the label', async () => {
    act(() =>
        root.render(
            <>
                <Tooltip label="Close the panel" open>
                    <button type="button" aria-label="Close">
                        x
                    </button>
                </Tooltip>
                <Tooltip label="Pin" name>
                    <button type="button">p</button>
                </Tooltip>
            </>
        )
    );

    expect(tooltips().map((tooltip) => tooltip.textContent)).toEqual(['Close the panel']);
    const [close, pin] = [...container.querySelectorAll('button')];
    expect(close!.getAttribute('aria-label')).toBe('Close');
    expect(pin!.getAttribute('aria-label')).toBe('Pin');
});
