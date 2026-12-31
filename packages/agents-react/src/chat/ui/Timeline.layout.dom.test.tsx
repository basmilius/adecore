import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Activity, act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatThreadInfo, ChatThreadItem } from '../../chat-sink';
import { ChatHostProvider, type ChatHost, type TimelineFindOptions } from '../../host/host';
import { ChatScopeContext } from '../../scope';
import { IDLE_TRANSPORT, testScope } from '../../scope.fixture.test';
import { useChats } from '../../state/chats';
import { jumpToTimelineItem, timelineAtEnd } from '../timeline-scroll';
import { Timeline } from './Timeline';

const scope = testScope('layout-test', { transport: IDLE_TRANSPORT, chats: { loadEarlier: async () => undefined } });
const COMPOSER_PX = 80;
const VIEWPORT_PX = 600;
const SCROLL_RESET_MS = 150;
const PATCHED = ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth', 'scrollHeight', 'scrollTop', 'scrollTo', 'getBoundingClientRect'] as const;

const NO_HOST: Partial<ChatHost> = {};

interface Cost {
    /* Reads that found the page changed since the one before. */
    layouts: number;
    rowsRead: number;
    /* Times the virtualizer moved the scroll. */
    corrections: number;
    draws: number;
}

/* What a browser would lay the page out as. */
interface Page {
    cost: Cost;
    width: number;
    shown: boolean;
    heightOf(id: string): number;
}

let page: Page;
// A chat of its own per test, since a thread remembers the rows of the last time it was drawn.
let chat = '';
let chats = 0;
let element: HTMLElement;
let root: Root;
let restore: (() => void)[] = [];

const frames = new Map<number, FrameRequestCallback>();
const timers = new Map<number, () => void>();
const scrolled = new Set<HTMLElement>();
const offsets = new WeakMap<HTMLElement, number>();
let nextId = 1;

class PageResizeObserver {
    static readonly all = new Set<PageResizeObserver>();
    readonly sizes = new Map<HTMLElement, string>();
    readonly callback: ResizeObserverCallback;

    constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
        PageResizeObserver.all.add(this);
    }

    observe(target: HTMLElement): void {
        this.sizes.set(target, '');
    }

    unobserve(target: HTMLElement): void {
        this.sizes.delete(target);
    }

    disconnect(): void {
        this.sizes.clear();
    }

    /* Hands over what changed since the last time in one call, as a browser does. */
    deliver(): boolean {
        const changed = [...this.sizes].flatMap(([target, last]) => {
            const [inlineSize, blockSize] = [target.offsetWidth, target.isConnected ? target.offsetHeight : 0];
            const size = `${inlineSize}x${blockSize}`;

            if (size === last || (last === '' && blockSize === 0)) {
                return [];
            }

            this.sizes.set(target, size);

            return [{ target, borderBoxSize: [{ inlineSize, blockSize }] } as unknown as ResizeObserverEntry];
        });

        if (changed.length > 0) {
            this.callback(changed, this as unknown as ResizeObserver);
        }

        return changed.length > 0;
    }
}

function sizerOf(scroller: HTMLElement): HTMLElement | null {
    return scroller.querySelector<HTMLElement>('.chat-thread > .shrink-0');
}

function contentHeight(scroller: HTMLElement): number {
    const spacer = scroller.firstElementChild?.lastElementChild as HTMLElement | undefined;

    return (Number.parseFloat(sizerOf(scroller)?.style.height ?? '') || 0) + (Number.parseFloat(spacer?.style.height ?? '') || 0);
}

function heightOf(target: HTMLElement): number {
    if (!page.shown) {
        return 0;
    }

    if (target.hasAttribute('data-index')) {
        return page.heightOf(target.dataset.itemId!);
    }

    if (target.firstElementChild?.hasAttribute('data-composer')) {
        return COMPOSER_PX;
    }

    if (target.parentElement?.classList.contains('chat-scroll')) {
        return Math.max(VIEWPORT_PX, contentHeight(target.parentElement));
    }

    return target.classList.contains('chat-scroll') || target.parentElement?.classList.contains('chat-column') ? VIEWPORT_PX : 0;
}

