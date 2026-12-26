import { expect, spyOn, test } from 'bun:test';
import { compileUiBlock } from '@adecore/intelligent-ui';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { z } from 'zod';
import { ChatHostProvider, type ChatHost } from '../../../host/host';
import { UiReply } from './UiReply';

test('changing a query input closes its choice until matching data is read', async () => {
    const observer = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: undefined });
    const originalNow = Date.now;
    let now = originalNow();
    Date.now = () => now;

    let refresh = () => {};

    const sends: unknown[] = [];
    const reads: unknown[] = [];

    const source =
        '$flag = false\n$data = @Query("status", {flag: $flag})\n<Stats><Stat label="Count" value={$data.count}/></Stats><Switch value={$flag}>Flag</Switch><Choices><Choice>Choose</Choice></Choices>';

    const text = '```ui\n' + source + '\n```';
    const block = compileUiBlock(source, { id: 'query-choice-test', final: true, querySchemas: { status: z.object({ flag: z.boolean() }) } });
    expect(block.diagnostics).toEqual([]);
    block.revision = 'revision';
    block.start = 0;
    block.end = text.length;

    const host: Partial<ChatHost> = {
        intelligentUi: {
            query: async (_scope, payload) => {
                reads.push(payload.values);

                if (reads.length === 3) {
                    throw new Error('Unavailable');
                }

                return { state: 'fresh', value: { count: reads.length }, readId: `reading-${reads.length}`, readAt: Date.now() };
            },
            subscribe: (_scope, _chat, listener) => {
                refresh = listener;

                return () => {};
            },
            sendChoice: async (_scope, payload) => {
                sends.push(payload);

                return 'sent';
            }
        }
    };

    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);

    try {
        await act(async () =>
            root.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(UiReply, {
                        text,
                        blocks: [block],
                        context: { scopeId: 'query-test', chatId: 'chat', itemId: 'item', phase: 'final' }
                    })
                )
            )
        );

        const choose = () => [...element.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Choose')!;

        expect(choose().getAttribute('aria-disabled')).not.toBe('true');
        expect(reads).toEqual([{ $flag: false }]);
        const toggle = element.querySelector<HTMLElement>('[role="switch"]')!;

        await act(async () => {
            toggle.click();
        });

        expect(toggle.getAttribute('aria-checked')).toBe('true');
        expect(choose().getAttribute('aria-disabled')).toBe('true');

        await act(async () => {
            choose().click();
        });

        expect(sends).toEqual([]);
        now += 10_001;
        await act(async () => refresh());
        expect(choose().getAttribute('aria-disabled')).not.toBe('true');
        expect(element.querySelector('.chat-ui-changed')?.textContent).toBe('2');
        now += 10_001;
        await act(async () => refresh());
        expect(element.querySelector('.text-lg')?.textContent).toBe('2');
        expect(element.querySelector('.text-lg')?.closest('.chat-ui-stale')).not.toBeNull();
        await act(async () => choose().click());
        expect(sends).toMatchObject([{ values: { $flag: true }, reads: { $data: 'reading-2' } }]);
    } finally {
        await act(async () => root.unmount());
        element.remove();
        Date.now = originalNow;
        Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: observer });
    }
});

/* A block with one query on a Switch and one Choice, mounted with `query` as the host's reader. */
async function mountQueryBlock(scopeId: string, query: NonNullable<NonNullable<ChatHost['intelligentUi']>['query']>) {
    const source =
        '$flag = false\n$data = @Query("status", {flag: $flag})\n<Stats><Stat label="Count" value={$data.count}/></Stats><Switch value={$flag}>Flag</Switch><Choices><Choice>Choose</Choice></Choices>';

    const text = '```ui\n' + source + '\n```';
    const block = compileUiBlock(source, { id: `${scopeId}-block`, final: true, querySchemas: { status: z.object({ flag: z.boolean() }) } });
    block.revision = 'revision';
    block.start = 0;
    block.end = text.length;

    let refresh = () => {};

    let reader = query;

    const host: Partial<ChatHost> = {
        intelligentUi: {
            query: (scope, payload) => reader(scope, payload),
            subscribe: (_scope, _chat, listener) => {
                refresh = listener;

                return () => {};
            },
            sendChoice: async () => 'sent'
        }
    };

    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);

    const draw = (drawn: typeof block) =>
        root.render(
            createElement(
                ChatHostProvider,
                { host },
                createElement(UiReply, { text, blocks: [drawn], context: { scopeId, chatId: 'chat', itemId: 'item', phase: 'final' } })
            )
        );

    await act(async () => draw(block));

    return {
        element,
        choose: () => [...element.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Choose')!,
        refresh: () => refresh(),
        /* Reads with `read` from now on, and draws the block anew, which runs the query effect's cleanup and starts it again. */
        swap: async (read: typeof query) => {
            reader = read;
            await act(async () => draw({ ...block }));
        },
        unmount: async () => {
            await act(async () => root.unmount());
            element.remove();
        }
    };
}

