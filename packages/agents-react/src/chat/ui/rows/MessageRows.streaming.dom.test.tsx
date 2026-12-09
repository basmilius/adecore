import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { ChatAssistantItem } from '@adecore/agent-contracts';
import { compileUi } from '@adecore/intelligent-ui';
import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatThreadInfo } from '../../../chat-sink';
import { ChatHostProvider, type ChatHost } from '../../../host/host';
import { ChatScopeContext, type ChatScope } from '../../../scope';
import { useChats } from '../../../state/chats';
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

function assistantItem(text: string, streaming: boolean): ChatAssistantItem {
    return { id: 'reply', kind: 'assistant', turnId: 'turn-1', createdAt: 0, text, streaming };
}

afterEach(() => {
    useChats.getState().forgetWhere((key) => key.startsWith('assistant-stream-test/'));
});

function installControlledRaf() {
    const callbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    const originalRequest = globalThis.requestAnimationFrame;
    const originalCancel = globalThis.cancelAnimationFrame;

    globalThis.requestAnimationFrame = (callback: FrameRequestCallback): number => {
        const id = nextId++;
        callbacks.set(id, callback);

        return id;
    };

    globalThis.cancelAnimationFrame = (id: number): void => {
        callbacks.delete(id);
    };

    return {
        step(now: number): void {
            const batch = [...callbacks.entries()];
            callbacks.clear();

            for (const [, callback] of batch) {
                callback(now);
            }
        },
        restore(): void {
            globalThis.requestAnimationFrame = originalRequest;
            globalThis.cancelAnimationFrame = originalCancel;
        }
    };
}