function maxScroll(target: HTMLElement): number {
    return page.shown ? Math.max(0, contentHeight(target) - VIEWPORT_PX) : 0;
}

function writeScroll(target: HTMLElement, value: number): void {
    const next = Math.max(0, Math.min(value, maxScroll(target)));

    if (next !== (offsets.get(target) ?? 0)) {
        offsets.set(target, next);
        scrolled.add(target);
    }
}

beforeEach(() => {
    chats += 1;
    chat = `chat-${chats}`;
    element = document.createElement('div');
    document.body.append(element);
    root = createRoot(element);

    let changed = true;

    // A browser keeps its layout when a style is written that was already there.
    const note = (records: MutationRecord[]): void => {
        changed ||= records.some(
            ({ type, target, attributeName, oldValue }) => type !== 'attributes' || (target as Element).getAttribute(attributeName!) !== oldValue
        );
    };

    const changes = new MutationObserver(note);
    changes.observe(element, { attributes: true, attributeOldValue: true, childList: true, characterData: true, subtree: true });

    const read = (): void => {
        note(changes.takeRecords());

        if (changed) {
            page.cost.layouts += 1;
        }

        changed = false;
    };

    const prototype = HTMLElement.prototype;
    const own = new Map(PATCHED.map((name) => [name, Object.getOwnPropertyDescriptor(prototype, name)]));

    const getter = (name: (typeof PATCHED)[number], measure: (target: HTMLElement) => number): void => {
        Object.defineProperty(prototype, name, {
            configurable: true,
            get(this: HTMLElement) {
                read();

                return measure(this);
            }
        });
    };

    getter('offsetHeight', (target) => {
        page.cost.rowsRead += target.hasAttribute('data-index') ? 1 : 0;

        return heightOf(target);
    });
    getter('clientHeight', heightOf);
    getter('offsetWidth', () => (page.shown ? page.width : 0));
    getter('clientWidth', () => (page.shown ? page.width : 0));
    getter('scrollHeight', (target) => (target.classList.contains('chat-scroll') ? Math.max(heightOf(target), contentHeight(target)) : heightOf(target)));

    Object.defineProperty(prototype, 'scrollTop', {
        configurable: true,
        get(this: HTMLElement) {
            read();

            return Math.min(offsets.get(this) ?? 0, maxScroll(this));
        },
        set(this: HTMLElement, value: number) {
            read();
            writeScroll(this, value);
        }
    });

    Object.defineProperty(prototype, 'scrollTo', {
        configurable: true,
        value(this: HTMLElement, options: ScrollToOptions) {
            read();
            page.cost.corrections += 1;
            writeScroll(this, options.top ?? 0);
        }
    });

    // As on a canvas zoomed out to half: a rect is scaled and the layout is not.
    Object.defineProperty(prototype, 'getBoundingClientRect', {
        configurable: true,
        value(this: HTMLElement) {
            return new DOMRect(0, 0, page.width / 2, heightOf(this) / 2);
        }
    });

    const globals = {
        ResizeObserver: globalThis.ResizeObserver,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout
    };

    const fakes = {
        ResizeObserver: PageResizeObserver,
        requestAnimationFrame: (callback: FrameRequestCallback): number => {
            frames.set(nextId, callback);

            return nextId++;
        },
        cancelAnimationFrame: (id: number): void => void frames.delete(id),
        // Only the virtualizer's own wait for the end of a scroll; anything else keeps the real clock.
        setTimeout: ((callback: () => void, delay?: number, ...rest: unknown[]) => {
            if (delay !== SCROLL_RESET_MS) {
                return globals.setTimeout(callback, delay, ...rest);
            }

            timers.set(-nextId, callback);

            return -nextId++;
        }) as unknown as typeof setTimeout,
        clearTimeout: ((id: never) => (timers.delete(id) ? undefined : globals.clearTimeout(id))) as typeof clearTimeout
    };

    Object.assign(globalThis, fakes);

    restore = [
        () => changes.disconnect(),
        () => Object.assign(globalThis, globals),
        () => {
            for (const [name, descriptor] of own) {
                if (descriptor === undefined) {
                    delete (prototype as unknown as Record<string, unknown>)[name];
                } else {
                    Object.defineProperty(prototype, name, descriptor);
                }
            }
        }
    ];

    page = { cost: { layouts: 0, rowsRead: 0, corrections: 0, draws: 0 }, width: 800, shown: true, heightOf: () => 100 };
});