test('a read its cleanup cut short leaves the choices open on the reading before it', async () => {
    const observer = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: undefined });
    const originalNow = Date.now;
    let now = originalNow();
    Date.now = () => now;
    let count = 0;

    const view = await mountQueryBlock('cleanup-test', async () => {
        count++;

        if (count === 2) {
            return new Promise(() => {});
        }

        return { state: 'fresh', value: { count }, readId: `reading-${count}`, readAt: Date.now() };
    });

    try {
        expect(view.choose().getAttribute('aria-disabled')).not.toBe('true');
        now += 10_001;
        await act(async () => view.refresh());
        expect(view.choose().getAttribute('aria-disabled')).toBe('true');
        await view.swap(async () => ({ state: 'fresh', value: { count: 9 }, readId: 'reading-9', readAt: Date.now() }));
        expect(view.choose().getAttribute('aria-disabled')).not.toBe('true');
    } finally {
        await view.unmount();
        Date.now = originalNow;
        Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: observer });
    }
});

test('a changed input reads once it rested, not after the refresh interval', async () => {
    const observer = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: undefined });
    const reads: unknown[] = [];

    const view = await mountQueryBlock('settle-test', async (_scope, payload) => {
        reads.push(payload.values);

        return { state: 'fresh', value: { count: reads.length }, readId: `reading-${reads.length}`, readAt: Date.now() };
    });

    try {
        const toggle = view.element.querySelector<HTMLElement>('[role="switch"]')!;
        await act(async () => toggle.click());
        await act(async () => toggle.click());
        await act(async () => toggle.click());
        expect(reads).toEqual([{ $flag: false }]);
        expect(view.choose().getAttribute('aria-disabled')).toBe('true');

        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 400));
        });

        expect(reads).toEqual([{ $flag: false }, { $flag: true }]);
        expect(view.choose().getAttribute('aria-disabled')).not.toBe('true');
    } finally {
        await view.unmount();
        Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: observer });
    }
});

test('an input back on a value whose read was cut short reads it once it rested', async () => {
    const observer = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: undefined });
    const reads: unknown[] = [];

    let now = Date.now();
    const clock = spyOn(Date, 'now').mockImplementation(() => now);
    const start = globalThis.setTimeout;
    let waiting: { at: number; run: () => void }[] = [];

    // A timer that waits is held until the test moves the clock past it.
    const timers = spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, delay = 0) => {
        if (delay < 100) {
            return start(run, delay);
        }

        waiting.push({ at: now + delay, run });

        return start(() => undefined, 0);
    }) as typeof setTimeout);

    const pass = (milliseconds: number) =>
        act(async () => {
            now += milliseconds;
            const due = waiting.filter((timer) => timer.at <= now);
            waiting = waiting.filter((timer) => timer.at > now);
            due.forEach((timer) => timer.run());
        });

    const view = await mountQueryBlock('cut-short-test', async (_scope, payload) => {
        reads.push(payload.values);

        return reads.length === 2
            ? new Promise(() => {})
            : { state: 'fresh', value: { count: reads.length }, readId: `reading-${reads.length}`, readAt: Date.now() };
    });

    try {
        const toggle = view.element.querySelector<HTMLElement>('[role="switch"]')!;
        await act(async () => toggle.click());
        await pass(300);
        expect(reads).toEqual([{ $flag: false }, { $flag: true }]);
        await act(async () => toggle.click());
        await act(async () => toggle.click());
        expect(reads).toHaveLength(2);
        await pass(300);
        expect(reads).toEqual([{ $flag: false }, { $flag: true }, { $flag: true }]);
        expect(view.choose().getAttribute('aria-disabled')).not.toBe('true');
    } finally {
        await view.unmount();
        timers.mockRestore();
        clock.mockRestore();
        Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: observer });
    }
});

