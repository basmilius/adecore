import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatThreadInfo, ChatThreadItem } from '../chat-sink';
import { ChatScopeContext, type ChatScope } from '../scope';
import { useChats, useReportedModels, useReportedModelsByProvider } from './chats';

function infoOf(chatId: string, provider: ChatThreadInfo['provider'], model: string | null): ChatThreadInfo {
    return { chatId, provider, model, activeTurnId: null } as unknown as ChatThreadInfo;
}

test('reported model hooks cache per statusByKey and skip walking chats on streamed text deltas', async () => {
    const asked = { count: 0 };

    const scope = {
        id: 'reported-models-test',
        keyOf: (chatId: string) => `reported-models-test/${chatId}`,
        owns: (key: string) => {
            asked.count += 1;

            return key.startsWith('reported-models-test/');
        }
    } as unknown as ChatScope;

    const reply: ChatThreadItem = { id: 'reply', kind: 'assistant', turnId: 'turn-1', createdAt: 0, text: 'Hello', streaming: true };
    const store = useChats.getState();
    store.reset(scope.keyOf('chat-1'), infoOf('chat-1', 'claude', 'claude-sonnet-5'), [reply]);
    store.status(scope.keyOf('chat-2'), infoOf('chat-2', 'codex', 'gpt-5'));

    function Probe() {
        const claude = [...useReportedModels('claude')].sort().join(',');
        const byProvider = useReportedModelsByProvider();
        const codex = [...byProvider('codex')].sort().join(',');

        return `${claude}|${codex}`;
    }

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);

    try {
        await act(async () => {
            root.render(
                <ChatScopeContext.Provider value={scope}>
                    <Probe />
                </ChatScopeContext.Provider>
            );
        });

        expect(host.textContent).toBe('claude-sonnet-5|gpt-5');
        const before = asked.count;

        for (const word of [' there', ' and', ' more', ' words']) {
            await act(async () => {
                useChats.getState().apply(scope.keyOf('chat-1'), { type: 'delta', itemId: 'reply', text: word });
            });
        }

        expect(asked.count).toBe(before);

        await act(async () => {
            useChats.getState().status(scope.keyOf('chat-3'), infoOf('chat-3', 'claude', 'claude-opus-5'));
        });

        expect(host.textContent).toBe('claude-opus-5,claude-sonnet-5|gpt-5');
    } finally {
        await act(async () => {
            root.unmount();
        });

        host.remove();
        useChats.getState().forgetWhere((key) => key.startsWith('reported-models-test/'));
    }
});
