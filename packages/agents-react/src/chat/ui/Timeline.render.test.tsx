import { expect, spyOn, test } from 'bun:test';
import { HOST_TASK_ORIGIN, type ChatToolItem, type ProviderInfo } from '@adecore/agent-contracts';
import { createPage } from '@adecore/editor/testing';
import { Activity, act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatThreadInfo, ChatThreadItem } from '../../chat-sink';
import { ChatHostProvider, type ChatHost, type CommandLook, type TimelineFindOptions, type ToolLook, type ToolRunCard } from '../../host/host';
import { lendPage } from '../../page-globals.fixture.test';
import { ChatScopeContext } from '../../scope';
import { IDLE_TRANSPORT, testScope } from '../../scope.fixture.test';
import { useChats } from '../../state/chats';
import { useProvidersStore } from '../../state/providers';
import { ManualResizeObserver, nameOf, renderTracker, type Fiber } from '../render-harness.fixture.test';
import { useTimelineFlash } from '../timeline-flash';
import { jumpToTimelineItem, jumpToTimelineTurn, timelineAtEnd } from '../timeline-scroll';
import { Timeline } from './Timeline';

const scope = testScope('render-test', { transport: IDLE_TRANSPORT, chats: { loadEarlier: async () => undefined } });

const KEY = scope.keyOf('chat');

const VIEWPORT = { width: 800, height: 600 };

function infoOf(activeTurnId: string | null): ChatThreadInfo {
    return {
        chatId: 'chat',
        provider: 'claude',
        cwd: '/project',
        agentSessionId: null,
        model: null,
        selection: { model: 'model' },
        runtimeMode: 'default',
        status: 'running',
        running: true,
        activeTurnId,
        slashCommands: [],
        usage: { turns: 2 },
        background: []
    } as unknown as ChatThreadInfo;
}

function threadOf(): ChatThreadItem[] {
    return [1, 2, 3].flatMap((turn): ChatThreadItem[] => [
        { id: `user-${turn}`, kind: 'user', turnId: `turn-${turn}`, createdAt: turn * 10, text: `Question ${turn}` },
        { id: `reply-${turn}`, kind: 'assistant', turnId: `turn-${turn}`, createdAt: turn * 10 + 1, text: `Answer ${turn}`, streaming: turn === 3 }
    ]);
}

function insideRowOf(fiber: Fiber, itemId: string): boolean {
    for (let node: Fiber | null = fiber; node !== null; node = node.return) {
        const item = node.memoizedProps?.item as { id: string } | undefined;

        if (nameOf(node) === 'AssistantRow' && item?.id === itemId) {
            return true;
        }
    }

    return false;
}

/* The heights a layout would give, which linkedom has not; a row is as tall as `rowHeights` says at its index. */
interface Layout {
    rowHeights: number[];
    composerHeight: number;
    clampScroll?: boolean;
}

interface Mounted {
    page: ReturnType<typeof createPage>;
    commits: Fiber[][];
    propsOf(name: string): Record<string, unknown> | null;
    /* Gives the row at `index` a new height and tells whoever observes it, as a browser would after a layout. */
    resizeRow(index: number, height: number): Promise<void>;
    stepFrame(now: number): Promise<void>;
    visibility(visible: boolean): Promise<void>;
}

interface Setup {
    items?: ChatThreadItem[];
    host?: Partial<ChatHost>;
    statusOnly?: boolean;
    info?: ChatThreadInfo;
    onLayout?(host: HTMLElement): void;
    onContentHeight?(height: number, composerHeight: number): void;
}

const NO_HOST: Partial<ChatHost> = {};

async function mounted(layout: Layout, activeTurnId: string | null, run: (mount: Mounted) => Promise<void>, setup: Setup = {}): Promise<void> {
    const page = createPage();

    const view = page.window as unknown as { Element: { prototype: object }; HTMLElement: { prototype: object } };

    const heightOf = (element: HTMLElement): number => {
        const index = element.getAttribute('data-index');

        if (index !== null) {
            return layout.rowHeights[Number(index)] ?? 0;
        }

        if (element.firstElementChild?.hasAttribute('data-composer')) {
            return layout.composerHeight;
        }

        const viewport = element.classList.contains('chat-scroll') || element.parentElement?.classList.contains('chat-column') === true;

        return viewport ? VIEWPORT.height : 0;
    };

    Object.defineProperties(view.HTMLElement.prototype, {
        offsetHeight: {
            get(this: HTMLElement) {
                return heightOf(this);
            },
            configurable: true
        },
        offsetWidth: { get: () => VIEWPORT.width, configurable: true },
        clientHeight: { get: () => VIEWPORT.height, configurable: true },
        scrollHeight: { get: () => layout.rowHeights.reduce((sum, height) => sum + height, 0) + layout.composerHeight, configurable: true }
    });

    if (layout.clampScroll) {
        const offsets = new WeakMap<HTMLElement, number>();

        Object.defineProperty(view.HTMLElement.prototype, 'scrollTop', {
            get(this: HTMLElement) {
                return offsets.get(this) ?? 0;
            },
            set(this: HTMLElement, value: number) {
                offsets.set(this, Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)));
            },
            configurable: true
        });
    }

    Object.defineProperty(view.Element.prototype, 'getBoundingClientRect', {
        value: () => ({ x: 0, y: 0, top: 0, left: 0, right: VIEWPORT.width, bottom: VIEWPORT.height, ...VIEWPORT }),
        configurable: true
    });

    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 1;

    const restoreGlobals = lendPage(page, {
        SVGElement: page.window.SVGElement,
        // No styles at all here, so a padding reads as nothing.
        getComputedStyle: page.window.getComputedStyle ?? (() => ({})),
        requestAnimationFrame: (callback: FrameRequestCallback) => {
            const id = nextFrame++;
            frames.set(id, callback);

            return id;
        },
        cancelAnimationFrame: (id: number) => {
            frames.delete(id);
        },
        ResizeObserver: ManualResizeObserver
    });

    const root = createRoot(page.host);
    const tracker = renderTracker(page.host);
    const commits: Fiber[][] = [];

    try {
        useChats.getState().forget(KEY);

        if (setup.statusOnly) {
            useChats.getState().status(KEY, setup.info ?? infoOf(activeTurnId));
        } else {
            useChats.getState().reset(KEY, setup.info ?? infoOf(activeTurnId), setup.items ?? threadOf());
        }

        const visibility = async (visible: boolean): Promise<void> =>
            act(async () =>
                root.render(
                    <ChatHostProvider host={setup.host ?? NO_HOST}>
                        <ChatScopeContext.Provider value={scope}>
                            <Activity mode={visible ? 'visible' : 'hidden'}>
                                <div className="chat-column">
                                    <Profiler
                                        id="timeline"
                                        onRender={() => {
                                            commits.push(tracker.rendered());
                                            setup.onLayout?.(page.host);
                                        }}
                                    >
                                        <Timeline chatId="chat" composer={<div data-composer />} onContentHeight={setup.onContentHeight} />
                                    </Profiler>
                                </div>
                            </Activity>
                        </ChatScopeContext.Provider>
                    </ChatHostProvider>
                )
            );

        await visibility(true);
        commits.length = 0;

        const resizeRow = async (index: number, height: number): Promise<void> => {
            layout.rowHeights[index] = height;
            const row = page.host.querySelector(`[data-index="${index}"]`)!;
            await act(async () => ManualResizeObserver.resized(row, VIEWPORT.width, height));
        };

        const stepFrame = async (now: number): Promise<void> => {
            const batch = [...frames.entries()];
            frames.clear();

            await act(async () => {
                for (const [, callback] of batch) {
                    callback(now);
                }
            });
        };

        await run({ page, commits, propsOf: tracker.propsOf, resizeRow, stepFrame, visibility });
    } finally {
        await act(async () => root.unmount());
        ManualResizeObserver.all.clear();
        useChats.getState().forget(KEY);
        restoreGlobals();
    }
}