test('a block that scrolled in and out between two frames reads nothing', async () => {
    const observer = globalThis.IntersectionObserver;
    let crossed: (...inView: boolean[]) => void = () => {};

    class FakeObserver {
        constructor(callback: IntersectionObserverCallback) {
            crossed = (...inView) =>
                callback(
                    inView.map((isIntersecting) => ({ isIntersecting }) as IntersectionObserverEntry),
                    this as unknown as IntersectionObserver
                );
        }

        observe(): void {}

        disconnect(): void {}
    }

    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: FakeObserver });
    let reads = 0;

    const view = await mountQueryBlock('crossing-test', async () => {
        reads++;

        return { state: 'fresh', value: { count: reads }, readId: `reading-${reads}`, readAt: Date.now() };
    });

    try {
        await act(async () => crossed(true, false));
        expect(reads).toBe(0);
        await act(async () => crossed(false, true));
        expect(reads).toBe(1);
    } finally {
        await view.unmount();
        Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: observer });
    }
});

test('a changed input checks again only the links it moved, once it rested', async () => {
    const asked: string[] = [];

    const host: Partial<ChatHost> = {
        intelligentUi: {
            link: async (_scope, payload) => {
                asked.push(payload.nodeId);

                return { state: 'chip', target: { type: 'File', path: 'readme.md' } };
            },
            openLink: () => {},
            sendChoice: async () => 'sent'
        }
    };

    const text = '```ui\n$flag = false\n<File path="readme.md"/><Switch value={$flag}>Flag</Switch>\n```';
    const { compileUi } = await import('@adecore/intelligent-ui');
    const blocks = compileUi(text, { id: 'links-dom', final: true }).map((block) => ({ ...block, revision: 'revision' }));
    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);

    try {
        const rest = (milliseconds: number) => act(async () => void (await new Promise((resolve) => setTimeout(resolve, milliseconds))));

        await act(async () =>
            root.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(UiReply, { text, blocks, context: { scopeId: 'links-test', chatId: 'chat', itemId: 'item', phase: 'final' } })
                )
            )
        );

        await rest(10);
        expect(asked).toHaveLength(1);
        const toggle = element.querySelector<HTMLElement>('[role="switch"]')!;
        await act(async () => toggle.click());
        await rest(400);
        expect(asked).toHaveLength(1);
    } finally {
        await act(async () => root.unmount());
        element.remove();
    }
});

test('a citation reveals and focuses its Source without opening its URL', async () => {
    const scroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = () => {};
    const urls: string[] = [];
    const host: Partial<ChatHost> = { intelligentUi: { openUrl: (_scope, url) => urls.push(url), sendChoice: async () => 'sent' } };

    const text =
        '```ui\n<Callout tone="info">Read [1].</Callout><Sections><Section title="References"><Tabs><Tab title="Other"><Summary>Other</Summary></Tab><Tab title="Links"><Sources><Source title="Docs" url="https://adecore.dev"/></Sources></Tab></Tabs></Section></Sections>\n```';

    const { compileUi } = await import('@adecore/intelligent-ui');
    const blocks = compileUi(text, { id: 'source-dom', final: true });
    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);

    try {
        await act(async () =>
            root.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(UiReply, {
                        text,
                        blocks,
                        context: { scopeId: 'citation-test', chatId: 'chat', itemId: 'item', phase: 'final' }
                    })
                )
            )
        );

        const chip = element.querySelector<HTMLButtonElement>('button[aria-label="Source 1: Docs"]')!;
        expect(chip).not.toBeNull();
        const section = element.querySelector<HTMLButtonElement>('[aria-expanded]')!;
        await act(async () => section.click());
        expect(section.getAttribute('aria-expanded')).toBe('false');

        await act(async () => {
            chip.click();

            // The reveal opens one enclosing section or tab per task before it focuses the source.
            for (let turn = 0; turn < 10 && document.activeElement !== element.querySelector('[data-ui-source]'); turn++) {
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        });

        expect(section.getAttribute('aria-expanded')).toBe('true');
        expect(document.activeElement).toBe(element.querySelector('[data-ui-source]'));
        expect(urls).toEqual([]);
        await act(async () => element.querySelector<HTMLButtonElement>('[data-ui-source] button')!.click());
        expect(urls).toEqual(['https://adecore.dev']);
    } finally {
        await act(async () => root.unmount());
        element.remove();
        HTMLElement.prototype.scrollIntoView = scroll;
    }
});

