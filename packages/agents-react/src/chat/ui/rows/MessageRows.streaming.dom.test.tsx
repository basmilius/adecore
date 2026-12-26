import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { ChatAssistantItem } from '@adecore/agent-contracts';
import { compileUi } from '@adecore/intelligent-ui';
import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatThreadEvent, ChatThreadInfo } from '../../../chat-sink';
import { ChatHostProvider, type ChatHost } from '../../../host/host';
import type { Referables } from '../../../host/references';
import { ChatScopeContext, type ChatScope } from '../../../scope';
import { useChats } from '../../../state/chats';
import { readClipboardChips } from '../../mentions';
import { AssistantRow } from './MessageRows';

const scope: ChatScope = {
    id: 'assistant-stream-test',
    keyOf: (chatId) => `assistant-stream-test/${chatId}`,
    owns: (key) => key.startsWith('assistant-stream-test/'),
    transport: {} as ChatScope['transport'],
    chats: {} as ChatScope['chats']
};

const info: ChatThreadInfo = {
    chatId: 'chat',
    provider: 'claude',
    cwd: '/project',
    agentSessionId: null,
    model: null,
    selection: { model: 'm', options: {} },
    runtimeMode: 'full-access',
    status: 'running',
    running: true,
    activeTurnId: 'turn-1',
    slashCommands: [],
    usage: { contextTokens: 0, contextWindow: 0, costUsd: 0, turns: 0 },
    createdAt: 0
};

const KEY = scope.keyOf('chat');
const frames = new Map<number, FrameRequestCallback>();
const realRequest = globalThis.requestAnimationFrame;
const realCancel = globalThis.cancelAnimationFrame;
let nextFrame = 1;
let unmount: (() => Promise<void>) | undefined;

function assistantItem(text: string, streaming: boolean): ChatAssistantItem {
    return { id: 'reply', kind: 'assistant', turnId: 'turn-1', createdAt: 0, text, streaming };
}

// Frames run only when a test steps them, so no test waits on the screen's clock.
beforeEach(() => {
    globalThis.requestAnimationFrame = (callback) => {
        frames.set(nextFrame, callback);

        return nextFrame++;
    };

    globalThis.cancelAnimationFrame = (id) => {
        frames.delete(id);
    };
});

afterEach(async () => {
    await unmount?.();
    unmount = undefined;
    frames.clear();
    globalThis.requestAnimationFrame = realRequest;
    globalThis.cancelAnimationFrame = realCancel;
    useChats.getState().forgetWhere((key) => key.startsWith('assistant-stream-test/'));
});

async function stepFrame(now: number): Promise<void> {
    const batch = [...frames.values()];
    frames.clear();

    await act(async () => {
        for (const callback of batch) {
            callback(now);
        }
    });
}

async function apply(event: ChatThreadEvent): Promise<void> {
    await act(async () => {
        useChats.getState().apply(KEY, event);
    });
}

async function mountReply(mode: ReturnType<NonNullable<ChatHost['useStreaming']>>, initial: ChatAssistantItem, hosted: Partial<ChatHost> = {}) {
    useChats.getState().reset(KEY, info, [initial]);
    const host: Partial<ChatHost> = { useStreaming: () => mode, ...hosted };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const drawn = { count: 0 };

    unmount = async () => {
        await act(async () => {
            root.unmount();
        });

        container.remove();
    };

    await act(async () => {
        root.render(
            <ChatHostProvider host={host}>
                <ChatScopeContext.Provider value={scope}>
                    <Profiler
                        id="reply"
                        onRender={() => {
                            drawn.count += 1;
                        }}
                    >
                        <AssistantRow chatId="chat" item={initial} />
                    </Profiler>
                </ChatScopeContext.Provider>
            </ChatHostProvider>
        );
    });

    return { container, drawn };
}