for (const [where, activeTurnId] of [
    ['the last row of the thread', null],
    ['above the row that says its turn is working', 'turn-3']
] as const) {
    test(`a streamed word commits only the row of the reply it grows, with that reply ${where}`, async () => {
        await mounted({ rowHeights: [60, 60, 60, 60, 60, 60, 40], composerHeight: 0 }, activeTurnId, async ({ page, commits, stepFrame }) => {
            expect(page.host.querySelectorAll('[data-item-id]').length).toBeGreaterThanOrEqual(6);
            await stepFrame(0);
            let now = 0;

            for (const word of [' and', ' then', ' more']) {
                await act(async () => useChats.getState().apply(KEY, { type: 'delta', itemId: 'reply-3', text: word }));
                now += 100;
                await stepFrame(now);
            }

            expect(commits).toHaveLength(3);

            for (const rendered of commits) {
                expect(rendered.filter((fiber) => !insideRowOf(fiber, 'reply-3')).map(nameOf)).toEqual([]);
                expect(rendered.filter((fiber) => nameOf(fiber) === 'AssistantRow')).toHaveLength(1);
            }
        });
    });
}

test('a word that adds a line moves the end of the thread down without drawing its other rows again', async () => {
    await mounted({ rowHeights: [60, 60, 60, 60, 60, 60], composerHeight: 0 }, null, async ({ page, commits, resizeRow, stepFrame }) => {
        const scroller = page.host.querySelector('.chat-scroll') as HTMLElement;
        await stepFrame(0);
        await act(async () => useChats.getState().apply(KEY, { type: 'delta', itemId: 'reply-3', text: ' and a word that wraps' }));
        await stepFrame(100);
        await resizeRow(5, 80);
        expect(scroller.scrollTop).toBe(scroller.scrollHeight);
        expect(commits.flat().some((fiber) => nameOf(fiber) === 'Timeline')).toBe(true);
        const rows = ['ThreadRow', 'RowContainer', 'MarkableRow', 'Row', 'UserRow', 'MessageActions', 'BookmarkMarker'];

        expect(
            commits
                .flat()
                .filter((fiber) => rows.includes(nameOf(fiber) ?? ''))
                .map(nameOf)
        ).toEqual([]);

        expect(commits.flat().filter((fiber) => nameOf(fiber) === 'AssistantRow')).toHaveLength(1);
    });
});

test('a tool that starts while a reply streams draws only the rows of the turn it runs in', async () => {
    await mounted({ rowHeights: [60, 60, 60, 60, 60, 60, 40, 40], composerHeight: 0 }, 'turn-3', async ({ commits }) => {
        const tool: ChatThreadItem = {
            id: 'tool-3',
            kind: 'tool',
            createdAt: 32,
            turnId: 'turn-3',
            toolUseId: 'tool-3',
            name: 'Read',
            input: { file_path: 'a.ts' },
            output: '',
            state: 'running',
            parentToolUseId: null
        };

        await act(async () => useChats.getState().apply(KEY, { type: 'delta', itemId: 'reply-3', text: ' and' }));
        await act(async () => useChats.getState().apply(KEY, { type: 'item', item: tool }));

        const drawn = commits
            .flat()
            .filter((fiber) => nameOf(fiber) === 'ThreadRow')
            .map((fiber) => (fiber.memoizedProps!.row as { id: string }).id);

        expect(drawn.filter((id) => /-[12]$/.test(id))).toEqual([]);
    });
});

/* The composer, the box measured around it, the layer that holds it over the thread, and the space under the thread. */
function composerParts(page: ReturnType<typeof createPage>) {
    const composer = page.host.querySelector('[data-composer]')!;
    const scroller = page.host.querySelector('.chat-scroll') as HTMLElement;

    return {
        composer,
        scroller,
        measured: composer.parentElement!,
        layer: composer.parentElement!.parentElement!,
        spacer: scroller.firstElementChild!.lastElementChild as HTMLElement
    };
}

test('a composer that grows after the first paint makes room under the thread and is pinned to the end, before React draws again', async () => {
    const layout = { rowHeights: Array(12).fill(100), composerHeight: 80, clampScroll: true };

    await mounted(layout, null, async ({ page }) => {
        const { scroller, measured, spacer } = composerParts(page);
        expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);

        layout.composerHeight = 150;
        // Outside act, so nothing React schedules from the observer has run when the page would paint.
        ManualResizeObserver.resized(measured, VIEWPORT.width, 150);

        expect(spacer.style.height).toBe('150px');
        expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight);
    });
});

test('the composer lies over the thread outside its scroller, so the thread bounces at its end without it', async () => {
    await mounted({ rowHeights: Array(12).fill(100), composerHeight: 80 }, null, async ({ page }) => {
        const { composer, scroller, layer, spacer } = composerParts(page);

        expect(scroller.contains(composer)).toBe(false);
        expect(layer.style.position).toBe('absolute');
        expect(Number.parseFloat(layer.style.bottom)).toBe(0);
        expect(spacer.style.height).toBe('80px');
        // After the thread in the document, so Tab reaches the composer once the thread is behind it.
        expect([...page.host.querySelectorAll('.chat-scroll, [data-composer]')]).toEqual([scroller, composer]);
    });
});

test('a wheel over the composer scrolls the thread under it', async () => {
    await mounted({ rowHeights: Array(12).fill(100), composerHeight: 80, clampScroll: true }, null, async ({ page }) => {
        const { composer, scroller } = composerParts(page);
        const end = scroller.scrollTop;
        const wheel = Object.assign(new page.window.Event('wheel', { bubbles: true }), { deltaX: 0, deltaY: -120, deltaMode: 0 });

        await act(async () => {
            composer.dispatchEvent(wheel);
        });

        expect(scroller.scrollTop).toBe(end - 120);
    });
});