type Reader = NonNullable<NonNullable<ChatHost['intelligentUi']>['query']>;

/*
 * A block of `source` reading `$data` from `status`, on a stopped clock and without an IntersectionObserver, so
 * every refresh reads at once once the clock moved ten seconds. `frozen` is the first reading the machine kept.
 */
async function mountLive(scopeId: string, source: string, frozen?: unknown) {
    const observer = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: undefined });
    const originalNow = Date.now;
    let now = originalNow();
    Date.now = () => now;

    const text = '```ui\n' + source + '\n```';
    const block = compileUiBlock(source, { id: `${scopeId}-block`, final: true, querySchemas: { status: z.object({}) } });
    expect(block.diagnostics).toEqual([]);
    block.revision = 'revision';
    block.start = 0;
    block.end = text.length;

    let refresh = () => {};
    let reader: Reader = async () => ({ state: 'failed', readAt: Date.now(), code: 'unreadable' });

    const host: Partial<ChatHost> = {
        intelligentUi: {
            query: (scope, payload) => reader(scope, payload),
            subscribe: (_scope, _chat, listener) => {
                refresh = listener;

                return () => {};
            },
            sendChoice: async () => 'sent'
        }
    };

    const queries =
        frozen === undefined
            ? undefined
            : { authorChatId: 'chat', blocks: { [block.id]: { revision: 'revision', readings: { $data: frozen }, fallback: '' } } };
    const element = document.createElement('div');
    document.body.append(element);
    let root = createRoot(element);

    const draw = () =>
        root.render(
            createElement(
                ChatHostProvider,
                { host },
                createElement(UiReply, {
                    text,
                    blocks: [block],
                    queries: queries as never,
                    context: { scopeId, chatId: 'chat', itemId: 'item', phase: 'final' }
                })
            )
        );

    return {
        element,
        /* Reads with `read` from the next read on. */
        reads: (read: Reader) => {
            reader = read;
        },
        draw: () => act(async () => draw()),
        /* Ten seconds later, the next refresh. */
        later: async () => {
            now += 10_001;
            await act(async () => refresh());
        },
        /* The thread scrolled the block away and back: a new mount with the page's memory. */
        remount: async () => {
            await act(async () => root.unmount());
            root = createRoot(element);
            await act(async () => draw());
        },
        unmount: async () => {
            await act(async () => root.unmount());
            element.remove();
            Date.now = originalNow;
            Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, writable: true, value: observer });
        }
    };
}

function fresh(value: unknown, id: string): Reader {
    return async () => ({ state: 'fresh', value, readId: id, readAt: Date.now() });
}

function failed(code: string): Reader {
    return async () => ({ state: 'failed', readAt: Date.now(), code });
}

const STAT = '$data = @Query("status", {})\n<Stats><Stat label="Count" value={$data.count}/></Stats>';

test.skipIf(typeof document === 'undefined')('after a remount a failed read keeps the last live value, dimmed, with its read time and its reason', async () => {
    const view = await mountLive('remount-test', STAT, { state: 'fresh', value: { count: 1 }, readId: 'frozen', readAt: Date.now() });
    const figure = () => view.element.querySelector('.text-lg');

    try {
        view.reads(fresh({ count: 2 }, 'reading-2'));
        await view.draw();
        expect(figure()?.textContent).toBe('2');

        view.reads(failed('unreadable'));
        await view.remount();
        expect(figure()?.textContent).toBe('2');
        expect(figure()?.closest('.chat-ui-stale')).not.toBeNull();
        expect(view.element.querySelector('[data-ui-live-reason]')?.textContent).toBe('Could not read the source.');
        expect(view.element.querySelector('[role="group"] time')).not.toBeNull();
    } finally {
        await view.unmount();
    }
});