test('a selection copied from a reply with a UI block keeps its references', async () => {
    const text = 'See [Sketch](#view-sketch).\n\n```ui\n<Summary>Done</Summary>\n```';
    const referables: Referables = { items: [{ id: 'view-sketch', name: 'Sketch', kind: 'canvas', group: 'views' }], chatsOnly: false };

    const { container } = await mountReply(
        'words',
        { ...assistantItem(text, false), ui: compileUi(text, { id: 'copied', final: true }) },
        { useReferables: () => referables }
    );

    expect(container.querySelector('[data-chip-value="view-sketch"]')).not.toBeNull();
    const selection = document.getSelection()!;
    selection.selectAllChildren(container);
    const event = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    await act(async () => container.querySelector('p')!.dispatchEvent(event));
    selection.removeAllRanges();

    expect(readClipboardChips(event.clipboardData!)?.references).toMatchObject([{ id: 'view-sketch' }]);
});

describe('a reply that is being written', () => {
    test('a word at a time, draws at most once for each delta and its frame, and ends as the whole reply', async () => {
        const { container, drawn } = await mountReply('words', assistantItem('Hello ', true));
        const words = Array.from({ length: 20 }, (_, index) => `word${index} `);
        const mounted = drawn.count;
        let now = 0;

        expect(container.textContent).toContain('Hello');

        for (const word of words) {
            await apply({ type: 'delta', itemId: 'reply', text: word });
            now += 100;
            await stepFrame(now);
        }

        // Before, the delta drew the row and the frame drew it again.
        expect(drawn.count - mounted).toBeLessThanOrEqual(words.length);
        expect(container.textContent).toContain('word10');

        const whole = `Hello ${words.join('')}and done.`;
        await apply({ type: 'item', item: assistantItem(whole, false) });

        for (let frame = 0; frame < 20; frame++) {
            now += 100;
            await stepFrame(now);
        }

        expect(container.textContent).toContain(whole);
        expect(frames.size).toBe(0);
    });

    test('a word at a time, shows a text that came in as another one before any frame ran', async () => {
        const { container } = await mountReply('words', assistantItem('alpha beta gamma delta ', true));

        expect(container.textContent).toContain('alpha beta gamma delta');

        await apply({ type: 'item', item: assistantItem('ONE TWO ', true) });

        expect(container.textContent).toContain('ONE TWO');
        expect(container.textContent).not.toContain('alpha');

        await apply({ type: 'item', item: assistantItem('ONE two', true) });

        expect(container.textContent).toContain('ONE two');
        expect(container.textContent).not.toContain('TWO');
    });

    test('a word at a time, shows the UI blocks that arrive while it streams', async () => {
        const text = '```ui\n<Summary>Ready</Summary>\n```';
        const { container } = await mountReply('words', assistantItem('```ui\n', true));
        const ui = compileUi(text, { id: 'reply' });

        await act(async () => {
            useChats.getState().apply(KEY, { type: 'delta', itemId: 'reply', text: '<Summary>Ready</Summary>\n```' });
            useChats.getState().apply(KEY, { type: 'delta', itemId: 'reply', text: '', textLength: text.length, ui });
        });

        expect(container.textContent).toContain('Ready');
    });

    test('whole, draws nothing while it streams and shows the reply once it is done', async () => {
        const { container, drawn } = await mountReply('whole', assistantItem('Start', true));
        const mounted = drawn.count;

        expect(container.textContent).not.toContain('Start');

        for (let index = 0; index < 10; index++) {
            await apply({ type: 'delta', itemId: 'reply', text: ` token${index}` });
        }

        expect(drawn.count - mounted).toBe(0);

        await apply({ type: 'item', item: assistantItem('Complete answer.', false) });

        expect(container.textContent).toContain('Complete answer.');
    });

    test('a block at a time, holds the paragraph being written back until the next one starts', async () => {
        const { container } = await mountReply('blocks', assistantItem('First paragraph.\n\nSecond paragraph.\n\nTail line\nword', true));

        for (const word of [' one', ' two', ' three']) {
            await apply({ type: 'delta', itemId: 'reply', text: word });
        }

        expect(container.textContent).toContain('First paragraph.');
        expect(container.textContent).toContain('Second paragraph.');
        expect(container.textContent).not.toContain('Tail line');

        await apply({ type: 'delta', itemId: 'reply', text: '\n\nNext paragraph' });

        expect(container.textContent).toContain('word one two three');
        expect(container.textContent).not.toContain('Next paragraph');
    });
});
