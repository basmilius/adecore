import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import i18next from 'i18next';
import { act, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { UIProvider } from '../UIProvider.tsx';
import { PaneBar } from './PaneBar.tsx';

const i18n = i18next.createInstance();

await i18n.init({ lng: 'en', resources: {}, interpolation: { escapeValue: false } });

let root: Root | null = null;

function controls(count: number): ReactNode[] {
    return Array.from({ length: count }, (_, index) => (
        <button key={index} type="button">
            Action {index}
        </button>
    ));
}

async function render(node: ReactNode): Promise<HTMLElement> {
    const host = document.createElement('div');

    document.body.append(host);
    root ??= createRoot(host);
    await act(async () => root!.render(<UIProvider i18n={i18n}>{node}</UIProvider>));

    return document.body;
}

function draw(count: number): Promise<HTMLElement> {
    return render(<PaneBar title="Tabs" tabs actions={controls(count)} onClose={() => undefined} closeLabel="Close cell" />);
}

// A bar that never settles renders without end, which would hang the run rather than fail it.
const RENDER_LIMIT = 100;

const renders = { count: 0 };

/* A pane whose body portals its controls into a slot in the bar, which it learns of a render after the slot mounted. */
function SlottedPane({ count, tabs = true }: { count: number; tabs?: boolean }): ReactNode {
    const [slot, setSlot] = useState<HTMLElement | null>(null);
    const mount = (element: HTMLElement | null): (() => void) | undefined => {
        if (element === null) {
            return undefined;
        }

        setSlot(element);

        return () => setSlot((current) => (current === element ? null : current));
    };

    useLayoutEffect(() => {
        renders.count += 1;

        if (renders.count > RENDER_LIMIT) {
            throw new Error(`The pane rendered more than ${RENDER_LIMIT} times`);
        }
    });

    return (
        <>
            <PaneBar title="Tabs" tabs={tabs} actions={<div ref={mount} />} onClose={() => undefined} closeLabel="Close cell" moreActionsLabel="More" />
            {slot !== null && createPortal(controls(count), slot)}
        </>
    );
}

function drawSlotted(count: number): Promise<HTMLElement> {
    renders.count = 0;

    return render(<SlottedPane count={count} />);
}

afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
});

describe('PaneBar with tabs', () => {
    test('keeps two controls and an overflow menu in the row of the tabs', async () => {
        const body = await draw(3);

        expect(body.querySelector('[data-pane-actions]')).toBeNull();
        expect(body.querySelector('[data-pane-bar]')!.textContent).toContain('Action 2');
    });

    test('gives more controls a bar of their own, and takes them back once they are fewer', async () => {
        const body = await draw(4);

        expect(body.querySelector('[data-pane-actions]')!.textContent).toContain('Action 3');
        expect(body.querySelector('[data-pane-bar]')!.textContent).not.toContain('Action 0');

        await draw(2);

        expect(body.querySelector('[data-pane-actions]')).toBeNull();
        expect(body.querySelector('[data-pane-bar]')!.textContent).toContain('Action 1');
    });

    test('settles when the controls portal into a slot that moves with them', async () => {
        const body = await drawSlotted(5);

        expect(body.querySelector('[data-pane-actions]')!.textContent).toContain('Action 4');
        expect(body.querySelector('[data-pane-bar]')!.textContent).not.toContain('Action 0');

        await drawSlotted(2);

        expect(body.querySelector('[data-pane-actions]')).toBeNull();
        expect(body.querySelector('[data-pane-bar]')!.textContent).toContain('Action 1');
    });
});