test.skipIf(typeof document === 'undefined')('a read the host never tried changes nothing while a value stands', async () => {
    const view = await mountLive('untried-test', STAT);
    const figure = () => view.element.querySelector('.text-lg');
    const reason = () => view.element.querySelector('[data-ui-live-reason]')?.textContent;

    try {
        view.reads(fresh({ count: 2 }, 'reading-2'));
        await view.draw();
        view.reads(failed('busy'));
        await view.later();
        expect(figure()?.closest('.chat-ui-stale')).toBeNull();
        expect(reason()).toBeUndefined();

        view.reads(failed('unreadable'));
        await view.later();
        expect(reason()).toBe('Could not read the source.');
        view.reads(failed('refresh-limit'));
        await view.later();
        expect(reason()).toBe('Could not read the source.');
        expect(figure()?.closest('.chat-ui-stale')).not.toBeNull();
    } finally {
        await view.unmount();
    }
});

test.skipIf(typeof document === 'undefined')('a recovered read lights a value that changed while dimmed, and not one that did not', async () => {
    const view = await mountLive('recover-test', STAT);
    const figure = () => view.element.querySelector('.text-lg');

    try {
        view.reads(fresh({ count: 2 }, 'reading-2'));
        await view.draw();
        view.reads(failed('unreadable'));
        await view.later();
        view.reads(fresh({ count: 3 }, 'reading-3'));
        await view.later();
        expect(figure()?.textContent).toBe('3');
        expect(figure()?.classList.contains('chat-ui-changed')).toBe(true);
        expect(figure()?.closest('.chat-ui-stale')).toBeNull();

        view.reads(failed('unreadable'));
        await view.later();
        view.reads(fresh({ count: 3 }, 'reading-4'));
        await view.later();
        expect(figure()?.classList.contains('chat-ui-changed')).toBe(false);
    } finally {
        await view.unmount();
    }
});

test.skipIf(typeof document === 'undefined')(
    'a failed read dims every node that reads it without mounting one again, and a table lights only cells of the same rows',
    async () => {
        const source =
            '$data = @Query("status", {})\n<Chart kind="bar" data={$data.series}/><Callout tone="info">Total {$data.total}</Callout><Callout tone="info">Plain</Callout><Table rows={$data.rows}><Column key="name"/><Column key="state"/></Table>';

        const view = await mountLive('dim-test', source);
        const reading = (state: string, rows = [{ name: 'core', state }]) => ({ series: [{ label: 'a', value: 1 }], total: 4, rows });
        const callout = (text: string) => [...view.element.querySelectorAll('[role="note"], div')].find((node) => node.textContent?.trim() === text);
        const lit = () => [...view.element.querySelectorAll('.chat-ui-changed')].map((node) => node.textContent);

        try {
            view.reads(fresh(reading('ok'), 'reading-1'));
            await view.draw();
            const chart = view.element.querySelector('figure');
            expect(chart).not.toBeNull();

            view.reads(failed('unreadable'));
            await view.later();
            expect(view.element.querySelector('figure')).toBe(chart);
            expect(chart!.closest('.chat-ui-stale')).not.toBeNull();
            expect(view.element.querySelector('.chat-ui-live-text.chat-ui-stale')?.textContent).toBe('4');
            expect(callout('Plain')?.closest('.chat-ui-live')).toBeNull();
            expect(view.element.querySelector('table')?.closest('.chat-ui-stale')).not.toBeNull();

            view.reads(fresh(reading('bad'), 'reading-2'));
            await view.later();
            expect(view.element.querySelector('.chat-ui-stale')).toBeNull();
            expect(lit()).toEqual(['bad']);

            view.reads(
                fresh(
                    reading('bad', [
                        { name: 'new', state: 'fine' },
                        { name: 'core', state: 'bad' }
                    ]),
                    'reading-3'
                )
            );
            await view.later();
            expect(lit()).toEqual([]);
        } finally {
            await view.unmount();
        }
    }
);
