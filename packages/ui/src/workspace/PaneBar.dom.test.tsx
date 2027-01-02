import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import i18next from 'i18next';
import { act, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import * as Menu from '../menu/index.parts.ts';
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
    /* Longer than a bar waits for controls to come back. */
    const LONG_MS = 5000;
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
    /* The separator before the close button. The gaps and the padding are in the style sheet, which these tests lack. */
    const AROUND_PART = 1;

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

        if (element.getAttribute('aria-label') === 'Close cell') {
            return CLOSE;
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
                observers.get(this)!.observed.clear();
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
                if ([...observed].some((element) => element.isConnected && element.matches('[data-pane-bar], [data-pane-actions]'))) {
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

    const bar = (props: { actions?: ReactNode; container?: HTMLElement; menu?: ReactNode; trailing?: ReactNode } = {}): ReactNode => (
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

    const tabbed = (count: number, closes = true): ReactNode => (
        <PaneBar
            title="Tabs"
            tabs
            actions={Array.from({ length: count }, (_, index) => (
                <button key={index} type="button" data-control="" />
            ))}
            onClose={closes ? () => undefined : undefined}
            closeLabel="Close cell"
            moreActionsLabel="More"
        />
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

    test('gives the same answer at one width, however the bar got there', async () => {
        const fits = TABS_MIN + CLOSE + AROUND_PART + 3 * 80;

        controlWidth = 80;
        width = 600;
        await show(tabbed(3));

        for (const next of [fits, fits - 1, fits, 600, fits - 1, 200, fits]) {
            await resize(next);
            expect(isBeside()).toBe(next >= fits);
        }
    });

    test('makes room for a close button that comes later', async () => {
        controlWidth = 28;
        width = TABS_MIN + 3 * 28;
        await show(tabbed(3, false));
        expect(isBeside()).toBe(true);

        await show(tabbed(3, true));
        expect(isBeside()).toBe(false);

        await show(tabbed(3, false));
        expect(isBeside()).toBe(true);
    });

    test('goes beside the tabs once its controls got narrower in a bar that kept its width', async () => {
        controlWidth = 80;
        width = 260;
        await show(tabbed(3));
        expect(isBeside()).toBe(false);

        controlWidth = 28;
        await act(async () => {
            const control = document.querySelector('[data-control]')!;

            for (const { observed, report } of observers.values()) {
                if (observed.has(control)) {
                    report();
                }
            }
        });
        expect(isBeside()).toBe(true);
    });

    test('keeps a slot mounted while it moves, folds and unfolds', async () => {
        const mounted: string[] = [];
        const mount = (element: HTMLElement | null): (() => void) | undefined => {
            if (element === null) {
                return undefined;
            }

            mounted.push('mount');
            element.append(
                ...Array.from({ length: 3 }, () => {
                    const control = document.createElement('button');

                    control.dataset.control = '';

                    return control;
                })
            );

            return () => void mounted.push('unmount');
        };
        const slotted = <PaneBar title="Tabs" tabs actions={<span ref={mount} />} onClose={() => undefined} closeLabel="Close cell" moreActionsLabel="More" />;

        controlWidth = 80;
        width = 600;
        await show(slotted);

        const places: string[] = [];

        for (const next of [300, 200, 300, 600]) {
            await resize(next);
            await rest();
            places.push(`${isBeside() ? 'beside' : 'under'}${more() === null ? '' : ' folded'}`);
        }

        expect(places).toEqual(['under', 'under folded', 'under', 'beside']);
        expect(mounted).toEqual(['mount']);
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
        await act(async () => void jest.advanceTimersByTime(LONG_MS));
        actionsWidth = 0;
        await act(async () => more()!.click());
        await rest();
        await rest();
        expect(more()).toBeNull();
    });

    test.each([3, 4])('keeps the overflow button and its focus while %i controls take their time to come back from the popover', async (count) => {
        const ARRIVE_MS = 300;

        function LatePane(): ReactNode {
            const [slot, setSlot] = useState<HTMLElement | null>(null);
            const [filled, setFilled] = useState<HTMLElement | null>(null);

            useEffect(() => {
                const timer = setTimeout(() => setFilled(slot), ARRIVE_MS);

                return () => clearTimeout(timer);
            }, [slot]);

            return (
                <>
                    <PaneBar
                        title="Tabs"
                        tabs
                        actions={<div ref={(element) => void (element !== null && setSlot(element))} />}
                        onClose={() => undefined}
                        closeLabel="Close cell"
                        moreActionsLabel="More"
                    />
                    {filled !== null &&
                        filled === slot &&
                        createPortal(
                            Array.from({ length: count }, (_, index) => <button key={index} type="button" data-control="" />),
                            filled
                        )}
                </>
            );
        }

        const arrive = (): Promise<void> => act(async () => void jest.advanceTimersByTime(ARRIVE_MS));

        controlWidth = 80;
        width = 230;
        await show(<LatePane />);
        await arrive();
        await resize(width);

        const button = more()!;

        await act(async () => button.click());
        await arrive();
        await act(async () => button.click());
        await act(async () => button.focus());
        await rest();
        await resize(width);
        expect(more()).toBe(button);

        await arrive();
        await rest();
        expect(more()).toBe(button);
        expect(document.activeElement).toBe(button);
    });

    test('keeps the focus and the selection of a field while it moves', async () => {
        controlWidth = 148;
        width = 440;
        await show(
            <PaneBar
                title="Tabs"
                tabs
                actions={<input data-control="" defaultValue="localhost" />}
                onClose={() => undefined}
                closeLabel="Close cell"
                moreActionsLabel="More"
            />
        );

        const field = document.querySelector('input')!;

        field.focus();
        field.setSelectionRange(2, 5);

        for (const next of [230, 440]) {
            await resize(next);
            expect(isBeside()).toBe(next === 440);
            expect(document.activeElement).toBe(field);
            expect([field.selectionStart, field.selectionEnd]).toEqual([2, 5]);
        }
    });

    test('closes a menu whose trigger folds, and moves the focus to the overflow button', async () => {
        await show(
            bar({
                actions: (
                    <Menu.Root>
                        <Menu.Trigger>Options</Menu.Trigger>
                        <Menu.Popup>
                            <Menu.Item>Rename</Menu.Item>
                        </Menu.Popup>
                    </Menu.Root>
                )
            })
        );
        await act(async () => document.querySelector<HTMLElement>('[aria-haspopup="menu"]')!.click());
        expect(document.querySelector('[role="menu"]')).not.toBeNull();

        await resize(200);
        await rest();
        expect(more()).not.toBeNull();
        expect(document.querySelector('[role="menu"]')).toBeNull();
        expect(document.activeElement).toBe(more());
    });

    test('hands the focus over between the overflow button and the first control as it unfolds and folds', async () => {
        await show(bar());
        await resize(200);
        await act(async () => more()!.focus());

        await resize(600);
        expect(more()).toBeNull();
        expect(document.activeElement?.textContent).toBe('Reload');

        await resize(200);
        expect(document.activeElement).toBe(more());
    });

    test('gives the focus to the first control that takes it as it unfolds', async () => {
        await show(
            bar({
                actions: (
                    <>
                        <button type="button" disabled>
                            Back
                        </button>
                        <button type="button">Reload</button>
                    </>
                )
            })
        );
        await resize(200);
        await act(async () => more()!.focus());

        await resize(600);
        expect(document.activeElement?.textContent).toBe('Reload');
    });

    test.each(['another field', 'nothing'])('leaves the focus on %s after its actions went away and came back', async (place) => {
        const outside = document.createElement('input');

        document.body.append(outside);
        await show(bar());
        await resize(200);
        await act(async () => more()!.focus());
        await show(bar({ actions: null }));
        outside.focus();

        if (place === 'nothing') {
            outside.blur();
        }

        const before = document.activeElement;

        await show(bar());
        await resize(600);
        await rest();
        expect(more()).toBeNull();
        expect(document.activeElement).toBe(before);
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