test('a composer taller than the frame covers it and scrolls by itself, leaving the thread no room under it', async () => {
    await mounted({ rowHeights: Array(12).fill(100), composerHeight: VIEWPORT.height }, null, async ({ page }) => {
        const { composer, scroller, layer, spacer } = composerParts(page);

        expect(scroller.contains(composer)).toBe(false);
        expect(layer.style.position).toBe('absolute');
        expect(Number.parseFloat(layer.style.inset)).toBe(0);
        expect(layer.style.overflowY).toBe('auto');
        expect(spacer.style.height).toBe('0px');
    });
});

test('growing a reply cannot hide earlier rows while the thread still fits without scrolling', async () => {
    const items: ChatThreadItem[] = Array.from({ length: 20 }, (_, index) => ({
        id: `reply-${index}`,
        kind: 'assistant',
        turnId: null,
        createdAt: index + 1,
        text: `Reply ${index}`,
        streaming: index === 19
    }));

    await mounted(
        { rowHeights: Array(20).fill(10), composerHeight: 80, clampScroll: true },
        null,
        async ({ page, resizeRow }) => {
            const scroller = page.host.querySelector('.chat-scroll') as HTMLElement;

            for (let height = 40; height <= 310; height += 30) {
                await resizeRow(19, height);
                expect(scroller.scrollHeight).toBeLessThan(scroller.clientHeight);
                expect(scroller.scrollTop).toBe(0);
                expect(page.host.querySelector('[data-item-id="reply-0"]')).not.toBeNull();
            }

            expect(useChats.getState().byKey[KEY]?.order).toHaveLength(20);
        },
        { items }
    );
});

test('loading an older page keeps the reader on the same message', async () => {
    const items: ChatThreadItem[] = Array.from({ length: 40 }, (_, index) => ({
        id: `paged-${index}`,
        kind: 'assistant',
        turnId: null,
        createdAt: index + 1,
        text: `Reply ${index}`,
        streaming: false
    }));

    const layout = { rowHeights: Array(20).fill(56), composerHeight: 0, clampScroll: true };

    await mounted(
        layout,
        null,
        async ({ page }) => {
            const scroller = page.host.querySelector('.chat-scroll') as HTMLElement;
            await act(async () => useChats.getState().reset(KEY, infoOf(null), items.slice(20), { history: { start: 20, cursor: 'g:20' }, pending: [] }));

            await act(async () => {
                scroller.scrollTop = 280;
                scroller.dispatchEvent(new page.window.Event('scroll', { bubbles: true }));
            });

            expect(page.host.querySelector('[data-item-id="paged-25"]')).not.toBeNull();
            layout.rowHeights.unshift(...Array(20).fill(56));
            await act(async () => useChats.getState().prepend(KEY, 'g:20', { items: items.slice(0, 20), history: { start: 0, cursor: null } }));
            expect(scroller.scrollTop).toBe(1400);
            await act(async () => scroller.dispatchEvent(new page.window.Event('scroll', { bubbles: true })));
            expect(page.host.querySelector('[data-item-id="paged-25"]')).not.toBeNull();
        },
        { items: items.slice(20) }
    );
});

for (const [what, jump] of [
    ['a message', () => jumpToTimelineItem(KEY, 'reply-3')],
    ['a turn', () => jumpToTimelineTurn(KEY, 'turn-old', 'prompt')]
] as const) {
    test(`a jump to ${what} on a page that fails to load says so and is over`, async () => {
        const items: ChatThreadItem[] = Array.from({ length: 20 }, (_, index) => ({
            id: `reply-${index + 20}`,
            kind: 'assistant',
            turnId: null,
            createdAt: index + 21,
            text: `Reply ${index + 20}`,
            streaming: false
        }));

        const toasts: unknown[] = [];
        const load = spyOn(scope.chats, 'loadEarlier').mockImplementation(() => Promise.reject(new Error('No answer')));

        try {
            await mounted(
                { rowHeights: Array(21).fill(56), composerHeight: 0, clampScroll: true },
                null,
                async () => {
                    await act(async () => useChats.getState().reset(KEY, infoOf(null), items, { history: { start: 20, cursor: 'g:20' }, pending: [] }));
                    // The thread itself asks for the page near its top as well.
                    load.mockClear();
                    await act(async () => void jump());
                    expect(load).toHaveBeenCalledTimes(1);
                    expect(toasts).toEqual([{ kind: 'error', title: 'Could not load earlier messages', description: 'No answer' }]);

                    await act(async () => useChats.getState().apply(KEY, { type: 'item', item: { ...items[0]!, id: 'reply-40', createdAt: 41 } }));
                    expect(load).toHaveBeenCalledTimes(1);
                },
                { items, host: { notify: (toast) => void toasts.push(toast) } }
            );
        } finally {
            load.mockRestore();
        }
    });
}

test('the strip follows a message coming out from under the composer while the reader scrolls inside a long reply', async () => {
    // The second message is in the virtualizer's range the whole time, so only the scroll itself can tell the strip.
    await mounted({ rowHeights: [60, 3000, 400, 3000, 60, 60, 40], composerHeight: 150 }, null, async ({ page, propsOf }) => {
        const scroller = page.host.querySelector('.chat-scroll') as HTMLElement;

        const scrollTo = async (top: number): Promise<void> => {
            scroller.scrollTop = top;

            // linkedom has no capture phase, so the event bubbles to the root where React listens for it.
            await act(async () => {
                scroller.dispatchEvent(new page.window.Event('scroll', { bubbles: true }));
            });
        };

        await scrollTo(2500);
        expect(propsOf('Scrubber')).toMatchObject({ firstInView: 0, lastInView: 0 });
        await scrollTo(2700);
        expect(propsOf('Scrubber')).toMatchObject({ firstInView: 0, lastInView: 1 });
    });
});

/* An invented CLI with ids of its own, which the host names. */
const ORBIT: CommandLook = {
    program: 'orbit',
    brand: 'Orbit',
    Mark: ({ size }) => <svg data-mark="orbit" width={size} height={size} />,
    describe: ([area]) =>
        area === undefined
            ? null
            : { label: area === 'probe' ? 'Probe' : 'Link', detailFrom: 1, group: { key: area, sentence: (count) => `Used Orbit ${area} ${count} times` } },
    useNames: () => (word, option) => (word === 'probe-1' && option === null ? { name: 'Main Deck' } : null)
};

const LOOKS_HOST: Partial<ChatHost> = { commandLooks: [ORBIT] };