afterEach(async () => {
    await act(async () => root.unmount());
    element.remove();

    for (const undo of restore) {
        undo();
    }

    frames.clear();
    timers.clear();
    scrolled.clear();
    PageResizeObserver.all.clear();

    for (const key of Object.keys(useChats.getState().byKey)) {
        useChats.getState().forget(key);
    }
});

function infoOf(chatId: string): ChatThreadInfo {
    return {
        chatId,
        provider: 'claude',
        cwd: '/project',
        agentSessionId: null,
        model: null,
        selection: { model: 'model' },
        runtimeMode: 'default',
        status: 'running',
        running: true,
        activeTurnId: null,
        slashCommands: [],
        usage: { turns: 2 },
        background: []
    } as unknown as ChatThreadInfo;
}

function repliesOf(from: number, to: number): ChatThreadItem[] {
    return Array.from({ length: to - from }, (_, index) => ({
        id: `reply-${from + index}`,
        kind: 'assistant',
        turnId: null,
        createdAt: from + index + 1,
        text: `Reply ${from + index}`,
        streaming: false
    }));
}

function fill(chatId: string, items: ChatThreadItem[], cursor: string | null = null): void {
    useChats.getState().reset(scope.keyOf(chatId), infoOf(chatId), items, { history: { start: 0, cursor }, pending: [] });
}

async function show(chatIds: string[], { host = NO_HOST, visible = true }: { host?: Partial<ChatHost>; visible?: boolean } = {}): Promise<void> {
    await act(async () =>
        root.render(
            <ChatHostProvider host={host}>
                <ChatScopeContext.Provider value={scope}>
                    {chatIds.map((chatId, index) => (
                        <Activity key={index} mode={visible ? 'visible' : 'hidden'}>
                            <div className="chat-column">
                                <Profiler id={chatId} onRender={() => (page.cost.draws += 1)}>
                                    <Timeline chatId={chatId} composer={<div data-composer />} />
                                </Profiler>
                            </div>
                        </Activity>
                    ))}
                </ChatScopeContext.Provider>
            </ChatHostProvider>
        )
    );
}

/* One frame of a browser: scroll events, frame callbacks, then the observers until nothing changes size. */
async function frame(): Promise<void> {
    await act(async () => {
        for (const target of [...scrolled]) {
            scrolled.delete(target);
            target.dispatchEvent(new Event('scroll', { bubbles: true }));
        }

        const due = [...frames.values()];
        frames.clear();

        for (const callback of due) {
            callback(0);
        }
    });

    for (let round = 0; round < 10; round += 1) {
        let changed = false;

        await act(async () => {
            for (const observer of [...PageResizeObserver.all]) {
                changed = observer.deliver() || changed;
            }
        });

        if (!changed) {
            return;
        }
    }

    throw new Error('The rows never settled on a size');
}

async function rest(): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
        await frame();
    }

    await act(async () => {
        const due = [...timers.values()];
        timers.clear();

        for (const callback of due) {
            callback();
        }
    });
    await frame();
}

function scrollerOf(index = 0): HTMLElement {
    return element.querySelectorAll<HTMLElement>('.chat-scroll')[index]!;
}

