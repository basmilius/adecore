import { afterEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatThreadInfo, ChatThreadItem } from '../../chat-sink';
import { ChatHostProvider, type ChatHost } from '../../host/host';
import { ChatScopeContext } from '../../scope';
import { IDLE_TRANSPORT, testScope } from '../../scope.fixture.test';
import { useChats } from '../../state/chats';
import { Timeline } from './Timeline';

const KEY = 'earlier-test/chat';

const info: ChatThreadInfo = {
    chatId: 'chat',
    provider: 'claude',
    cwd: '/',
    agentSessionId: 'session',
    model: null,
    selection: { model: 'claude-sonnet-5', options: {} },
    runtimeMode: 'full-access',
    status: 'idle',
    running: true,
    activeTurnId: null,
    slashCommands: [],
    usage: { contextTokens: 0, contextWindow: 200000, costUsd: 0, turns: 0 },
    createdAt: 0
};

function user(id: string): ChatThreadItem {
    return { id, kind: 'user', createdAt: 0, turnId: null, text: id };
}

const heightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');

afterEach(() => {
    if (heightDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', heightDescriptor);
    }

    useChats.getState().forget(KEY);
});

test('a page that leaves the thread too short to scroll asks for the page before it', async () => {
    // Every row fits, so the reader never scrolls and only the thread itself can ask for more.
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });

    const asked: string[] = [];
    const pages: Record<string, { items: ChatThreadItem[]; cursor: string | null }> = {
        second: { items: [user('b')], cursor: 'first' },
        first: { items: [user('a')], cursor: null }
    };

    const scope = testScope('earlier-test', {
        transport: IDLE_TRANSPORT,
        chats: {
            loadEarlier: async (_chatId: string, cursor: string) => {
                asked.push(cursor);
                const page = pages[cursor]!;
                useChats.getState().prepend(KEY, cursor, { items: page.items, history: { start: 0, cursor: page.cursor } });
            }
        }
    });

    useChats.getState().reset(KEY, info, [user('c')], { history: { start: 2, cursor: 'second' }, pending: [] });

    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);

    try {
        await act(async () => {
            root.render(createElement(ChatScopeContext.Provider, { value: scope }, createElement(Timeline, { chatId: 'chat' })));
        });

        expect(asked).toEqual(['second', 'first']);
    } finally {
        await act(async () => root.unmount());
        element.remove();
    }
});

/* A thread with its find open. Without a height the thread never asks for a page by itself, so only the find does. */
async function withOpenFind(cursor: string, loadEarlier: (chatId: string, cursor: string) => Promise<void>, run: () => Promise<void>): Promise<void> {
    const scope = testScope('earlier-test', { transport: IDLE_TRANSPORT, chats: { loadEarlier } });
    const host: Partial<ChatHost> = { useTimelineFind: () => ({ open: true, bar: null, reveal: null, hitRows: [], currentRow: null }) };
    useChats.getState().reset(KEY, info, [user('last')], { history: { start: 1, cursor }, pending: [] });

    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);

    try {
        await act(async () => {
            const timeline = createElement(ChatScopeContext.Provider, { value: scope }, createElement(Timeline, { chatId: 'chat' }));
            root.render(createElement(ChatHostProvider, { host }, timeline));
        });

        await run();
    } finally {
        await act(async () => root.unmount());
        element.remove();
    }
}

test('an open find reads every earlier page, also when a page is drawn before its request ends', async () => {
    const asked: string[] = [];
    const ends: Array<() => void> = [];
    const before: Record<string, string | null> = { third: 'second', second: 'first', first: null };

    const loadEarlier = (_chatId: string, cursor: string): Promise<void> => {
        asked.push(cursor);
        useChats.getState().prepend(KEY, cursor, { items: [user(cursor)], history: { start: 0, cursor: before[cursor]! } });

        return new Promise((resolve) => ends.push(resolve));
    };

    await withOpenFind('third', loadEarlier, async () => {
        for (const cursors of [['third'], ['third', 'second'], ['third', 'second', 'first']]) {
            expect(asked).toEqual(cursors);
            await act(async () => ends.at(-1)!());
        }

        expect(asked).toEqual(['third', 'second', 'first']);
    });
});

test('a page a scroll asked for after one that was turned away is not asked for again once it fails', async () => {
    const asked: string[] = [];
    const drawn = Promise.withResolvers<void>();

    const loadEarlier = (_chatId: string, cursor: string): Promise<void> => {
        asked.push(cursor);

        if (cursor === 'first') {
            return Promise.reject(new Error('No answer'));
        }

        useChats.getState().prepend(KEY, cursor, { items: [user(cursor)], history: { start: 0, cursor: 'first' } });

        return drawn.promise;
    };

    await withOpenFind('second', loadEarlier, async () => {
        await act(async () => {
            drawn.resolve();
            // The request ended, and React draws that only once this is over.
            await new Promise((resolve) => setImmediate(resolve));
            const thread = document.querySelector('.chat-scroll')!;
            Object.defineProperty(thread, 'clientHeight', { configurable: true, value: 600 });
            thread.dispatchEvent(new Event('scroll', { bubbles: true }));
            expect(asked).toEqual(['second', 'first']);
        });

        expect(asked).toEqual(['second', 'first']);
    });
});

test('an open find does not keep asking for a page that failed', async () => {
    const asked: string[] = [];

    const loadEarlier = async (_chatId: string, cursor: string): Promise<void> => {
        asked.push(cursor);

        throw new Error('No answer');
    };

    await withOpenFind('first', loadEarlier, async () => expect(asked).toEqual(['first']));
});
