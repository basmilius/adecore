import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as Dialog from './dialog/index.parts.ts';
import * as Menu from './menu/index.parts.ts';
import * as Popover from './popover/index.parts.ts';
import { Tooltip } from './Tooltip.tsx';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(() => {
    container.remove();

    if (jest.isFakeTimers()) {
        jest.useRealTimers();
    }
});

/* Whether a timeout without a delay still runs. The page groups those into one timer, so one left on a fake clock stops them all. */
function zeroDelayRuns(): Promise<boolean> {
    return new Promise((resolve) => {
        let ran = false;
        setTimeout(() => (ran = true));
        setTimeout(() => resolve(ran), 30);
    });
}

const popups: [string, (open: boolean) => ReactNode][] = [
    [
        'menu',
        (open) => (
            <Menu.Root open={open}>
                <Menu.Trigger>Open</Menu.Trigger>
                <Menu.Popup>
                    <Menu.Item>Rename</Menu.Item>
                </Menu.Popup>
            </Menu.Root>
        )
    ],
    [
        'popover',
        (open) => (
            <Popover.Root open={open}>
                <Popover.Trigger>Open</Popover.Trigger>
                <Popover.Popup>Details</Popover.Popup>
            </Popover.Root>
        )
    ],
    [
        'dialog',
        (open) => (
            <Dialog.Root open={open}>
                <Dialog.Popup>Details</Dialog.Popup>
            </Dialog.Root>
        )
    ],
    [
        'tooltip',
        (open) => (
            <Tooltip label="Details" open={open}>
                <button type="button">Open</button>
            </Tooltip>
        )
    ]
];

test.each(popups)('a %s closes and unmounts on a fake clock without waiting on it', async (_name, draw) => {
    await act(async () => root.render(draw(true)));
    jest.useFakeTimers();

    // No animation runs, so the exit ends without the clock moving.
    await act(async () => root.render(draw(false)));
    await act(async () => root.unmount());
    expect(document.body.textContent).not.toContain('Details');

    // A root menu trigger leaves a timeout without a delay as it goes (UI SDK's `menu-parts.js`); one tick runs it.
    jest.advanceTimersByTime(1);
    jest.useRealTimers();
    expect(await zeroDelayRuns()).toBe(true);
});