/* A call of the CLI, a run of two, and a plain shell call, each on a line of its own between replies. */
function shellThread(): ChatThreadItem[] {
    const bash = (id: string, command: string, createdAt: number): ChatThreadItem => ({
        id,
        kind: 'tool',
        createdAt,
        turnId: null,
        toolUseId: id,
        name: 'Bash',
        input: { command },
        output: '',
        state: 'done',
        parentToolUseId: null
    });

    const reply = (id: string, createdAt: number): ChatThreadItem => ({ id, kind: 'assistant', turnId: null, createdAt, text: 'Done.', streaming: false });

    return [
        bash('probe', 'sleep 1; orbit probe launch probe-1 --wait 5 2>&1 | grep ok', 1),
        reply('reply-1', 2),
        bash('link-a', 'orbit link new a', 3),
        bash('link-b', 'orbit link new b', 4),
        reply('reply-2', 5),
        bash('plain', 'ls -la', 6)
    ];
}

/* The text of each tool line without its time, the brand in asterisks and what only a screen reader reads in parentheses. */
function linesOf(host: HTMLElement): string[] {
    return [...host.querySelectorAll('.group\\/line')].map((line) => {
        const copy = line.cloneNode(true) as HTMLElement;
        copy.querySelector('time')?.remove();

        for (const bold of copy.querySelectorAll('.font-medium')) {
            bold.textContent = `*${bold.textContent}*`;
        }

        for (const hidden of copy.querySelectorAll('.sr-only')) {
            hidden.textContent = `(${hidden.textContent})`;
        }

        return copy.textContent ?? '';
    });
}

test('tool groups keep the host program branding, and opening a single call reveals its details', async () => {
    await mounted(
        { rowHeights: [40, 60, 40, 60, 40], composerHeight: 0 },
        null,
        async ({ page }) => {
            expect(linesOf(page.host)).toEqual(['*Orbit* Probelaunch Main Deck(probe-1) --wait 5+ sleep, grep', 'Used Orbit link 2 times', '*Command*ls -la']);
            expect(page.host.querySelectorAll('[data-mark="orbit"]')).toHaveLength(2);
            const group = page.host.querySelectorAll<HTMLButtonElement>('[aria-expanded="false"]')[1]!;
            await act(async () => group.click());
            expect(group.getAttribute('aria-expanded')).toBe('true');
            expect(linesOf(page.host).filter((line) => line.startsWith('*Orbit* Link'))).toHaveLength(2);
        },
        { items: shellThread(), host: LOOKS_HOST }
    );
});

test('a turn that only compacted shows the divider, and no line of how long it worked', async () => {
    const items: ChatThreadItem[] = [
        { id: 'turn-c', kind: 'turn', turnId: 'turn-c', createdAt: 1000, state: 'done', endedAt: 17_000, costUsd: 0.05 },
        { id: 'user-c', kind: 'user', turnId: 'turn-c', createdAt: 1000, text: '/compact' },
        { id: 'compaction-c', kind: 'compaction', turnId: 'turn-c', createdAt: 16_000, preTokens: 54_266 }
    ];

    await mounted(
        { rowHeights: [40, 40], composerHeight: 0 },
        null,
        async ({ page }) => {
            const text = page.host.textContent ?? '';
            expect(text).toContain('Context compacted from');
            expect(text).not.toContain('Worked');
        },
        { items }
    );
});

const FUTURE_ITEMS: ChatThreadItem[] = [
    { id: 'user-u', kind: 'user', turnId: null, createdAt: 900, text: 'Go on' },
    { kind: 'unknown', id: 'future-1', createdAt: 1000, turnId: null, raw: { id: 'future-1', kind: 'future-kind', createdAt: 1000, turnId: null } },
    {
        kind: 'unknown',
        id: 'approval-2',
        createdAt: 1001,
        turnId: null,
        raw: { id: 'approval-2', kind: 'approval', createdAt: 1001, turnId: null, decision: 'pending', allowAlways: { label: 'Always' } }
    }
];

test('an item of a newer host keeps its place, and a request of one that still waits says where to answer it', async () => {
    await mounted(
        { rowHeights: [40, 40, 40], composerHeight: 0 },
        null,
        async ({ page }) => {
            const text = page.host.textContent ?? '';
            const seen = text.indexOf('Update the app to see this.');
            const waiting = text.indexOf('Answer this on the machine, or update the app to answer here.');
            expect(text.indexOf('Go on')).toBeLessThan(seen);
            expect(seen).toBeLessThan(waiting);
        },
        { items: FUTURE_ITEMS }
    );
});

test('an item of a newer host speaks in the words the host gives', async () => {
    const host: Partial<ChatHost> = { useUnknownItemWords: () => ({ item: 'Update the desktop app to see this.', request: 'Answer it on the machine.' }) };

    await mounted(
        { rowHeights: [40, 40, 40], composerHeight: 0 },
        null,
        async ({ page }) => {
            const text = page.host.textContent ?? '';
            expect(text).toContain('Update the desktop app to see this.');
            expect(text).toContain('Answer it on the machine.');
        },
        { items: FUTURE_ITEMS, host }
    );
});

test('a compaction marker names both sizes where the CLI named them, and leaves out the one it did not', async () => {
    const items: ChatThreadItem[] = [
        { id: 'turn-c', kind: 'turn', turnId: 'turn-c', createdAt: 1000, state: 'done', endedAt: 17_000, costUsd: 0 },
        { id: 'compaction-c', kind: 'compaction', turnId: 'turn-c', createdAt: 16_000, preTokens: 123_323, postTokens: 86_425 },
        { id: 'turn-d', kind: 'turn', turnId: 'turn-d', createdAt: 20_000, state: 'done', endedAt: 21_000, costUsd: 0 },
        { id: 'compaction-d', kind: 'compaction', turnId: 'turn-d', createdAt: 20_500, preTokens: null, postTokens: 8603 }
    ];

    await mounted(
        { rowHeights: [40, 40], composerHeight: 0 },
        null,
        async ({ page }) => {
            const text = page.host.textContent ?? '';
            expect(text).toMatch(/Context compacted from 123.*K to 86.*K tokens/);
            expect(text).toMatch(/Context compacted to 8.*K tokens/);
        },
        { items }
    );
});

test('without looks every shell run reads as a command group', async () => {
    await mounted(
        { rowHeights: [40, 60, 40, 60, 40], composerHeight: 0 },
        null,
        async ({ page }) => {
            expect(linesOf(page.host)).toEqual(['*Command*sleep 1; orbit probe launch probe-1 --wait 5 2>&1 | grep ok', '2 commands', '*Command*ls -la']);
            expect(page.host.querySelector('[data-mark]')).toBeNull();
        },
        { items: shellThread() }
    );
});

