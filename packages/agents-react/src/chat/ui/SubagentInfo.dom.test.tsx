import { expect, test } from 'bun:test';
import type { ChatSubagentItem } from '@adecore/agent-contracts';
import { UIProvider } from '@adecore/ui';
import i18next from 'i18next';
import { act, Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatThreadInfo } from '../../chat-sink';
import { ChatHostProvider } from '../../host/host';
import { ChatScopeContext, type ChatScope } from '../../scope';
import { useChats } from '../../state/chats';
import { SubagentInfo } from './SubagentInfo';

const scope: ChatScope = {
    id: 'subagent-info-test',
    keyOf: (chatId) => `subagent-info-test/${chatId}`,
    owns: (key) => key.startsWith('subagent-info-test/'),
    transport: { status: 'open', request: async () => ({}), on: () => () => {}, subscribeStatus: () => () => {} } as unknown as ChatScope['transport'],
    chats: {} as ChatScope['chats']
};

const KEY = scope.keyOf('chat');

const info: ChatThreadInfo = {
    chatId: 'chat',
    provider: 'claude',
    cwd: '/project',
    agentSessionId: null,
    model: null,
    selection: { model: 'model' },
    runtimeMode: 'default',
    status: 'running',
    running: true,
    activeTurnId: 't1',
    slashCommands: [],
    usage: { turns: 1 },
    background: []
} as unknown as ChatThreadInfo;

test('SubagentInfo does not re-render at 1 Hz while its status tooltip is closed', async () => {
    const intervals = new Map<number, { fn: () => void; ms: number }>();
    let nextTimer = 1;
    const realSetInterval = window.setInterval;
    const realClearInterval = window.clearInterval;

    window.setInterval = ((fn: () => void, ms?: number) => {
        const id = nextTimer++;
        intervals.set(id, { fn, ms: ms ?? 0 });

        return id;
    }) as typeof window.setInterval;

    window.clearInterval = ((id?: number) => {
        if (id !== undefined) {
            intervals.delete(id);
        }
    }) as typeof window.clearInterval;

    const startedAt = Date.now() - 5000;

    const subagent: ChatSubagentItem = {
        id: 'sa-1',
        kind: 'subagent',
        createdAt: startedAt,
        turnId: 't1',
        toolUseId: 'tu-1',
        description: 'Inspect code',
        subagentType: null,
        prompt: null,
        background: false,
        status: 'running',
        startedAt,
        finishedAt: null,
        summary: null,
        result: null,
        usage: null,
        lastTool: null,
        itemsTruncated: false
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let renders = 0;

    try {
        useChats.getState().reset(KEY, info, [subagent]);

        await act(async () => {
            root.render(
                <UIProvider i18n={i18next}>
                    <ChatHostProvider host={{}}>
                        <ChatScopeContext.Provider value={scope}>
                            <Profiler
                                id="subagent-info"
                                onRender={() => {
                                    renders += 1;
                                }}
                            >
                                <SubagentInfo chatId="chat" toolUseId="tu-1" />
                            </Profiler>
                        </ChatScopeContext.Provider>
                    </ChatHostProvider>
                </UIProvider>
            );
        });

        expect(renders).toBe(1);
        // No 1 Hz interval is registered while the status tooltip stays closed.
        expect(intervals.size).toBe(0);

        // Focusing the status indicator opens the tooltip, mounts the ticking label, and cleans up on blur.
        const indicator = container.querySelector('[role="img"]')!;

        await act(async () => {
            indicator.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        });

        const tooltip = document.querySelector('[role="tooltip"]');
        expect(tooltip !== null).toBe(true);
        expect(tooltip?.textContent).toMatch(/\d+s/);
        expect(intervals.size).toBe(1);

        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });

        expect(document.querySelector('[role="tooltip"]') === null).toBe(true);
        expect(intervals.size).toBe(0);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        useChats.getState().forget(KEY);
        window.setInterval = realSetInterval;
        window.clearInterval = realClearInterval;
    }
});
