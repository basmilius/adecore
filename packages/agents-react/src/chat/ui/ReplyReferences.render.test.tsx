import { expect, test } from 'bun:test';
import { createPage } from '@adecore/editor/testing';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatThreadInfo, ChatThreadItem } from '../../chat-sink';
import { ChatHostProvider, type ChatHost } from '../../host/host';
import type { Referables } from '../../host/references';
import { ChatScopeContext, type ChatScope } from '../../scope';
import { useChats } from '../../state/chats';
import { AssistantRow, UserRow } from './rows/MessageRows';

const scope = {
    id: 'reply-references',
    keyOf: (chatId: string) => `reply-references/${chatId}`,
    owns: (key: string) => key.startsWith('reply-references/')
} as unknown as ChatScope;

const info = { chatId: 'chat', provider: 'claude', status: 'idle', activeTurnId: null, background: [] } as unknown as ChatThreadInfo;

const referables: Referables = {
    items: [
        { id: 'view-admin', name: 'Admin', kind: 'canvas', group: 'views' },
        { id: 'view-admin-panel', name: 'Admin panel', kind: 'drawing', group: 'views' },
        { id: 'node-notes', name: 'Notes', kind: 'note', group: 'canvas' },
        { id: 'view-notes', name: 'Notes', kind: 'note', group: 'views' },
        { id: 'node-todo', name: 'Todo', kind: 'note', group: 'canvas' },
        { id: 'view-todo', name: 'Todo', kind: 'note', group: 'views' }
    ],
    chatsOnly: false
};

const reply = [
    '# Admin',
    '',
    'I changed #Admin panel and #Admin? `#Admin` stays code, #Notes is two things, and #Todo is the one you named.',
    '',
    '```',
    '#Admin',
    '```'
].join('\n');

const twins: Referables = {
    items: [
        { id: 'chat-a', name: 'General', kind: 'chat', group: 'views' },
        { id: 'chat-b', name: 'General', kind: 'chat', group: 'views' },
        { id: 'chat-new', name: 'New name', kind: 'chat', group: 'views' }
    ],
    chatsOnly: false
};

const drawn = (items: ChatThreadItem[], row: (item: never) => ReactNode): string[][] => {
    useChats.getState().reset(scope.keyOf('chat'), info, items);

    try {
        const html = renderToStaticMarkup(
            <ChatHostProvider host={{ useStreaming: () => 'blocks', useReferables: () => twins }}>
                <ChatScopeContext.Provider value={scope}>{row(items.at(-1) as never)}</ChatScopeContext.Provider>
            </ChatHostProvider>
        );

        return [...html.matchAll(/data-chip="(\w+)"(?: data-chip-value="([^"]*)" data-chip-name="([^"]*)")?/g)].map((match) => match.slice(1));
    } finally {
        useChats.getState().forget(scope.keyOf('chat'));
    }
};

test('a link to an id is that chat whatever was pointed at, under the name it has now', () => {
    const items = [
        { id: 'ask', kind: 'user', turnId: 'turn', createdAt: 0, text: 'Look at #General', chats: ['chat-a'] },
        {
            id: 'answer',
            kind: 'assistant',
            turnId: 'turn',
            createdAt: 1,
            text: '[General](#chat-b) and [Old name](#chat-new), not `[General](#chat-b)` or [Gone](#chat-gone)',
            streaming: false
        }
    ] as ChatThreadItem[];

    expect(drawn(items, (item) => <AssistantRow chatId="chat" item={item} />)).toEqual([
        ['reference', 'chat-b', 'General'],
        ['reference', 'chat-new', 'New name']
    ]);
});