async function scrollTo(top: number): Promise<void> {
    scrollerOf().scrollTop = top;
    await rest();
}

function rowOf(id: string, scroller = scrollerOf()): HTMLElement | null {
    return scroller.querySelector<HTMLElement>(`[data-item-id="${id}"]`);
}

function topOf(row: HTMLElement): number {
    return Number(/translateY\(([-\d.]+)px\)/.exec(row.style.transform)?.[1]);
}

/* How far under the top of the thread a row stands on screen. */
function onScreen(id: string): number {
    return topOf(rowOf(id)!) - scrollerOf().scrollTop;
}

function distanceFromEnd(scroller = scrollerOf()): number {
    return scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
}

/* Every drawn row starts where the one above it ends, so none lies over another, and the view has no hole. */
function expectSound(scroller = scrollerOf()): void {
    expect(sizerOf(scroller)?.style.visibility).not.toBe('hidden');
    const rows = [...scroller.querySelectorAll<HTMLElement>('[data-index]')];
    expect(rows.length).toBeGreaterThan(0);

    for (const [index, row] of rows.entries()) {
        const next = rows[index + 1];

        if (next !== undefined && Number(next.dataset.index) === Number(row.dataset.index) + 1) {
            expect(topOf(next)).toBe(topOf(row) + row.offsetHeight);
        }
    }

    const top = scroller.scrollTop;
    const bottom = Math.min(top + VIEWPORT_PX, Number.parseFloat(sizerOf(scroller)!.style.height));
    const inView = rows.filter((row) => topOf(row) < bottom && topOf(row) + row.offsetHeight > top);
    expect(topOf(inView[0]!)).toBeLessThanOrEqual(top);
    expect(topOf(inView.at(-1)!) + inView.at(-1)!.offsetHeight).toBeGreaterThanOrEqual(bottom);
}

const mixed = (id: string): number => 30 + ((Number(id.split('-')[1]) * 97) % 260);

describe('opening a thread', () => {
    for (const [what, height] of [
        ['mixed rows', mixed],
        ['rows lower than the estimate', () => 20],
        ['rows taller than the view', () => 900]
    ] as const) {
        test(`stands at its end with ${what} before the first frame, and stays there`, async () => {
            page.heightOf = height;
            fill(chat, repliesOf(0, 80));
            await show([chat]);
            expectSound();
            expect(distanceFromEnd()).toBe(0);

            for (let i = 0; i < 4; i += 1) {
                await frame();
                expectSound();
                expect(distanceFromEnd()).toBe(0);
                expect(rowOf('reply-79')).not.toBeNull();
            }

            await rest();
            expectSound();
            expect(distanceFromEnd()).toBe(0);
            expect(timelineAtEnd(chat)).toBe(true);
        });
    }

    test('that fits shows every row from the top', async () => {
        page.heightOf = () => 20;
        fill(chat, repliesOf(0, 24));
        await show([chat]);
        await rest();
        expectSound();
        expect(scrollerOf().querySelectorAll('[data-index]')).toHaveLength(24);
        expect(scrollerOf().scrollTop).toBe(0);
    });

    test('without a size waits, and stands at its end once it has one', async () => {
        page.heightOf = mixed;
        page.shown = false;
        fill(chat, repliesOf(0, 80));
        await show([chat]);
        await rest();
        page.shown = true;
        await frame();
        expectSound();
        expect(distanceFromEnd()).toBe(0);
        await rest();
        expectSound();
        expect(distanceFromEnd()).toBe(0);
    });

    test('for a message far back lands on that message', async () => {
        page.heightOf = mixed;
        fill(chat, repliesOf(0, 80));
        jumpToTimelineItem(scope.keyOf(chat), 'reply-20');
        await show([chat]);
        await rest();
        expectSound();
        expect(onScreen('reply-20')).toBe(0);
        expect(timelineAtEnd(chat)).toBe(false);
    });

    test('and finding a row far back brings it into view', async () => {
        let options: TimelineFindOptions | null = null;
        const host: Partial<ChatHost> = {
            useTimelineFind: (given) => {
                options = given;

                return { open: false, bar: null, hitRows: [], currentRow: null, reveal: null };
            }
        };
        page.heightOf = mixed;
        fill(chat, repliesOf(0, 80));
        await show([chat], { host });
        await rest();

        await act(async () => {
            options!.stopFollowing();
            options!.scrollToRow(30);
        });

        await rest();
        expectSound();
        expect(onScreen('reply-30')).toBeGreaterThanOrEqual(0);
        expect(onScreen('reply-30') + mixed('reply-30')).toBeLessThanOrEqual(VIEWPORT_PX);
    });
});