test('a call of a tool look reads as its tool, with the host names for its values', async () => {
    const PROBES: ToolLook = {
        server: 'orbit',
        brand: 'Orbit',
        Mark: ({ size }) => <svg data-mark="orbit" width={size} height={size} />,
        describe: (name) => (name === 'probe_launch' ? { label: 'Probe', lead: 'launch' } : null),
        useNames: () => (word, option) => (word === 'probe-1' && option === 'probe' ? { name: 'Main Deck' } : null)
    };

    const call: ChatThreadItem = {
        id: 'probe',
        kind: 'tool',
        createdAt: 1,
        turnId: null,
        toolUseId: 'probe',
        name: 'mcp__orbit__probe_launch',
        input: { probe: 'probe-1', wait: 5 },
        output: '',
        state: 'done',
        parentToolUseId: null
    };

    await mounted(
        { rowHeights: [40], composerHeight: 0 },
        null,
        async ({ page }) => {
            expect(linesOf(page.host)).toContain('*Orbit* Probelaunch probe=Main Deck(probe-1) wait=5');
            expect(page.host.querySelectorAll('[data-mark="orbit"]').length).toBeGreaterThan(0);
        },
        { items: [call], host: { toolLooks: [PROBES] } }
    );
});

test('a value a tool look names as a reference is the reference chip, which opens what it points at', async () => {
    const opened: string[] = [];

    const PROBES: ToolLook = {
        server: 'orbit',
        brand: 'Orbit',
        Mark: ({ size }) => <svg data-mark="orbit" width={size} height={size} />,
        describe: () => ({ label: 'Probe', lead: 'launch' }),
        useNames: () => (word) => (word === 'deck-1' ? { name: 'Old Deck', reference: word } : null)
    };

    const call: ChatThreadItem = {
        id: 'probe',
        kind: 'tool',
        createdAt: 1,
        turnId: null,
        toolUseId: 'probe',
        name: 'mcp__orbit__probe_launch',
        input: { node_id: 'deck-1' },
        output: '',
        state: 'done',
        parentToolUseId: null
    };

    const host: Partial<ChatHost> = {
        toolLooks: [PROBES],
        useReferables: () => ({ items: [{ id: 'deck-1', name: 'Main Deck', kind: 'note', group: 'canvas' }], chatsOnly: false }),
        openReference: (_scopeId, id) => opened.push(id)
    };

    await mounted(
        { rowHeights: [40], composerHeight: 0 },
        null,
        async ({ page }) => {
            const chip = page.host.querySelector<HTMLElement>('.group\\/line [data-chip="reference"]')!;
            expect(chip.getAttribute('data-chip-value')).toBe('deck-1');
            expect(chip.textContent).toBe('#Main Deck');
            const line = chip.closest('button')!;
            expect(line.getAttribute('aria-expanded')).toBe('false');
            await act(async () => chip.click());
            expect(opened).toEqual(['deck-1']);
            expect(line.getAttribute('aria-expanded')).toBe('false');
        },
        { items: [call], host }
    );
});

test('a failed call leaves its group and its line in their own tone and says so in a mark of its own', async () => {
    const link = (id: string, state: 'done' | 'error', createdAt: number): ChatThreadItem => ({
        id,
        kind: 'tool',
        createdAt,
        turnId: null,
        toolUseId: id,
        name: 'Bash',
        input: { command: `orbit link new ${id}` },
        output: '',
        state,
        parentToolUseId: null
    });

    await mounted(
        { rowHeights: [40], composerHeight: 0 },
        null,
        async ({ page }) => {
            const group = page.host.querySelector<HTMLButtonElement>('[aria-expanded="false"]')!;
            expect(linesOf(page.host)).toEqual(['Used Orbit link 3 times2 failed']);
            expect(group.className).not.toContain('text-status-error');
            expect(group.querySelector('.text-status-error')?.textContent).toBe('2 failed');
            await act(async () => group.click());
            const failed = [...page.host.querySelectorAll<HTMLElement>('[data-find-item] .group\\/line')].filter((line) =>
                line.textContent?.endsWith('failed')
            );
            expect(failed).toHaveLength(2);
            expect(failed.map((line) => line.className.includes('text-status-error'))).toEqual([false, false]);
            expect(failed.map((line) => line.querySelector('span.text-status-error:last-of-type')?.textContent)).toEqual(['failed', 'failed']);
        },
        { items: [link('a', 'error', 1), link('b', 'done', 2), link('c', 'error', 3)], host: LOOKS_HOST }
    );
});

test('a jump to a call that gave way to the row of its task, or to a request a limit refused, lands on the row that stands for it', async () => {
    const callOf = (id: string): ChatToolItem => ({
        id,
        kind: 'tool',
        createdAt: 1,
        turnId: 't',
        toolUseId: id,
        name: 'mcp__orbit__crew_start',
        input: {},
        output: 'task-1',
        state: 'done',
        parentToolUseId: null
    });

    const turn: ChatThreadItem = { id: 't', kind: 'turn', createdAt: 0, turnId: 't', state: 'done', endedAt: 9, costUsd: 0 };
    const other: ChatThreadItem = { ...callOf('other'), name: 'Bash', input: { command: 'ls' } };
    const reply: ChatThreadItem = { id: 'reply', kind: 'assistant', createdAt: 8, turnId: 't', text: 'Under way.', streaming: false };

    const task: ChatThreadItem = {
        id: 'task-task-1',
        kind: 'subagent',
        createdAt: 2,
        turnId: 't',
        toolUseId: 'task-task-1',
        description: 'Check the deck',
        subagentType: null,
        prompt: null,
        background: true,
        status: 'running',
        startedAt: 2,
        finishedAt: null,
        summary: null,
        result: null,
        usage: null,
        lastTool: null,
        itemsTruncated: false,
        origin: HOST_TASK_ORIGIN
    };

    const refused: ChatThreadItem = {
        id: 'refused',
        kind: 'note',
        createdAt: 10,
        turnId: null,
        level: 'error',
        text: 'The request failed: rate limit',
        limit: { kind: 'usage' },
        parentToolUseId: 'task-task-1'
    };

    const limit = { kind: 'usage' as const };

    const gathered: ChatThreadItem[] = [
        { id: 't2', kind: 'turn', createdAt: 11, turnId: 't2', state: 'error', endedAt: 12, costUsd: 0, limit },
        { id: 't2-error', kind: 'note', createdAt: 12, turnId: 't2', level: 'error', text: 'Usage limit', limit }
    ];

    const CREW: ToolLook = {
        server: 'orbit',
        Mark: () => null,
        describe: (label) => ({ label }),
        openedTasks: ({ output }) => (output === null ? null : [output])
    };

    let missing = 0;

    await mounted(
        { rowHeights: [40, 40, 56, 40], composerHeight: 0 },
        null,
        async () => {
            await act(async () => {
                jumpToTimelineItem(KEY, 'start', { flash: true, onMissing: () => missing++ });
            });

            expect(useTimelineFlash.getState().target?.rowId).toBe('task-task-1');

            await act(async () => {
                jumpToTimelineTurn(KEY, 't2', 'prompt');
            });

            expect(useTimelineFlash.getState().target?.rowId).toBe('limit-refused');

            await act(async () => {
                jumpToTimelineItem(KEY, 'other', { flash: true, onMissing: () => missing++ });
            });

            expect(useTimelineFlash.getState().target?.rowId).not.toBe('limit-refused');

            await act(async () => {
                jumpToTimelineItem(KEY, 'refused', { flash: true, onMissing: () => missing++ });
            });

            expect(useTimelineFlash.getState().target?.rowId).toBe('limit-refused');
            expect(missing).toBe(0);
        },
        { items: [turn, other, callOf('start'), task, reply, refused, ...gathered], host: { toolLooks: [CREW] } }
    );
});