describe('AssistantRow streaming modes', () => {
    test('words mode does not re-render on store text deltas and reveals text on rAF ticks until settled', async () => {
        const raf = installControlledRaf();
        const initial = assistantItem('Hello ', true);
        useChats.getState().reset(scope.keyOf('chat'), info, [initial]);

        let renders = 0;
        const host: Partial<ChatHost> = { useStreaming: () => 'words' };
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);

        try {
            await act(async () => {
                root.render(
                    <ChatHostProvider host={host}>
                        <ChatScopeContext.Provider value={scope}>
                            <Profiler
                                id="assistant-words"
                                onRender={() => {
                                    renders += 1;
                                }}
                            >
                                <AssistantRow chatId="chat" item={initial} />
                            </Profiler>
                        </ChatScopeContext.Provider>
                    </ChatHostProvider>
                );
            });

            expect(container.textContent).toContain('Hello');
            const afterMount = renders;

            for (const chunk of ['world ', 'from ', 'streaming ', 'text.']) {
                await act(async () => {
                    useChats.getState().apply(scope.keyOf('chat'), { type: 'delta', itemId: 'reply', text: chunk });
                });
            }

            // Store text deltas update the reveal ref without triggering store-driven renders.
            expect(renders).toBe(afterMount);

            // Stepping rAF reveals words from the live store text.
            await act(async () => {
                raf.step(0);
                raf.step(100);
                raf.step(200);
                raf.step(300);
                raf.step(400);
                raf.step(500);
            });

            expect(container.textContent).toContain('world');
            expect(container.textContent).toContain('streaming');

            // A rAF tick where the reveal boundary does not move triggers no re-render.
            const beforeIdleTick = renders;

            await act(async () => {
                raf.step(505);
            });

            expect(renders).toBe(beforeIdleTick);

            // Final item wakes AssistantRow, closes the tail, and settles after the fade.
            const finalText = 'Hello world from streaming text.';

            await act(async () => {
                useChats.getState().apply(scope.keyOf('chat'), { type: 'item', item: assistantItem(finalText, false) });
            });

            await act(async () => {
                raf.step(600);
                raf.step(700);
                raf.step(1200);
            });

            expect(container.textContent).toContain(finalText);
        } finally {
            await act(async () => {
                root.unmount();
            });

            container.remove();
            raf.restore();
        }
    });

    test('words mode wakes immediately when UI blocks arrive mid-stream', async () => {
        const raf = installControlledRaf();
        const text = '```ui\n<Summary>Ready</Summary>\n```';
        const initial = assistantItem('```ui\n', true);
        useChats.getState().reset(scope.keyOf('chat'), info, [initial]);

        const host: Partial<ChatHost> = { useStreaming: () => 'words' };
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);

        try {
            await act(async () => {
                root.render(
                    <ChatHostProvider host={host}>
                        <ChatScopeContext.Provider value={scope}>
                            <AssistantRow chatId="chat" item={initial} />
                        </ChatScopeContext.Provider>
                    </ChatHostProvider>
                );
            });

            const ui = compileUi(text, { id: 'reply' });

            await act(async () => {
                useChats.getState().apply(scope.keyOf('chat'), { type: 'delta', itemId: 'reply', text: '<Summary>Ready</Summary>\n```' });
                useChats.getState().apply(scope.keyOf('chat'), { type: 'delta', itemId: 'reply', text: '', textLength: text.length, ui });
            });

            expect(container.textContent).toContain('Ready');
        } finally {
            await act(async () => {
                root.unmount();
            });

            container.remove();
            raf.restore();
        }
    });

    test('whole mode does not re-render on streaming text deltas and shows the reply once settled', async () => {
        const initial = assistantItem('Start', true);
        useChats.getState().reset(scope.keyOf('chat'), info, [initial]);

        let renders = 0;
        const host: Partial<ChatHost> = { useStreaming: () => 'whole' };
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);

        try {
            await act(async () => {
                root.render(
                    <ChatHostProvider host={host}>
                        <ChatScopeContext.Provider value={scope}>
                            <Profiler
                                id="assistant-whole"
                                onRender={() => {
                                    renders += 1;
                                }}
                            >
                                <AssistantRow chatId="chat" item={initial} />
                            </Profiler>
                        </ChatScopeContext.Provider>
                    </ChatHostProvider>
                );
            });

            expect(container.textContent).not.toContain('Start');
            const afterMount = renders;

            for (let i = 0; i < 10; i++) {
                await act(async () => {
                    useChats.getState().apply(scope.keyOf('chat'), { type: 'delta', itemId: 'reply', text: ` token${i}` });
                });
            }

            expect(renders).toBe(afterMount);

            await act(async () => {
                useChats.getState().apply(scope.keyOf('chat'), { type: 'item', item: assistantItem('Complete answer.', false) });
            });

            expect(renders).toBe(afterMount + 1);
            expect(container.textContent).toContain('Complete answer.');
        } finally {
            await act(async () => {
                root.unmount();
            });

            container.remove();
        }
    });

    test('blocks mode uses an incremental splitter without rescanning settled prefix lines on tail deltas', async () => {
        const prefix = 'BLOCKS_PREFIX_MARKER paragraph.\n\n' + Array.from({ length: 25 }, (_, index) => `Settled block ${index}.\n\n`).join('');
        const initial = assistantItem(prefix + 'Tail line\nword', true);
        useChats.getState().reset(scope.keyOf('chat'), info, [initial]);

        const host: Partial<ChatHost> = { useStreaming: () => 'blocks' };
        const container = document.createElement('div');
        document.body.append(container);
        const root = createRoot(container);

        await act(async () => {
            root.render(
                <ChatHostProvider host={host}>
                    <ChatScopeContext.Provider value={scope}>
                        <AssistantRow chatId="chat" item={initial} />
                    </ChatScopeContext.Provider>
                </ChatHostProvider>
            );
        });

        const original = String.prototype.split;
        let scanned = 0;

        const split = spyOn(String.prototype, 'split').mockImplementation(function (this: string, separator: unknown, limit?: number): string[] {
            const source = String(this);

            if (separator === '\n' && source.startsWith('BLOCKS_PREFIX_MARKER')) {
                scanned += source.length;
            }

            return Reflect.apply(original, this, [separator, limit]) as string[];
        });

        try {
            for (const word of [' one', ' two', ' three']) {
                await act(async () => {
                    useChats.getState().apply(scope.keyOf('chat'), { type: 'delta', itemId: 'reply', text: word });
                });
            }

            expect(container.textContent).toContain('BLOCKS_PREFIX_MARKER paragraph.');
            expect(container.textContent).not.toContain('word one two three');
            expect(scanned).toBe(0);

            await act(async () => {
                useChats.getState().apply(scope.keyOf('chat'), { type: 'delta', itemId: 'reply', text: '\n\nNext paragraph' });
            });

            expect(container.textContent).toContain('word one two three');
        } finally {
            split.mockRestore();

            await act(async () => {
                root.unmount();
            });

            container.remove();
        }
    });
});