describe('a thread at its end', () => {
    test('stays there while its last answer grows and while a row out of view does', async () => {
        const grown = new Map<string, number>();
        page.heightOf = (id) => grown.get(id) ?? mixed(id);
        fill(chat, repliesOf(0, 80));
        await show([chat]);
        await rest();
        const above = Number(scrollerOf().querySelector<HTMLElement>('[data-index]')!.dataset.index);

        for (const [id, height] of [
            ['reply-79', 400],
            ['reply-79', 440],
            [`reply-${above}`, 700],
            ['reply-79', 480]
        ] as const) {
            grown.set(id, height);
            await frame();
            expectSound();
            expect(distanceFromEnd()).toBe(0);
        }
    });

    test('stays there when it gets another width', async () => {
        page.heightOf = (id) => Math.round((mixed(id) * 800) / page.width);
        fill(chat, repliesOf(0, 80));
        await show([chat]);
        await rest();

        for (const width of [400, 1000]) {
            page.width = width;
            await frame();
            expectSound();
            expect(distanceFromEnd()).toBe(0);
            await rest();
            expectSound();
            expect(distanceFromEnd()).toBe(0);
        }
    });

    test('is at its end again when it comes back from hidden, with what came in meanwhile', async () => {
        page.heightOf = mixed;
        fill(chat, repliesOf(0, 80));
        await show([chat]);
        await rest();
        page.shown = false;
        await show([chat], { visible: false });
        await rest();
        await act(async () => useChats.getState().apply(scope.keyOf(chat), { type: 'item', item: repliesOf(80, 81)[0]! }));
        page.shown = true;
        await show([chat]);
        await rest();
        expectSound();
        expect(rowOf('reply-80')).not.toBeNull();
        expect(distanceFromEnd()).toBe(0);
    });
});

describe('a reader further up', () => {
    test('stays on their row while the answer grows, and while a row above them does', async () => {
        const grown = new Map<string, number>();
        page.heightOf = (id) => grown.get(id) ?? 150;
        fill(chat, repliesOf(0, 80));
        await show([chat]);
        await rest();
        await scrollTo(scrollerOf().scrollTop - 2000);
        const reading = [...scrollerOf().querySelectorAll<HTMLElement>('[data-index]')].find((row) => topOf(row) >= scrollerOf().scrollTop)!.dataset.itemId!;
        const index = Number(reading.split('-')[1]);
        const at = onScreen(reading);

        await act(async () => useChats.getState().apply(scope.keyOf(chat), { type: 'item', item: { ...repliesOf(80, 81)[0]!, streaming: true } as never }));
        await frame();
        expect(onScreen(reading)).toBe(at);

        // A picture, a code block or a diagram that gets its height late.
        grown.set(`reply-${index - 3}`, 700);
        await frame();
        expectSound();
        expect(onScreen(reading)).toBe(at);

        // A row under the one they read folds open.
        grown.set(`reply-${index + 1}`, 500);
        await frame();
        expectSound();
        expect(onScreen(reading)).toBe(at);
        expect(timelineAtEnd(chat)).toBe(false);
    });

    test('stays on their row when an older page goes in above', async () => {
        page.heightOf = () => 56;
        fill(chat, repliesOf(20, 80), 'older');
        await show([chat]);
        await rest();
        await scrollTo(1400);
        const at = onScreen('reply-46');
        await act(async () => useChats.getState().prepend(scope.keyOf(chat), 'older', { items: repliesOf(0, 20), history: { start: 0, cursor: null } }));
        await frame();
        expect(onScreen('reply-46')).toBe(at);
        await rest();
        expectSound();
        expect(onScreen('reply-46')).toBe(at);
    });

    test('scrolling up past rows never drawn before sees them in place', async () => {
        page.heightOf = mixed;
        fill(chat, repliesOf(0, 80));
        await show([chat]);
        await rest();

        for (let i = 0; i < 12; i += 1) {
            const first = [...scrollerOf().querySelectorAll<HTMLElement>('[data-index]')].find((row) => topOf(row) + row.offsetHeight > scrollerOf().scrollTop)!
                .dataset.itemId!;
            const at = onScreen(first);
            scrollerOf().scrollTop -= 250;
            await frame();
            expectSound();
            expect(onScreen(first)).toBe(at + 250);
        }
    });
});