for (const welcomes of [false, true]) {
    test(`an existing chat waits for history with welcome ${welcomes}, including live events before the empty attach result`, async () => {
        await mounted(
            { rowHeights: [60], composerHeight: 80 },
            null,
            async ({ page }) => {
                const composer = page.host.querySelector('[data-composer]');
                let missing = 0;

                await act(async () => {
                    jumpToTimelineItem(KEY, 'not-in-history', {
                        onMissing: () => {
                            missing++;
                        }
                    });
                });

                expect(missing).toBe(0);
                expect(page.host.querySelector('[role="status"]')?.textContent).toContain('Loading conversation');
                expect(page.host.textContent).not.toContain('is ready');
                await act(async () => useChats.getState().apply(KEY, { type: 'item', item: threadOf()[0]! }));
                expect(page.host.querySelector('[role="status"]')).not.toBeNull();
                expect(page.host.querySelector('[data-item-id]')).toBeNull();
                expect(missing).toBe(0);
                await act(async () => useChats.getState().reset(KEY, infoOf(null), []));
                expect(page.host.querySelector('[role="status"]')).toBeNull();
                expect(page.host.textContent).toContain('is ready');
                expect(missing).toBe(1);
                expect(page.host.querySelector('[data-composer]')).toBe(composer);
            },
            { statusOnly: true, host: { useWelcome: () => welcomes } }
        );
    });
}

test('a genuinely new chat keeps its greeting and composer before its empty history arrives', async () => {
    await mounted(
        { rowHeights: [], composerHeight: 80 },
        null,
        async ({ page }) => {
            expect(page.host.querySelector('[role="status"]')).toBeNull();
            expect(page.host.querySelector('[data-composer]')).not.toBeNull();
            expect(page.host.textContent).not.toContain('is ready');
        },
        { statusOnly: true, info: { ...infoOf(null), usage: { turns: 0 } } as ChatThreadInfo, host: { useWelcome: () => true } }
    );
});

test('a welcome holds the composer in flow under the greeting, and the first message lays the same composer over the thread', async () => {
    await mounted(
        { rowHeights: [60, 60, 60, 60, 60, 60], composerHeight: 80 },
        null,
        async ({ page }) => {
            const before = composerParts(page);
            expect(before.scroller.contains(before.composer)).toBe(false);
            expect(before.layer.style.position).toBe('relative');
            expect(before.spacer.style.height).toBe('0px');

            await act(async () => useChats.getState().reset(KEY, infoOf(null), threadOf()));

            const after = composerParts(page);
            expect(after.composer).toBe(before.composer);
            expect(after.layer.style.position).toBe('absolute');
            expect(after.spacer.style.height).toBe('80px');
        },
        { statusOnly: true, info: { ...infoOf(null), usage: { turns: 0 } } as ChatThreadInfo, host: { useWelcome: () => true } }
    );
});

for (const cached of [true, false]) {
    test(`the first visible populated layout has measured row positions (${cached ? 'cached' : 'initial history'})`, async () => {
        const items = Array.from(
            { length: 12 },
            (_, index) =>
                ({
                    id: `answer-${index}`,
                    kind: 'assistant',
                    turnId: null,
                    createdAt: index,
                    text: `Answer ${index}`,
                    streaming: false
                }) as ChatThreadItem
        );

        const layouts: Array<Array<{ top: number; height: number }>> = [];

        await mounted(
            { rowHeights: items.map(() => 300), composerHeight: 120 },
            null,
            async ({ page }) => {
                if (!cached) {
                    await act(async () => useChats.getState().reset(KEY, infoOf(null), items));
                }

                expect(layouts.length).toBeGreaterThan(0);

                for (const layout of layouts) {
                    for (let index = 1; index < layout.length; index++) {
                        expect(layout[index]!.top).toBeGreaterThanOrEqual(layout[index - 1]!.top + layout[index - 1]!.height);
                    }
                }

                const scroller = page.host.querySelector('.chat-scroll') as HTMLElement;
                expect(scroller.scrollTop).toBe(scroller.scrollHeight);
            },
            {
                items,
                statusOnly: !cached,
                onLayout: (host) => {
                    const elements = [...host.querySelectorAll<HTMLElement>('[data-index]')];

                    if (elements.length === 0 || elements[0]!.parentElement?.style.visibility === 'hidden') {
                        return;
                    }

                    layouts.push(
                        elements.map((element) => ({
                            top: Number(/translateY\(([-\d.]+)px\)/.exec(element.style.transform)?.[1]),
                            height: element.offsetHeight
                        }))
                    );
                }
            }
        );
    });
}

test("the thread's height reaches its host only once its rows are laid out, and again when one grows", async () => {
    const heights: number[] = [];
    const composers = new Set<number>();

    await mounted(
        { rowHeights: [60, 90, 120], composerHeight: 80 },
        null,
        async ({ resizeRow }) => {
            expect(heights.at(-1)).toBe(270);
            await resizeRow(2, 200);
            expect(heights.at(-1)).toBe(350);
        },
        {
            onContentHeight: (height, composerHeight) => {
                heights.push(height);
                composers.add(composerHeight);
            }
        }
    );

    // Never the estimate of the rows before they were measured, and never the composer in it.
    expect(heights.every((height) => height === 270 || height === 350)).toBe(true);
    expect(composers.has(80)).toBe(true);
});

test('cached history remains visible when a later failed status arrives', async () => {
    await mounted({ rowHeights: [60, 60, 60, 60, 60, 60], composerHeight: 80 }, null, async ({ page }) => {
        const composer = page.host.querySelector('[data-composer]');
        await act(async () => useChats.getState().status(KEY, { ...infoOf(null), status: 'error', running: false }));
        expect(page.host.querySelector('[role="status"]')).toBeNull();
        expect(page.host.textContent).toContain('Answer 1');
        expect(page.host.querySelector('[data-composer]')).toBe(composer);
    });
});

