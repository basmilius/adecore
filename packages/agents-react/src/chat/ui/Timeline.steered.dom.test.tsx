import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { steeredItemId, type ChatQueuedMessage } from '@adecore/agent-contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatThreadInfo, ChatThreadItem } from '../../chat-sink';
import { ChatHostProvider, type ChatActions } from '../../host/host';
import { ChatScopeContext } from '../../scope';
import { IDLE_TRANSPORT, testScope } from '../../scope.fixture.test';
import { useChats } from '../../state/chats';
import { Timeline } from './Timeline';

const scope = testScope('steered-test', { transport: IDLE_TRANSPORT });
const KEY = scope.keyOf('chat');
const heightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
const picture = { id: 'att-1', name: 'sketch.png', mime: 'image/png', size: 5, path: '/tmp/sketch.png' };

const steered = (id: string, patch: Partial<ChatQueuedMessage> = {}): ChatQueuedMessage => ({
    id,
    text: `Look at ${id}`,
    createdAt: 5,
    steering: true,
    ...patch
});

function infoOf(queue: ChatQueuedMessage[]): ChatThreadInfo {
    return {
        chatId: 'chat',
        provider: 'claude',
        cwd: '/',
        agentSessionId: 'session',
        model: null,
        selection: { model: 'model', options: {} },
        runtimeMode: 'full-access',
        status: 'running',
        running: true,
        activeTurnId: 'turn',
        slashCommands: [],
        usage: { contextTokens: 0, contextWindow: 200000, costUsd: 0, turns: 1 },
        createdAt: 0,
        queue
    };
}

const thread: ChatThreadItem[] = [
    { id: 'turn', kind: 'turn', turnId: 'turn', createdAt: 0, state: 'running', endedAt: null, costUsd: 0 } as unknown as ChatThreadItem,
    { id: 'asked', kind: 'user', turnId: 'turn', createdAt: 0, text: 'Start' },
    { id: 'reply', kind: 'assistant', turnId: 'turn', createdAt: 1, text: 'Working on it', streaming: true }
];

let root: Root;
let element: HTMLElement;
let calls: unknown[][];

beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
    element = document.createElement('div');
    document.body.append(element);
    root = createRoot(element);
    calls = [];
});

afterEach(async () => {
    await act(async () => root.unmount());
    element.remove();
    useChats.getState().forget(KEY);

    if (heightDescriptor) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', heightDescriptor);
    }
});

async function draw(queue: ChatQueuedMessage[]): Promise<void> {
    useChats.getState().reset(KEY, infoOf(queue), thread);

    const record =
        (name: string) =>
        async (...args: unknown[]): Promise<void> => {
            calls.push([name, ...args]);
        };

    await act(async () =>
        root.render(
            <ChatHostProvider
                host={{
                    actions: { sendNow: record('sendNow'), unqueue: record('unqueue') } as unknown as ChatActions,
                    attachments: { useUrl: () => ({ url: 'blob:sketch', failure: null }), read: async () => new Blob([]) }
                }}
            >
                <ChatScopeContext.Provider value={scope}>
                    <Timeline chatId="chat" />
                </ChatScopeContext.Provider>
            </ChatHostProvider>
        )
    );
}

const apply = async (...events: Parameters<ReturnType<typeof useChats.getState>['apply']>[1][]): Promise<void> =>
    act(async () => events.forEach((event) => useChats.getState().apply(KEY, event)));

const rowIds = (): Array<string | null> => [...element.querySelectorAll('[data-item-id]')].map((row) => row.getAttribute('data-item-id'));
const rowOf = (messageId: string): HTMLElement => element.querySelector<HTMLElement>(`[data-item-id="${steeredItemId(messageId)}"]`)!;
const button = (row: HTMLElement, name: string) => [...row.querySelectorAll('button')].find((candidate) => candidate.textContent === name);

describe('a message sent into the running turn', () => {
    test('stands at the end of the thread with its files, outlined and with words for its state', async () => {
        await draw([steered('one', { attachments: [picture] }), { id: 'task', text: 'A task', createdAt: 6 }]);
        const row = rowOf('one');
        expect(rowIds().at(-1)).toBe(steeredItemId('one'));
        expect(row.textContent).toContain('Look at one');
        expect(row.querySelector('img')).not.toBeNull();
        expect(row.querySelector('.border-dashed')?.className).not.toContain('bg-');
        expect(row.querySelector('[role="status"]')?.textContent).toBe('Waiting for the agent to pick this up');
        expect(row.querySelectorAll('[role="toolbar"]')).toHaveLength(0);
        expect(button(row, 'Send')).toBeUndefined();
        expect(element.textContent).not.toContain('A task');
    });

    test('shows its quotes as questions with their answers inside the outline', async () => {
        await draw([steered('one', { text: '> Which port?\n\nKeep it.', quotes: [{ from: 0, to: 13, answer: { from: 15, to: 23 } }] })]);
        const bubble = rowOf('one').querySelector('.border-dashed')!;
        expect(bubble.textContent).toBe('Which port?Keep it.');
        expect(bubble.querySelector('blockquote')).toBeNull();
    });

    test('with only files has the outline around them until the agent has it', async () => {
        await draw([steered('one', { text: '', attachments: [picture] })]);
        const row = rowOf('one');
        expect(row.querySelector('.outline-dashed img')).not.toBeNull();
        expect(row.querySelector('[role="status"]')?.textContent).toBe('Waiting for the agent to pick this up');

        await apply({ type: 'item', item: { id: steeredItemId('one'), kind: 'user', turnId: 'turn', createdAt: 5, text: '', attachments: [picture] } });
        expect(row.querySelector('img')).not.toBeNull();
        expect(row.querySelector('.outline-dashed')).toBeNull();
    });

    test('stays below what the agent goes on writing, in the order the messages were sent', async () => {
        await draw([steered('one'), steered('two')]);
        await apply({ type: 'item', item: { id: 'more', kind: 'assistant', turnId: 'turn', createdAt: 9, text: 'And more', streaming: true } });
        expect(rowIds().slice(-3)).toEqual(['more', steeredItemId('one'), steeredItemId('two')]);
    });

    test('becomes the filled message in the same row, and never shows twice', async () => {
        await draw([steered('one')]);
        const row = rowOf('one');

        await apply({ type: 'item', item: { id: steeredItemId('one'), kind: 'user', turnId: 'turn', createdAt: 5, text: 'Look at one' } });
        expect(rowIds().filter((id) => id === steeredItemId('one'))).toHaveLength(1);
        expect(row.isConnected).toBe(true);
        expect(row.querySelector('.border-dashed')).toBeNull();
        expect(row.querySelector('[role="status"]')).toBeNull();

        await apply({ type: 'info', info: infoOf([]) });
        expect(rowIds().filter((id) => id === steeredItemId('one'))).toHaveLength(1);
    });

    test.each([
        ['unsent', 'Not sent to the agent'],
        ['unsure', 'The agent may not have this message']
    ] as const)('that is %s says so and offers Send and Remove', async (undelivered, words) => {
        await draw([steered('one', { undelivered })]);
        const row = rowOf('one');
        expect(row.querySelector('.border-dashed')).not.toBeNull();
        expect(row.querySelector('[role="status"]')?.textContent).toBe(words);
        await act(async () => button(row, 'Send')!.click());
        await act(async () => button(row, 'Remove')!.click());

        expect(calls).toEqual([
            ['sendNow', 'chat', 'one'],
            ['unqueue', 'chat', 'one']
        ]);
    });
});