test('another chat in the same place shows its rows, also after a reader left the end of the one before', async () => {
    page.heightOf = mixed;
    const other = `${chat}-other`;
    fill(chat, repliesOf(0, 80));
    fill(other, repliesOf(200, 280));
    await show([chat]);
    await rest();
    await show([other]);
    await rest();
    expectSound();
    expect(distanceFromEnd()).toBe(0);
    await scrollTo(1000);
    await show([chat]);
    await rest();
    expectSound();
});

describe('a thread that is drawn again', () => {
    test('stands at its end with its rows at the heights they had', async () => {
        page.heightOf = mixed;
        fill(chat, repliesOf(0, 80));
        await show([chat]);
        await rest();
        const height = scrollerOf().scrollHeight;
        await show([]);
        await show([chat]);
        expectSound();
        expect(distanceFromEnd()).toBe(0);
        expect(scrollerOf().scrollHeight).toBe(height);
    });

    for (const [what, change] of [
        ['wider', () => (page.width = 1200)],
        ['with a larger font, in another language or with other text', () => undefined]
    ] as const) {
        test(`${what} never shows a row at the height it had`, async () => {
            page.heightOf = mixed;
            fill(chat, repliesOf(0, 80));
            await show([chat]);
            await rest();
            await show([]);
            change();
            page.heightOf = (id) => 310 - mixed(id);
            await show([chat]);
            expectSound();
            expect(distanceFromEnd()).toBe(0);

            for (let i = 0; i < 12; i += 1) {
                await frame();
                expectSound();
                scrollerOf().scrollTop -= 250;
            }
        });
    }
});

describe('what opening costs', () => {
    const costOf = async (run: () => Promise<void>): Promise<Cost> => {
        page.cost = { layouts: 0, rowsRead: 0, corrections: 0, draws: 0 };
        await run();

        return page.cost;
    };

    test('one correction of the scroll, and a layout and a draw less once its heights are known', async () => {
        page.heightOf = mixed;
        fill(chat, repliesOf(0, 80));
        expect(await costOf(() => show([chat]))).toEqual({ layouts: 5, rowsRead: 15, corrections: 1, draws: 4 });
        await rest();
        await show([]);
        expect(await costOf(() => show([chat]))).toEqual({ layouts: 4, rowsRead: 13, corrections: 1, draws: 3 });
    });

    test('threads that open together lay the page out for their rows together', async () => {
        page.heightOf = mixed;
        const all = Array.from({ length: 10 }, (_, index) => `${chat}-${index}`);

        for (const id of all) {
            fill(id, repliesOf(0, 80));
        }

        const { layouts, rowsRead } = await costOf(() => show(all));
        expect(rowsRead).toBe(150);
        // A thread on its own takes five.
        expect(layouts).toBe(14);
    });
});
