import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import * as Menu from './menu/index.parts.ts';
import { Tooltip } from './Tooltip.tsx';

let container: HTMLElement;
let root: Root;

// A browser draws between two listeners of one key press, which a dispatched event does not leave room for.
function drawBetweenListeners(): void {
    flushSync(() => {});
}

beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    document.body.addEventListener('keydown', drawBetweenListeners);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.removeEventListener('keydown', drawBetweenListeners);
    container.remove();
});

function render(node: ReactNode): Promise<void> {
    return act(async () => root.render(node));
}

function tooltip(): Element | null {
    return document.querySelector('[role="tooltip"]');
}

function pressEscape(): Promise<void> {
    return act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
}

test('one Escape closes the tooltip of a menu row and the menu', async () => {
    await render(
        <Menu.Root defaultOpen>
            <Menu.Trigger>Open</Menu.Trigger>
            <Menu.Popup>
                <Tooltip label="Hint">
                    <Menu.Item>Row</Menu.Item>
                </Tooltip>
            </Menu.Popup>
        </Menu.Root>
    );

    await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')!.focus());
    expect(tooltip()?.textContent).toBe('Hint');

    await pressEscape();
    expect(tooltip()).toBeNull();
    expect(document.querySelector('[role="menu"]')).toBeNull();
});

/* Whether an Escape gets past the tooltip to a listener of the app. */
async function escapeReachesWindow(): Promise<boolean> {
    let reached = false;

    const listen = () => {
        reached = true;
    };

    window.addEventListener('keydown', listen);
    await pressEscape();
    window.removeEventListener('keydown', listen);

    return reached;
}

test('an Escape on the tooltip of a menu without the focus stays with the tooltip', async () => {
    await render(
        <Menu.Root defaultOpen>
            <Menu.Trigger>Open</Menu.Trigger>
            <Menu.Popup>
                <Tooltip label="Hint" open>
                    <Menu.Item>Row</Menu.Item>
                </Tooltip>
            </Menu.Popup>
        </Menu.Root>
    );

    await act(async () => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
    expect(tooltip()?.textContent).toBe('Hint');
    expect(await escapeReachesWindow()).toBe(false);
});

test('elsewhere an Escape closes the tooltip and nothing behind it', async () => {
    await render(
        <Tooltip label="Hint">
            <button type="button">Button</button>
        </Tooltip>
    );

    await act(async () => container.querySelector('button')!.focus());
    expect(tooltip()?.textContent).toBe('Hint');
    expect(await escapeReachesWindow()).toBe(false);
    expect(tooltip()).toBeNull();
});