test('a retained reading position republishes its jump-to-end state after Activity reveals the thread', async () => {
    await mounted({ rowHeights: Array(6).fill(200), composerHeight: 0, clampScroll: true }, null, async ({ page, visibility }) => {
        const scroller = page.host.querySelector('.chat-scroll') as HTMLElement;

        await act(async () => {
            scroller.scrollTop = 200;
            scroller.dispatchEvent(new page.window.Event('scroll', { bubbles: true }));
        });

        expect(timelineAtEnd('chat')).toBe(false);
        await visibility(false);
        await visibility(true);
        expect(page.host.querySelector('.chat-scroll')).toBe(scroller);
        expect(timelineAtEnd('chat')).toBe(false);
    });
});

test('a message of a chat whose provider cannot fork offers a fork once another provider can take it', async () => {
    const provider = (kind: string, fork: boolean) => ({ kind, installed: true, capabilities: { chat: true, fork } }) as unknown as ProviderInfo;
    const turn: ChatThreadItem = { id: 'turn-1', kind: 'turn', turnId: 'turn-1', createdAt: 1, state: 'done', endedAt: 2, costUsd: 0 };
    const setup = { items: [turn, ...threadOf().slice(0, 2)], info: { ...infoOf(null), provider: 'plain' }, host: { fork: () => undefined } };

    try {
        await mounted(
            { rowHeights: [60, 60, 60], composerHeight: 0 },
            null,
            async ({ page }) => {
                const offered = () => page.host.querySelectorAll('[aria-label="Fork from here"]').length;
                await act(async () => useProvidersStore.getState().setProviders(scope.id, [provider('plain', false)]));
                expect(offered()).toBe(0);
                await act(async () => useProvidersStore.getState().setProviders(scope.id, [provider('plain', false), provider('claude', true)]));
                expect(offered()).toBeGreaterThan(0);
            },
            setup
        );
    } finally {
        useProvidersStore.getState().forget(scope.id);
    }
});

test('usage ticks on chat status do not re-render Timeline or MessageActions', async () => {
    await mounted({ rowHeights: [60, 60, 60, 60, 60, 60, 40], composerHeight: 0 }, 'turn-3', async ({ commits }) => {
        await act(async () => {
            useChats.getState().status(KEY, {
                ...infoOf('turn-3'),
                usage: { turns: 2, inputTokens: 4200, outputTokens: 900, costUsd: 0.12 }
            } as unknown as ChatThreadInfo);
        });

        expect(commits.flat().filter((fiber) => nameOf(fiber) === 'Timeline' || nameOf(fiber) === 'MessageActions')).toEqual([]);
    });
});

test('a structural update in the live turn does not re-render an earlier app-card row', async () => {
    let cardRenders = 0;

    const cards = [
        {
            id: 'early-card',
            at: 15,
            render: () => {
                cardRenders += 1;

                return <div data-card="early">Early card</div>;
            }
        }
    ];

    const host: Partial<ChatHost> = {
        useThreadCards: () => cards
    };

    await mounted(
        { rowHeights: [60, 60, 40, 60, 60, 60, 60, 40, 40], composerHeight: 0 },
        'turn-3',
        async ({ commits }) => {
            const initialRenders = cardRenders;
            expect(initialRenders).toBeGreaterThan(0);

            const tool: ChatThreadItem = {
                id: 'tool-live',
                kind: 'tool',
                createdAt: 35,
                turnId: 'turn-3',
                toolUseId: 'tool-live',
                name: 'Read',
                input: { file_path: 'a.ts' },
                output: '',
                state: 'running',
                parentToolUseId: null
            };

            await act(async () => useChats.getState().apply(KEY, { type: 'item', item: tool }));

            const drawnCards = commits
                .flat()
                .filter((fiber) => nameOf(fiber) === 'ThreadRow' && (fiber.memoizedProps?.row as { id: string } | undefined)?.id === 'app-card-early-card');

            expect(drawnCards).toEqual([]);
            expect(cardRenders).toBe(initialRenders);
        },
        { host }
    );
});

test('a call opened to watch its output stays open while others join it and once it settles', async () => {
    const call = (id: string, state: 'done' | 'running'): ChatThreadItem => ({
        id,
        kind: 'tool',
        createdAt: 40,
        turnId: 'turn-3',
        toolUseId: id,
        name: 'Bash',
        input: { command: id },
        output: state === 'running' ? null : `${id} is through`,
        state,
        parentToolUseId: null
    });

    await mounted({ rowHeights: Array.from({ length: 12 }, () => 40), composerHeight: 0 }, 'turn-3', async ({ page }) => {
        const apply = (item: ChatThreadItem) => act(async () => useChats.getState().apply(KEY, { type: 'item', item }));
        const line = (words: string) => [...page.host.querySelectorAll('button')].find((button) => button.textContent!.includes(words));

        await apply(call('make', 'running'));
        await act(async () => line('make')!.click());
        expect(line('make')!.getAttribute('aria-expanded')).toBe('true');

        await apply(call('ls', 'running'));
        expect(line('make')!.getAttribute('aria-expanded')).toBe('true');

        await apply(call('make', 'done'));
        expect(line('make')!.getAttribute('aria-expanded')).toBe('true');
        expect(page.host.textContent).toContain('make is through');
    });
});

test('a find opens a group that opened by itself and a person closed', async () => {
    const call = (id: string): ChatThreadItem => ({
        id,
        kind: 'tool',
        createdAt: 40,
        turnId: 'turn-3',
        toolUseId: id,
        name: 'Bash',
        input: { command: id },
        output: null,
        state: 'running',
        parentToolUseId: null
    });

    let options: TimelineFindOptions | null = null;

    const host: Partial<ChatHost> = {
        useTimelineFind: (given) => {
            options = given;

            return { open: false, bar: null, reveal: null, hitRows: [], currentRow: null };
        }
    };

    const group = () => options!.rows.find((row) => row.kind === 'work-group')!;

    await mounted(
        { rowHeights: Array.from({ length: 12 }, () => 40), composerHeight: 0 },
        'turn-3',
        async ({ page }) => {
            const line = (words: string) => [...page.host.querySelectorAll('button')].find((button) => button.textContent!.includes(words))!;

            await act(async () => useChats.getState().apply(KEY, { type: 'item', item: call('make') }));
            await act(async () => line('make').click());
            await act(async () => useChats.getState().apply(KEY, { type: 'item', item: call('ls') }));
            expect(group()).toMatchObject({ expanded: true });
            await act(async () => options!.openGroup(group().toggleId));
            expect(group()).toMatchObject({ expanded: true });

            await act(async () => line('2 commands').click());
            expect(group()).toMatchObject({ expanded: false });
            await act(async () => options!.openGroup(group().toggleId));
            expect(group()).toMatchObject({ expanded: true });
        },
        { host }
    );
});

const OLDER_PAGE_ROWS = 20;
// What the virtualizer takes a row it has not drawn yet to be.
const UNMEASURED_ROW_PX = 56;

