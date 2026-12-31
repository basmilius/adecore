import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { testPage } from './render.fixture.test.tsx';
import { ScrollArea } from './ScrollArea.tsx';
import { SCROLLBAR_LINGER_MS } from './useOverlayScrollbars.tsx';

interface Box {
    clientWidth: number;
    clientHeight: number;
    scrollWidth: number;
    scrollHeight: number;
}

function sized(element: Element, box: Partial<Box>): void {
    for (const [key, value] of Object.entries(box)) {
        Object.defineProperty(element, key, { configurable: true, value });
    }
}

describe('a scroll area in a window', () => {
    const { container, render } = testPage();

    const mount = async (axis: 'y' | 'both', box: Box) => {
        await render(<ScrollArea axis={axis}>content</ScrollArea>);

        const viewport = container.querySelector<HTMLElement>('.ade-scroll-viewport')!;
        const vertical = container.querySelector<HTMLElement>('[data-orientation=vertical]')!;
        const horizontal = container.querySelector<HTMLElement>('[data-orientation=horizontal]');
        sized(viewport, box);
        sized(vertical, { clientHeight: box.clientHeight });

        if (horizontal !== null) {
            sized(horizontal, { clientWidth: box.clientWidth });
        }

        const scrollTo = (top: number): void => {
            viewport.scrollTop = top;
            viewport.dispatchEvent(new Event('scroll'));
        };

        scrollTo(0);

        return { viewport, vertical, horizontal, thumb: vertical.firstElementChild as HTMLElement, scrollTo };
    };

    const pointer = (type: string, init: { clientX?: number; clientY?: number; pointerType?: string } = {}): Event =>
        Object.assign(new Event(type, { bubbles: type === 'pointerdown' }), { button: 0, pointerId: 1, clientX: 0, clientY: 0, pointerType: 'mouse', ...init });

    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    test('sizes and places the thumb by the share of the content in view', async () => {
        const { thumb, scrollTo } = await mount('y', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 1600 });
        expect(thumb.style.height).toBe('100px');
        expect(thumb.style.translate).toBe('0 0px');

        scrollTo(600);
        expect(thumb.style.translate).toBe('0 150px');
    });

    test('keeps a thumb a pointer can grab over a very long content', async () => {
        const { thumb } = await mount('y', { clientWidth: 200, clientHeight: 300, scrollWidth: 200, scrollHeight: 100_000 });
        expect(thumb.style.height).toBe('24px');
    });

    test('hides the bar of an axis that does not overflow', async () => {
        const { vertical, horizontal } = await mount('both', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 1600 });
        expect(vertical.hasAttribute('data-overflow')).toBe(true);
        expect(horizontal!.hasAttribute('data-overflow')).toBe(false);
        expect(vertical.hasAttribute('data-corner')).toBe(false);
    });

    test('scrolls only along an axis whose content overflows', async () => {
        const { viewport } = await mount('both', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 1600 });
        expect(viewport.hasAttribute('data-overflow-y')).toBe(true);
        expect(viewport.hasAttribute('data-overflow-x')).toBe(false);
    });

    test('starts scrolling once the text in it grows past its box, and stops once it fits again', async () => {
        const { viewport } = await mount('y', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 400 });
        const text = viewport.firstChild as Text;
        expect(viewport.hasAttribute('data-overflow-y')).toBe(false);

        sized(viewport, { scrollHeight: 1600 });
        await act(async () => {
            text.data = 'content that no longer fits';
        });
        expect(viewport.hasAttribute('data-overflow-y')).toBe(true);

        sized(viewport, { scrollHeight: 400 });
        await act(async () => {
            text.data = 'content';
        });
        expect(viewport.hasAttribute('data-overflow-y')).toBe(false);
    });

    test('starts scrolling once a row added to it overflows', async () => {
        const { viewport } = await mount('y', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 400 });

        sized(viewport, { scrollHeight: 1600 });
        await act(async () => {
            viewport.append(document.createElement('div'));
        });
        expect(viewport.hasAttribute('data-overflow-y')).toBe(true);
    });

    test('leaves the corner free when both bars show', async () => {
        const { vertical, horizontal } = await mount('both', { clientWidth: 200, clientHeight: 400, scrollWidth: 800, scrollHeight: 1600 });
        expect(vertical.hasAttribute('data-corner')).toBe(true);
        expect(horizontal!.hasAttribute('data-corner')).toBe(true);
    });

    test('shows the bars while it scrolls and fades them a while after the last scroll', async () => {
        const { vertical, scrollTo } = await mount('y', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 1600 });
        jest.advanceTimersByTime(SCROLLBAR_LINGER_MS);
        expect(vertical.hasAttribute('data-visible')).toBe(false);

        scrollTo(100);
        expect(vertical.hasAttribute('data-visible')).toBe(true);

        jest.advanceTimersByTime(SCROLLBAR_LINGER_MS - 1);
        expect(vertical.hasAttribute('data-visible')).toBe(true);

        jest.advanceTimersByTime(1);
        expect(vertical.hasAttribute('data-visible')).toBe(false);
    });

    test('keeps the bars hidden while a mouse only rests over the area', async () => {
        const { viewport, vertical } = await mount('y', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 1600 });
        jest.advanceTimersByTime(SCROLLBAR_LINGER_MS);

        viewport.dispatchEvent(pointer('pointerenter'));
        viewport.dispatchEvent(pointer('pointermove'));
        expect(vertical.hasAttribute('data-visible')).toBe(false);
    });

    test('keeps the bars while the pointer is on one, and lets them go once it leaves', async () => {
        const { vertical, scrollTo } = await mount('y', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 1600 });

        scrollTo(100);
        vertical.dispatchEvent(pointer('pointerenter'));
        jest.advanceTimersByTime(SCROLLBAR_LINGER_MS * 2);
        expect(vertical.hasAttribute('data-visible')).toBe(true);

        vertical.dispatchEvent(pointer('pointerleave'));
        jest.advanceTimersByTime(SCROLLBAR_LINGER_MS);
        expect(vertical.hasAttribute('data-visible')).toBe(false);
    });

    test('scrolls the content along with a dragged thumb', async () => {
        const { viewport, vertical, thumb } = await mount('y', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 1600 });
        const captured: number[] = [];
        thumb.setPointerCapture = (id: number) => captured.push(id);

        thumb.dispatchEvent(pointer('pointerdown', { clientY: 50 }));
        expect(captured).toEqual([1]);
        expect(vertical.hasAttribute('data-dragging')).toBe(true);
        expect(viewport.hasAttribute('data-scrollbar-dragging')).toBe(true);

        thumb.dispatchEvent(pointer('pointermove', { clientY: 200 }));
        expect(viewport.scrollTop).toBe(600);

        thumb.dispatchEvent(pointer('pointerup', { clientY: 200 }));
        expect(vertical.hasAttribute('data-dragging')).toBe(false);
        expect(viewport.hasAttribute('data-scrollbar-dragging')).toBe(false);

        thumb.dispatchEvent(pointer('pointermove', { clientY: 300 }));
        expect(viewport.scrollTop).toBe(600);
    });

    test('refuses the touch on the thumb, so a long press selects no text', async () => {
        const { thumb } = await mount('y', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 1600 });
        const touch = new Event('touchstart', { bubbles: true, cancelable: true });

        thumb.dispatchEvent(touch);
        expect(touch.defaultPrevented).toBe(true);
    });

    test('pages toward a press on the track', async () => {
        const { viewport, vertical, thumb } = await mount('y', { clientWidth: 200, clientHeight: 400, scrollWidth: 200, scrollHeight: 1600 });
        const scrolls: ScrollToOptions[] = [];
        viewport.scrollBy = ((options: ScrollToOptions) => scrolls.push(options)) as typeof viewport.scrollBy;
        thumb.getBoundingClientRect = () => ({ top: 0, bottom: 100, left: 188, right: 200 }) as DOMRect;

        vertical.dispatchEvent(pointer('pointerdown', { clientY: 300 }));
        expect(scrolls).toHaveLength(1);
        expect(scrolls[0]!.top).toBe(360);
    });

    test('skips redundant attribute and style writes when layout and scroll position are unchanged', async () => {
        const { viewport, vertical, horizontal, thumb, scrollTo } = await mount('both', {
            clientWidth: 200,
            clientHeight: 400,
            scrollWidth: 800,
            scrollHeight: 1600
        });
        const horizontalThumb = horizontal!.firstElementChild as HTMLElement;

        const writes: string[] = [];
        const spyToggle = (element: HTMLElement, label: string): void => {
            const original = element.toggleAttribute.bind(element);

            element.toggleAttribute = (name: string, force?: boolean) => {
                writes.push(`${label}:attr:${name}`);

                return original(name, force);
            };
        };

        const spyStyle = (element: HTMLElement, label: string): void => {
            const target = element.style;
            const proxy = new Proxy(target, {
                set: (obj, property, value) => {
                    if (typeof property === 'string') {
                        writes.push(`${label}:style:${property}=${String(value)}`);
                    }

                    return Reflect.set(obj, property, value);
                }
            });

            Object.defineProperty(element, 'style', { configurable: true, value: proxy });
        };

        spyToggle(viewport, 'viewport');
        spyToggle(vertical, 'vertical');
        spyToggle(horizontal!, 'horizontal');
        spyStyle(thumb, 'vthumb');
        spyStyle(horizontalThumb, 'hthumb');

        // Same scroll position and size: no DOM writes at all.
        scrollTo(0);
        expect(writes).toEqual([]);

        // Scrolling vertically updates only the vertical thumb translation, leaving attributes and size alone.
        scrollTo(600);
        expect(writes).toEqual(['vthumb:style:translate=0 150px']);

        // Repeating the same scroll position writes nothing again.
        writes.length = 0;
        scrollTo(600);
        expect(writes).toEqual([]);
    });

    test('reads all viewport and track metrics before writing thumb styles when both bars scroll', async () => {
        const { viewport, vertical, horizontal, thumb } = await mount('both', {
            clientWidth: 200,
            clientHeight: 400,
            scrollWidth: 800,
            scrollHeight: 1600
        });
        const horizontalThumb = horizontal!.firstElementChild as HTMLElement;

        const order: ('read' | 'write')[] = [];
        const trackRead = (element: HTMLElement, property: string, value: number): void => {
            Object.defineProperty(element, property, {
                configurable: true,
                get: () => {
                    order.push('read');

                    return value;
                }
            });
        };

        const trackWrite = (element: HTMLElement): void => {
            const target = element.style;
            const proxy = new Proxy(target, {
                set: (obj, property, value) => {
                    order.push('write');

                    return Reflect.set(obj, property, value);
                }
            });

            Object.defineProperty(element, 'style', { configurable: true, value: proxy });
        };

        viewport.scrollTop = 600;
        viewport.scrollLeft = 300;
        trackRead(viewport, 'clientHeight', 400);
        trackRead(viewport, 'scrollHeight', 1600);
        trackRead(viewport, 'clientWidth', 200);
        trackRead(viewport, 'scrollWidth', 800);
        trackRead(vertical, 'clientHeight', 400);
        trackRead(horizontal!, 'clientWidth', 200);
        trackWrite(thumb);
        trackWrite(horizontalThumb);

        viewport.dispatchEvent(new Event('scroll'));

        const firstWrite = order.indexOf('write');
        const lastRead = order.lastIndexOf('read');
        expect(firstWrite).toBeGreaterThan(0);
        expect(lastRead).toBeLessThan(firstWrite);
    });

    /* Counts how often a size is read after the page changed, which is when a browser lays it out again. */
    const countLayouts = (box: Box): { readonly count: number; restore(): void } => {
        const { prototype } = HTMLElement;
        const { toggleAttribute, setAttribute } = prototype;
        const kept = Object.keys(box).map((key) => [key, Object.getOwnPropertyDescriptor(prototype, key)] as const);
        let changed = true;
        let count = 0;

        for (const [key, value] of Object.entries(box)) {
            Object.defineProperty(prototype, key, {
                configurable: true,
                get: () => {
                    count += changed ? 1 : 0;
                    changed = false;

                    return value;
                }
            });
        }

        prototype.toggleAttribute = function (...args) {
            changed = true;

            return toggleAttribute.apply(this, args);
        };

        prototype.setAttribute = function (...args) {
            changed = true;
            setAttribute.apply(this, args);
        };

        return {
            get count() {
                return count;
            },
            restore: () => {
                Object.assign(prototype, { toggleAttribute, setAttribute });

                for (const [key, descriptor] of kept) {
                    if (descriptor === undefined) {
                        delete (prototype as unknown as Record<string, unknown>)[key];
                    } else {
                        Object.defineProperty(prototype, key, descriptor);
                    }
                }
            }
        };
    };

    test.each([
        ['y', 1],
        ['both', 2]
    ] as const)('60 areas along %s that open together cost %i layout, with every thumb in place', async (axis, expected) => {
        const layouts = countLayouts({ clientWidth: 200, clientHeight: 400, scrollWidth: 800, scrollHeight: 1600 });

        try {
            await render(
                <>
                    {Array.from({ length: 60 }, (_, index) => (
                        <ScrollArea key={index} axis={axis}>
                            content
                        </ScrollArea>
                    ))}
                </>
            );

            const thumbs = [...container.querySelectorAll<HTMLElement>('[data-orientation=vertical][data-overflow] > .ade-scrollbar-thumb')];
            expect(thumbs.map((thumb) => thumb.style.height)).toEqual(Array.from({ length: 60 }, () => '100px'));
            expect(layouts.count).toBe(expected);
        } finally {
            layouts.restore();
        }
    });
});
