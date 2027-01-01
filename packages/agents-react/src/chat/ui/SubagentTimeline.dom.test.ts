import { expect, test } from 'bun:test';
import { workflowAgentRef, type ChatApprovalItem, type ChatSubagentResult } from '@adecore/agent-contracts';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatHostProvider, type ChatHostLayer } from '../../host/host';
import { ChatScopeContext } from '../../scope';
import { testScope } from '../../scope.fixture.test';
import type { ChatTransport } from '../../transport';
import { MAIN_AGENT, useSubagentView, type SubagentStep } from '../subagent-view';
import { SubagentTimeline } from './SubagentTimeline';

const approval: ChatApprovalItem = {
    id: 'approval-request',
    kind: 'approval',
    createdAt: 1,
    turnId: null,
    requestId: 'request',
    toolUseId: null,
    toolName: 'Bash',
    input: { command: 'cp -R source scripts' },
    description: null,
    canAllowAlways: false,
    decision: 'pending'
};

test('a child transcript leaves its waiting prompts to the main composer', async () => {
    const requests: Array<{ type: string; payload: unknown }> = [];

    const page: ChatSubagentResult = {
        items: [{ kind: 'note', id: 'working', createdAt: 0, turnId: null, level: 'info', text: 'Reviewing the changes' }],
        pending: [approval],
        history: { start: 0, cursor: null },
        source: 'claude-transcript',
        context: { provider: 'claude', cwd: '/child', chatId: 'hidden-child' },
        live: true
    };

    const transport = {
        status: 'open',
        request: async (type: string, payload: unknown) => {
            requests.push({ type, payload });

            return type === 'chat.subagent' ? page : {};
        },
        on: () => () => {},
        subscribeStatus: () => () => {}
    } as ChatTransport;

    const scope = testScope('child-approval-test', { transport });

    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);

    try {
        await act(async () => {
            root.render(createElement(ChatScopeContext.Provider, { value: scope }, createElement(SubagentTimeline, { chatId: 'parent', toolUseId: 'task' })));
        });

        expect(element.textContent).toContain('Reviewing the changes');
        expect(element.querySelector('.prompt-card')).toBeNull();
        expect(requests.filter((request) => request.type === 'chat.approve')).toEqual([]);
    } finally {
        await act(async () => {
            root.unmount();
        });

        element.remove();
    }
});

test('the host draws under the calls and the groups of a sub-agent too', async () => {
    const call = (id: string): ChatSubagentResult['items'][number] => ({
        kind: 'tool',
        id,
        createdAt: 0,
        turnId: null,
        toolUseId: id,
        name: 'Bash',
        input: { command: 'ls' },
        output: 'a.txt',
        state: 'done',
        parentToolUseId: null
    });

    const page: ChatSubagentResult = {
        items: [
            call('single'),
            { kind: 'assistant', id: 'reply', createdAt: 0, turnId: null, text: 'Two more.', streaming: false, parentToolUseId: null },
            call('first'),
            call('second')
        ],
        pending: [],
        history: { start: 0, cursor: null },
        source: 'claude-transcript',
        live: false
    };

    const transport = {
        status: 'open',
        request: async (type: string) => (type === 'chat.subagent' ? page : {}),
        on: () => () => {},
        subscribeStatus: () => () => {}
    } as ChatTransport;

    const host: ChatHostLayer = {
        renderToolCall: (tool, chatId) => createElement('i', { 'data-drawn': `${chatId} ${tool.id}` }),
        renderToolGroup: (tools, chatId) => createElement('b', { 'data-drawn': [chatId, ...tools.map((tool) => tool.id)].join(' ') })
    };

    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);
    const drawn = () => [...element.querySelectorAll('[data-drawn]')].map((part) => part.getAttribute('data-drawn'));

    try {
        await act(async () => {
            root.render(
                createElement(
                    ChatHostProvider,
                    { host },
                    createElement(
                        ChatScopeContext.Provider,
                        { value: testScope('child-host-test', { transport }) },
                        createElement(SubagentTimeline, { chatId: 'parent', toolUseId: 'task' })
                    )
                )
            );
        });

        expect(drawn()).toEqual(['parent single', 'parent first second']);

        await act(async () => element.querySelector<HTMLButtonElement>('[data-item-id="group-first"] button')!.click());

        expect(drawn()).toEqual(['parent single', 'parent first', 'parent second']);
    } finally {
        await act(async () => {
            root.unmount();
        });

        element.remove();
    }
});

test('drawn beside the chat it leaves out the way back and opens a child in a trail of its own', async () => {
    const page: ChatSubagentResult = {
        items: [
            {
                kind: 'tool',
                id: 'nested',
                createdAt: 0,
                turnId: null,
                toolUseId: 'nested',
                name: 'Workflow',
                input: {},
                output: null,
                state: 'running',
                parentToolUseId: null,
                workflow: {
                    name: 'nested review',
                    phases: [],
                    agents: [{ index: 0, label: 'reader', phaseIndex: null, agentId: 'a1', status: 'running', startedAt: 0, durationMs: null, lastTool: null }]
                }
            }
        ],
        pending: [],
        history: { start: 0, cursor: null },
        source: 'claude-transcript',
        live: true
    };

    const transport = {
        status: 'open',
        request: async (type: string) => (type === 'chat.subagent' ? page : {}),
        on: () => () => {},
        subscribeStatus: () => () => {}
    } as ChatTransport;

    const scope = testScope('beside-test', { transport });

    const opened: SubagentStep[] = [];
    const element = document.createElement('div');
    document.body.append(element);
    const root = createRoot(element);

    try {
        await act(async () => {
            root.render(
                createElement(
                    ChatScopeContext.Provider,
                    { value: scope },
                    createElement(SubagentTimeline, {
                        chatId: 'parent',
                        toolUseId: 'task',
                        info: false,
                        onOpenConversation: (step: SubagentStep) => opened.push(step)
                    })
                )
            );
        });

        expect(element.querySelector('section')).toBeNull();

        for (const button of ['[aria-expanded="false"]', '[data-workflow-agent="0"]']) {
            await act(async () => element.querySelector<HTMLButtonElement>(button)!.click());
        }

        expect(opened).toEqual([{ toolUseId: workflowAgentRef('a1'), description: 'reader' }]);
        expect(useSubagentView.getState().trails['beside-test/parent'] ?? MAIN_AGENT).toEqual(MAIN_AGENT);
    } finally {
        await act(async () => {
            root.unmount();
        });

        element.remove();
    }
});