/* The newest page of a thread whose older page is still on the machine: one turn of a tool run and its answer. */
function newestPage(state: 'running' | 'done', streaming = false): ChatThreadItem[] {
    const calls: ChatThreadItem[] = Array.from({ length: 4 }, (_, index) => ({
        id: `call-${index}`,
        kind: 'tool',
        createdAt: 102 + index,
        turnId: 'turn-9',
        toolUseId: `call-${index}`,
        name: 'Read',
        input: { file_path: `file-${index}.ts` },
        output: '',
        state: 'done',
        parentToolUseId: null
    }));

    return [
        { id: 'turn-9', kind: 'turn', turnId: 'turn-9', createdAt: 100, state, endedAt: state === 'done' ? 200 : null, costUsd: 0 },
        { id: 'user-9', kind: 'user', turnId: 'turn-9', createdAt: 101, text: 'Go' },
        ...calls,
        { id: 'reply-9', kind: 'assistant', turnId: 'turn-9', createdAt: 150, text: 'Done', streaming }
    ];
}

function olderPage(): ChatThreadItem[] {
    return Array.from({ length: OLDER_PAGE_ROWS }, (_, index) => ({
        id: `old-${index}`,
        kind: 'assistant',
        turnId: null,
        createdAt: index + 1,
        text: `Old ${index}`,
        streaming: false
    }));
}

// The running turn draws its message, its tool run, its answer and the line that says it works, each 100 high.
for (const [what, readingAt] of [
    ['changed into another row', 150],
    ['went away', 350]
] as const) {
    test(`an older page keeps the reader in place when the row they read ${what} since they last scrolled`, async () => {
        const layout = { rowHeights: Array(40).fill(100), composerHeight: 0, clampScroll: true };

        await mounted(
            layout,
            'turn-9',
            async ({ page }) => {
                const scroller = page.host.querySelector('.chat-scroll') as HTMLElement;
                await act(async () =>
                    useChats.getState().reset(KEY, infoOf('turn-9'), newestPage('running'), { history: { start: 20, cursor: 'g:20' }, pending: [] })
                );

                await act(async () => {
                    scroller.scrollTop = readingAt;
                    scroller.dispatchEvent(new page.window.Event('scroll', { bubbles: true }));
                });

                // The turn settles: its tool run folds behind the line of how long it worked, and the working line goes.
                await act(async () => {
                    useChats.getState().apply(KEY, { type: 'item', item: newestPage('done')[0]! });
                    useChats.getState().status(KEY, infoOf(null));
                });

                expect(scroller.scrollTop).toBe(readingAt);
                layout.rowHeights.unshift(...Array(OLDER_PAGE_ROWS).fill(100));
                await act(async () => useChats.getState().prepend(KEY, 'g:20', { items: olderPage(), history: { start: 0, cursor: null } }));
                expect(scroller.scrollTop).toBe(readingAt + OLDER_PAGE_ROWS * UNMEASURED_ROW_PX);
            },
            { items: newestPage('running') }
        );
    });
}

test('an older page that arrives while a reply streams leaves a reader at the end at the end', async () => {
    const layout = { rowHeights: Array(4).fill(200), composerHeight: 0, clampScroll: true };

    await mounted(
        layout,
        'turn-9',
        async ({ page }) => {
            const scroller = page.host.querySelector('.chat-scroll') as HTMLElement;
            const end = (): number => scroller.scrollHeight - scroller.clientHeight;
            await act(async () =>
                useChats.getState().reset(KEY, infoOf('turn-9'), newestPage('running', true), { history: { start: 20, cursor: 'g:20' }, pending: [] })
            );

            await act(async () => {
                scroller.scrollTop = end();
                scroller.dispatchEvent(new page.window.Event('scroll', { bubbles: true }));
            });

            expect(timelineAtEnd('chat')).toBe(true);
            layout.rowHeights.unshift(...Array(OLDER_PAGE_ROWS).fill(200));
            await act(async () => useChats.getState().prepend(KEY, 'g:20', { items: olderPage(), history: { start: 0, cursor: null } }));
            await act(async () => useChats.getState().apply(KEY, { type: 'delta', itemId: 'reply-9', text: ' and more' }));
            expect(scroller.scrollTop).toBe(end());
            expect(timelineAtEnd('chat')).toBe(true);
        },
        { items: newestPage('running', true) }
    );
});

test('a card that gathers draws what it went on over as the thread does, and a menu there finds its row', async () => {
    const card: ToolRunCard = {
        takes: () => true,
        gathers: true,
        Card: ({ steps, expanded, onToggle }) => (
            <div>
                <button type="button" data-card onClick={onToggle}>
                    {steps.map((step) => (step.kind === 'aside' ? `${step.said} (${step.calls}, ${step.failed})` : step.id)).join(', ')}
                </button>
                {expanded && steps.map((step) => step.kind === 'aside' && <section key={step.id}>{step.content}</section>)}
            </div>
        )
    };
    const call = (id: string, name: string): ChatToolItem => ({
        id,
        kind: 'tool',
        turnId: 'turn-g',
        createdAt: 1,
        toolUseId: id,
        name,
        input: { command: 'ls -la' },
        output: 'src',
        state: 'done',
        parentToolUseId: null
    });
    const items: ChatThreadItem[] = [
        call('look', 'mcp__orbit__look'),
        { id: 'said', kind: 'assistant', turnId: 'turn-g', createdAt: 1, text: 'Now the **next** window.', streaming: false },
        call('shell', 'Bash'),
        call('act', 'mcp__orbit__act')
    ];

    await mounted(
        { rowHeights: [40, 60], composerHeight: 0 },
        'turn-g',
        async ({ page }) => {
            const button = page.host.querySelector('[data-card]')!;
            expect(button.textContent).toBe('look, Now the next window. (1, 0), act');
            expect(page.host.querySelector('[data-item-id="shell"]')).toBeNull();

            await act(async () => button.dispatchEvent(new page.window.Event('click', { bubbles: true })));
            const drawn = [...page.host.querySelectorAll<HTMLElement>('section [data-item-id]')];
            expect(drawn.map((row) => row.dataset.itemId)).toEqual(['said', 'shell']);
            expect(drawn[0]!.querySelector('strong')?.textContent).toBe('next');
            expect(drawn[1]!.textContent).toContain('ls -la');

            await act(async () => button.dispatchEvent(new page.window.Event('click', { bubbles: true })));
            expect(page.host.querySelector('section')).toBeNull();
            await act(async () => void jumpToTimelineItem(KEY, 'said', { flash: true }));
            expect(page.host.querySelector('section [data-item-id="said"] .chat-flash')).not.toBeNull();
        },
        { items, host: { toolLooks: [{ server: 'orbit', Mark: () => null, describe: (name) => ({ label: name }), runCard: card }] } }
    );
});