describe('PaneBar that folds', () => {
    /* Long enough for a bar that stands still to unfold. */
    const REST_MS = 200;
    const original = globalThis.ResizeObserver;
    const names = ['clientWidth', 'scrollWidth', 'offsetWidth'] as const;
    let observers: Map<ResizeObserver, { observed: Set<Element>; report: () => void }>;
    let descriptors: Partial<Record<(typeof names)[number], PropertyDescriptor>>;
    let width: number;
    /* What the actions take at their narrowest, in the bar and in the copy a folded bar keeps. */
    let actionsWidth: number;
    let copyWidth: number | null;

    let trailingWidth: number;

    /* What each control of a pane with tabs takes, for the tests that lay such a pane out. */
    let controlWidth: number | null;

    const TABS_MIN = 96;
    const CLOSE = 30;
    const OVERFLOW_BUTTON = 28;
    const AROUND_PART = 17;

    const controlsWidth = (): number => document.querySelectorAll('[data-control]').length * controlWidth!;
    const isBeside = (): boolean => document.querySelector('[data-pane-bar] [data-pane-part]') !== null;

    const tabbedWidthOf = (element: HTMLElement): number => {
        if (element.hasAttribute('data-pane-title')) {
            return Math.max(TABS_MIN, width - CLOSE - (isBeside() ? controlsWidth() + AROUND_PART : 0));
        }

        if (element.hasAttribute('data-pane-part')) {
            return more() === null ? controlsWidth() : OVERFLOW_BUTTON;
        }

        if (element === more()) {
            return OVERFLOW_BUTTON;
        }

        return element.querySelector('[data-control]') === null ? 0 : controlsWidth();
    };

    const scrollWidthOf = (element: HTMLElement): number => {
        if (controlWidth === null) {
            return Math.max(width, actionsWidth + trailingWidth);
        }

        if (element.hasAttribute('data-pane-actions')) {
            return Math.max(width, more() === null ? controlsWidth() : OVERFLOW_BUTTON);
        }

        return Math.max(width, TABS_MIN + CLOSE + (isBeside() ? controlsWidth() + AROUND_PART : 0));
    };

    const widthOf = (element: HTMLElement): number => {
        if (controlWidth !== null) {
            return tabbedWidthOf(element);
        }

        if (element.hasAttribute('data-trailing')) {
            return trailingWidth;
        }

        if (!element.hasAttribute('data-pane-fold') && !element.parentElement?.matches('[data-pane-fold][aria-hidden]')) {
            return 0;
        }

        return element.hasAttribute('data-pane-fold') ? actionsWidth : (copyWidth ?? actionsWidth);
    };

    beforeEach(() => {
        jest.useFakeTimers();
        observers = new Map();
        width = 600;
        actionsWidth = 300;
        copyWidth = null;
        trailingWidth = 0;
        controlWidth = null;
        descriptors = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)]));

        Object.defineProperties(HTMLElement.prototype, {
            clientWidth: { configurable: true, get: () => width },
            scrollWidth: {
                configurable: true,
                get(this: HTMLElement) {
                    return scrollWidthOf(this);
                }
            },
            offsetWidth: {
                configurable: true,
                get(this: HTMLElement) {
                    return widthOf(this);
                }
            }
        });

        globalThis.ResizeObserver = class implements ResizeObserver {
            constructor(callback: ResizeObserverCallback) {
                observers.set(this, { observed: new Set(), report: () => callback([], this) });
            }

            observe(element: Element): void {
                observers.get(this)!.observed.add(element);
            }

            unobserve(element: Element): void {
                observers.get(this)!.observed.delete(element);
            }

            disconnect(): void {
                observers.delete(this);
            }
        };
    });

    afterEach(() => {
        jest.useRealTimers();
        globalThis.ResizeObserver = original;

        for (const name of names) {
            const descriptor = descriptors[name];

            if (descriptor) {
                Object.defineProperty(HTMLElement.prototype, name, descriptor);
            } else {
                Reflect.deleteProperty(HTMLElement.prototype, name);
            }
        }
    });

    /* As in a browser, only an element in the page reports its size. */
    const resize = async (next: number): Promise<void> => {
        width = next;

        await act(async () => {
            for (const { observed, report } of [...observers.values()]) {
                if ([...observed].some((element) => element.isConnected && element.hasAttribute('data-pane-bar'))) {
                    report();
                }
            }
        });
    };

    /* The actions got another width of their own, in a bar that kept its width. */
    const resizeActions = async (next: number): Promise<void> => {
        actionsWidth = next;
        await resize(width);
    };

    const rest = (): Promise<void> => act(async () => void jest.advanceTimersByTime(REST_MS));

    const show = async (bar: ReactNode): Promise<void> => {
        renders.count = 0;

        if (root === null) {
            const host = document.createElement('div');

            document.body.append(host);
            root = createRoot(host);
        }

        await act(async () => {
            root!.render(<UIProvider i18n={i18n}>{bar}</UIProvider>);
        });
    };

    const more = (): HTMLElement | null => document.querySelector('[aria-label="More"]');

    const bar = (props: { container?: HTMLElement; menu?: ReactNode; trailing?: ReactNode } = {}): ReactNode => (
        <PaneBar title="Page" actions={<button type="button">Reload</button>} moreActionsLabel="More" {...props} />
    );

    test('keeps folding after it moves into a container and back', async () => {
        const container = document.createElement('div');

        document.body.append(container);
        await show(bar());

        await show(bar({ container }));
        await resize(200);
        expect(more()).not.toBeNull();

        await show(bar());
        await resize(600);
        expect(more()).toBeNull();
    });

    test('keeps folding once it gets a context menu', async () => {
        await show(bar());
        await show(bar({ menu: 'Items' }));
        await resize(200);
        expect(more()).not.toBeNull();
    });

    test('unfolds once actions that were wide for a moment fit again, at the same width', async () => {
        await show(bar());
        await resizeActions(800);
        expect(more()).not.toBeNull();

        await rest();
        expect(more()).not.toBeNull();

        await resizeActions(300);
        await rest();
        expect(more()).toBeNull();
    });

    test('stays folded while its edge moves around the fold point, and unfolds there once it stands still', async () => {
        await show(bar());
        await resize(290);

        for (const next of [302, 298, 305, 301]) {
            await resize(next);
            expect(more()).not.toBeNull();
        }

        await rest();
        expect(more()).toBeNull();
    });

    test('unfolds once what stands after the actions gives them room', async () => {
        trailingWidth = 400;
        await show(bar({ trailing: <span data-trailing="" /> }));
        expect(more()).not.toBeNull();

        trailingWidth = 50;
        await resize(width);
        await rest();
        expect(more()).toBeNull();
    });

    test('tries once, not without end, when the actions turn out wider in the bar than in the copy', async () => {
        copyWidth = 100;
        await show(bar());
        await resize(200);
        await rest();
        expect(more()).not.toBeNull();

        const folded = more();

        for (let i = 0; i < 5; i++) {
            await rest();
        }

        expect(more()).toBe(folded);
    });

    test('keeps its popover open while what stands after the actions still leaves them no room', async () => {
        trailingWidth = 100;
        await show(bar({ trailing: <span data-trailing="" /> }));
        await resize(350);
        expect(more()).not.toBeNull();

        trailingWidth = 250;
        await resize(450);
        await act(async () => more()!.click());
        await rest();
        expect(more()?.getAttribute('aria-expanded')).toBe('true');
    });

    test('keeps its popover open when what stands after the actions shrinks, since the actions in it may have grown', async () => {
        trailingWidth = 400;
        await show(bar({ trailing: <span data-trailing="" /> }));
        await act(async () => more()!.click());

        trailingWidth = 50;
        await resizeActions(700);
        await rest();
        expect(more()?.getAttribute('aria-expanded')).toBe('true');
    });

    test('keeps its popover open in a pane with tabs, where it holds the controls that are counted', async () => {
        width = 200;
        await show(<PaneBar title="Tabs" tabs actions={controls(4)} moreActionsLabel="More" />);
        await act(async () => more()!.click());
        await rest();
        expect(more()?.getAttribute('aria-expanded')).toBe('true');
    });

    test('keeps the bar under the tabs in place when its popover closes, while the controls portal back in', async () => {
        width = 200;
        await show(<SlottedPane count={5} />);

        const under = document.querySelector('[data-pane-actions]');

        expect(under).not.toBeNull();
        await act(async () => more()!.click());
        expect(more()!.getAttribute('aria-expanded')).toBe('true');
        await act(async () => more()!.click());
        await rest();

        // A bar that went up beside the tabs and came back is another element.
        expect(document.querySelector('[data-pane-actions]')).toBe(under);
    });

    const tabbed = (count: number): ReactNode => (
        <>
            <style>{`[data-pane-title] { min-width: ${TABS_MIN}px; }`}</style>
            <PaneBar
                title="Tabs"
                tabs
                actions={Array.from({ length: count }, (_, index) => (
                    <button key={index} type="button" data-control="" />
                ))}
                onClose={() => undefined}
                closeLabel="Close cell"
                moreActionsLabel="More"
            />
        </>
    );

    test('keeps three wide controls under the tabs of a bar without room for them, also at rest', async () => {
        controlWidth = 80;
        width = 230;
        await show(tabbed(3));
        expect(isBeside()).toBe(false);

        const under = document.querySelector('[data-pane-actions]');

        for (let i = 0; i < 5; i++) {
            await rest();
        }

        expect(document.querySelector('[data-pane-actions]')).toBe(under);
    });

    test('puts three narrow controls beside the tabs once a fourth is gone, folded or not', async () => {
        controlWidth = 28;

        for (const next of [230, 100]) {
            width = next;
            await show(tabbed(4));
            expect(isBeside()).toBe(false);

            await show(tabbed(3));
            await resize(230);
            await rest();
            expect(isBeside()).toBe(true);
        }
    });

    test('moves with the width of the bar, and waits at the point where the controls just fit', async () => {
        const fits = TABS_MIN + CLOSE + AROUND_PART + 3 * 80;

        controlWidth = 80;
        width = 600;
        await show(tabbed(3));
        expect(isBeside()).toBe(true);

        await resize(fits - 2);
        expect(isBeside()).toBe(false);

        for (const next of [fits + 2, fits - 1, fits + 1]) {
            await resize(next);
            expect(isBeside()).toBe(false);
        }

        await rest();
        expect(isBeside()).toBe(true);

        await resize(fits - 2);
        await resize(600);
        expect(isBeside()).toBe(true);
    });

    test('goes beside the tabs once its popover closes with fewer controls than it opened with', async () => {
        controlWidth = 28;
        width = 230;
        await show(tabbed(12));
        await act(async () => more()!.click());
        await show(tabbed(2));
        await act(async () => more()!.click());
        await rest();

        expect(document.querySelector('[data-pane-actions]')).toBeNull();
    });

    test('unfolds once its actions stay empty', async () => {
        await show(<SlottedPane count={2} tabs={false} />);
        await resize(290);
        expect(more()).not.toBeNull();

        await show(<SlottedPane count={0} tabs={false} />);
        await resizeActions(0);
        expect(more()).not.toBeNull();

        await rest();
        expect(more()).toBeNull();
    });

    test('unfolds when its actions became empty while its popover was open', async () => {
        await show(<SlottedPane count={2} tabs={false} />);
        await resize(290);
        await act(async () => more()!.click());
        await show(<SlottedPane count={0} tabs={false} />);
        actionsWidth = 0;
        await act(async () => more()!.click());
        await rest();
        await rest();
        expect(more()).toBeNull();
    });

    test('folds again with its popover closed', async () => {
        await show(bar());
        await resize(200);
        await act(async () => more()!.click());
        expect(more()!.getAttribute('aria-expanded')).toBe('true');

        await resize(600);
        await resize(200);
        expect(more()!.getAttribute('aria-expanded')).toBe('false');
    });
});

describe('PaneBar with tabs in a container', () => {
    test('counts the controls that arrive after it moved', async () => {
        const container = document.createElement('div');
        const host = document.createElement('div');
        const slot = document.createElement('div');

        document.body.append(container, host);
        root = createRoot(host);

        const show = async (target: HTMLElement | null): Promise<void> => {
            await act(async () => {
                root!.render(
                    <UIProvider i18n={i18n}>
                        <PaneBar title="Tabs" tabs actions={<div ref={(element) => void element?.append(slot)} />} container={target} />
                    </UIProvider>
                );
            });
        };

        await show(null);
        await show(container);

        await act(async () => {
            slot.append(...Array.from({ length: 4 }, () => document.createElement('button')));
            await Promise.resolve();
        });

        expect(document.querySelector('[data-pane-actions]')).not.toBeNull();
    });
});
