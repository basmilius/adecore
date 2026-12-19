import { afterEach, expect, test } from 'bun:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatThreadInfo, ChatThreadItem } from '../../chat-sink';
import { ChatScopeContext, type ChatScope } from '../../scope';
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

    const scope: ChatScope = {
        id: 'earlier-test',
        keyOf: (chatId) => `earlier-test/${chatId}`,
        owns: (key) => key.startsWith('earlier-test/'),
        transport: { status: 'open', request: async () => ({}), on: () => () => {}, subscribeStatus: () => () => {} } as unknown as ChatScope['transport'],
        chats: {
            loadEarlier: async (_chatId: string, cursor: string) => {
                asked.push(cursor);
                const page = pages[cursor]!;
                useChats.getState().prepend(KEY, cursor, { items: page.items, history: { start: 0, cursor: page.cursor } });
            }
        } as unknown as ChatScope['chats']
    };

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