test('a bare name several carry is the one a person last pointed at before the reply', () => {
    const ask = (id: string, at: number, chat: string) => ({ id, kind: 'user', turnId: id, createdAt: at, text: '#General', chats: [chat] });
    const answer = { id: 'answer', kind: 'assistant', turnId: 'b', createdAt: 3, text: 'Told #General', streaming: false };
    // The oldest message comes last among the first three, as a page loaded later does.
    const items = [ask('b', 2, 'chat-b'), ask('later', 4, 'chat-a'), ask('a', 1, 'chat-a'), answer] as ChatThreadItem[];

    expect(drawn(items, (item) => <AssistantRow chatId="chat" item={item} />)).toEqual([['reference', 'chat-b', 'General']]);
});

test('a sent message keeps its chip in the sentence after a rename, and says which one went', () => {
    const item = {
        id: 'ask',
        kind: 'user',
        turnId: 'turn',
        createdAt: 0,
        text: 'Compare #Old name with #Lost',
        chats: ['chat-new', 'chat-gone'],
        referenceNames: { 'chat-new': 'Old name', 'chat-gone': 'Lost' }
    } as unknown as ChatThreadItem;

    expect(drawn([item], (row) => <UserRow chatId="chat" item={row} />)).toEqual([
        ['reference', 'chat-new', 'New name'],
        ['gone', undefined, undefined]
    ] as never);
});

test('a reply spells a view or node as #Name, and that chip opens it like a chip a person picked', async () => {
    const opened: string[] = [];

    const host: Partial<ChatHost> = {
        useStreaming: () => 'blocks',
        useReferables: () => referables,
        openReference: (_scopeId, id) => {
            opened.push(id);
        }
    };

    const items = [
        { id: 'ask', kind: 'user', turnId: 'turn', createdAt: 0, text: 'Look at #Todo', references: ['view-todo'] },
        { id: 'answer', kind: 'assistant', turnId: 'turn', createdAt: 1, text: reply, streaming: false }
    ] as ChatThreadItem[];

    useChats.getState().reset(scope.keyOf('chat'), info, items);
    const page = createPage();
    const fromPage = ['window', 'document', 'Node', 'Element', 'HTMLElement'] as const;
    const names = [...fromPage, 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const previous = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));

    for (const name of fromPage) {
        Object.defineProperty(globalThis, name, { value: name === 'window' ? page.window : page.window[name], configurable: true });
    }

    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true });
    const root = createRoot(page.host);

    try {
        await act(async () =>
            root.render(
                <ChatHostProvider host={host}>
                    <ChatScopeContext.Provider value={scope}>
                        <AssistantRow chatId="chat" item={items[1] as Extract<ChatThreadItem, { kind: 'assistant' }>} />
                    </ChatScopeContext.Provider>
                </ChatHostProvider>
            )
        );

        const chips = [...page.host.querySelectorAll('[data-chip]')];

        expect(chips.map((chip) => [chip.getAttribute('data-chip-value'), chip.textContent])).toEqual([
            ['view-admin-panel', '#Admin panel'],
            ['view-admin', '#Admin'],
            ['view-todo', '#Todo']
        ]);

        expect(page.host.querySelector('h1')?.textContent).toBe('Admin');
        expect(page.host.querySelector('code')?.textContent).toBe('#Admin');
        expect(page.host.querySelector('pre')?.textContent).toContain('#Admin');
        expect(page.host.textContent).toContain('#Notes is two things');
        const panel = chips[0] as HTMLElement;
        expect(panel.getAttribute('role')).toBe('button');
        await act(async () => panel.click());

        await act(async () => {
            panel.dispatchEvent(Object.assign(new page.window.Event('keydown', { bubbles: true, cancelable: true }), { key: 'Enter' }));
        });

        expect(opened).toEqual(['view-admin-panel', 'view-admin-panel']);
    } finally {
        await act(async () => root.unmount());
        useChats.getState().forget(scope.keyOf('chat'));

        names.forEach((name, index) => {
            const descriptor = previous[index];

            if (descriptor === undefined) {
                delete (globalThis as Record<string, unknown>)[name];
            } else {
                Object.defineProperty(globalThis, name, descriptor);
            }
        });
    }
});
