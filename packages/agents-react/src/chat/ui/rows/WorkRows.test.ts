import { describe, expect, test } from 'bun:test';
import {
    HOST_TASK_ORIGIN,
    taskRowId,
    type ChatSubagentItem,
    type ChatThinkingItem,
    type ChatToolItem,
    type ChatTurnItem,
    type ChatWorkflow
} from '@adecore/agent-contracts';
import { parseHTML } from 'linkedom';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatHostProvider, type ChatHostLayer } from '../../../host/host';
import { ChatScopeContext } from '../../../scope';
import { testScope } from '../../../scope.fixture.test';
import { turnCounts } from '../../logic/timeline';
import { FindRevealContext } from '../find-reveal';
import { Row } from './Rows';
import { TurnFoldRow, WorkingRow } from './TurnHeader';
import { WorkflowRow } from './WorkflowRow';
import { ToolBody, WorkGroupRow, WorkLiveRow, WorkRow } from './WorkRows';

const scope = testScope('work-rows-test');

function render(node: ReactNode): Document {
    return parseHTML(renderToStaticMarkup(createElement(ChatScopeContext.Provider, { value: scope }, node))).document;
}

function tool(input: unknown, output: string | null, name = 'Bash'): ChatToolItem {
    return {
        id: 'call',
        kind: 'tool',
        createdAt: 1_700_000_000_000,
        turnId: 't1',
        toolUseId: 'call',
        name,
        input,
        output,
        state: 'done',
        parentToolUseId: null
    };
}

describe('WorkRow', () => {
    test('a call with neither input nor output is a line, not a button', () => {
        const document = render(createElement(WorkRow, { tool: tool({}, null, 'TodoWrite') }));
        expect(document.querySelector('button')).toBeNull();
        expect(document.querySelector('svg.lucide-chevron-right')).toBeNull();
    });

    test('a call with something to show opens, and carries its time', () => {
        const document = render(createElement(WorkRow, { tool: tool({ command: 'ls' }, 'a.txt') }));
        const button = document.querySelector('button')!;
        expect(button.querySelector('time')!.getAttribute('dateTime')).toBe(new Date(1_700_000_000_000).toISOString());
        expect(button.querySelector('time')!.getAttribute('class')).toContain('hidden');
        expect(button.querySelector('svg.lucide-chevron-right')).not.toBeNull();
    });

    test('a shell command reads the same before the highlighter is in', () => {
        const command = `python3 -c 'print(1)'`;
        const document = render(createElement(WorkRow, { tool: tool({ command }, null) }));
        expect(document.querySelector('[data-find-field="summary"]')!.textContent).toBe(command);
        expect(document.querySelector('[data-find-field="summary"]')!.classList.contains('opacity-0')).toBe(false);
    });

    test('the arguments of an MCP call wait for a hover, and show while a find is on a hit', () => {
        for (const name of ['mcp__orbit__probe', 'orbit/probe']) {
            const row = createElement(WorkRow, { tool: tool({ target: 'moon-1' }, null, name) });
            const words = (element: ReactNode) => render(element).querySelector('[data-find-field="summary"]')!;
            const found = words(createElement(FindRevealContext, { value: { itemId: 'call', field: 'summary' } }, row));

            expect(words(row).querySelector('.opacity-0')?.textContent).toBe('moon-1');
            expect(found.textContent).toBe('moon-1');
            expect(found.querySelector('.opacity-0')).toBeNull();
        }
    });
});

describe('WorkGroupRow', () => {
    test.each(['done', 'error'] as const)('a group with a %s call shows its summary, and what failed in the error color', (state) => {
        const tools = [tool({ command: 'ls' }, null), { ...tool({ command: 'bun test' }, null), id: 'second', state }];
        const document = render(createElement(WorkGroupRow, { tools, summary: '2 commands', expanded: false, onToggle: () => undefined }));
        const button = document.querySelector('button')!;

        expect(button.getAttribute('aria-expanded')).toBe('false');
        expect(button.textContent).toContain('2 commands');
        expect(button.classList.contains('text-status-error')).toBe(false);
        expect(button.querySelector('.text-status-error')?.textContent ?? null).toBe(state === 'error' ? '1 failed' : null);
    });

    test('a thought that led to the calls titles them, with the count after it', () => {
        const thought: ChatThinkingItem = {
            id: 'thought',
            kind: 'thinking',
            turnId: 't1',
            createdAt: 1,
            text: 'The entry is written first. The index follows.',
            streaming: false,
            endedAt: 2
        };
        const closed = render(
            createElement(WorkGroupRow, { tools: [tool({}, null)], thought, summary: '1 command', expanded: false, onToggle: () => undefined })
        );
        const open = render(createElement(WorkGroupRow, { tools: [tool({}, null)], thought, summary: '1 command', expanded: true, onToggle: () => undefined }));

        expect(closed.querySelector('[data-find-field="text"]')!.textContent).toBe('The entry is written first.');
        expect(closed.querySelector('button')!.textContent).toContain('1 command');
        expect(closed.documentElement.textContent).not.toContain('The index follows.');
        expect(open.documentElement.textContent).toContain('The index follows.');

        // A first sentence too long for the line is read whole by opening it.
        expect(closed.querySelector('[data-find-field="text"]')!.classList.contains('truncate')).toBe(true);
        expect(open.querySelector('[data-find-field="text"]')!.classList.contains('truncate')).toBe(false);
    });

    test('a call a person stopped does not count as failed', () => {
        const tools = [tool({ command: 'ls' }, null), { ...tool({ command: 'sleep 60' }, 'rejected'), id: 'second', state: 'error' as const, stopped: true }];
        const document = render(createElement(WorkGroupRow, { tools, summary: 'Ran 2 commands', expanded: false, onToggle: () => undefined }));

        expect(document.querySelector('.text-status-error')).toBeNull();
    });
});

describe('what the host draws with the calls', () => {
    const host: ChatHostLayer = {
        renderToolCall: (call, chatId) => createElement('i', { 'data-call': call.id, 'data-chat': chatId }),
        renderToolGroup: (calls, chatId) => createElement('b', { 'data-group': calls.map((call) => call.id).join(' '), 'data-chat': chatId })
    };
    const worded: ChatHostLayer = {
        toolGroupLine: (calls, running) => (running ? { text: 'Drawing shapes' } : { text: 'Drew shapes', detail: `${calls.length} steps` })
    };

    const drawn = (layer: ChatHostLayer, node: ReactNode) => render(createElement(ChatHostProvider, { host: layer }, node));

    const first = tool({ command: 'ls' }, 'a.txt');
    const second = { ...tool({ command: 'bun test' }, null), id: 'second' };
    const busy = { ...tool({ command: 'bun run build' }, null), id: 'busy', state: 'running' as const };

    const group = (tools: ChatToolItem[], expanded: boolean, chatId?: string) =>
        createElement(WorkGroupRow, { ...(chatId === undefined ? {} : { chatId }), tools, summary: '2 commands', expanded, onToggle: () => undefined });

    const fold = (tools: ChatToolItem[], expanded: boolean) => {
        const turn: ChatTurnItem = { id: 't1', kind: 'turn', turnId: 't1', createdAt: 1000, state: 'done', endedAt: 2000, costUsd: 0 };
        const nothing = () => undefined;

        return createElement(Row, {
            row: { kind: 'turn-fold', id: 'fold-t1', turn, label: 'Worked, 1s', counts: turnCounts(tools), tools, hiddenCount: 1, expanded, expandable: true },
            chatId: 'chat',
            latestCard: null,
            toggleGroup: nothing,
            toggleCall: nothing,
            toggleTurn: nothing,
            toggleSubagent: nothing,
            openSubagent: nothing
        });
    };

    test.each([true, false])('a call has it under its line with open %p, before what the call opens to', (open) => {
        const call = { chatId: 'chat', fold: { open, onToggle: () => undefined } };

        for (const document of [
            drawn(host, createElement(WorkRow, { ...call, tool: first })),
            drawn(host, createElement(WorkLiveRow, { ...call, tool: { ...first, state: 'running' as const } }))
        ]) {
            expect(document.querySelectorAll('[data-call="call"][data-chat="chat"]')).toHaveLength(1);
            expect(document.querySelector('button + [data-call]')).not.toBeNull();
            expect(document.querySelector('[data-call] + *') !== null).toBe(open);
        }
    });

    test('a closed group and a folded turn have it with the calls they hide, and an open one has none', () => {
        for (const line of [(expanded: boolean) => group([first, second], expanded, 'chat'), (expanded: boolean) => fold([first, second], expanded)]) {
            expect(drawn(host, line(false)).querySelector('[data-chat="chat"]')?.getAttribute('data-group')).toBe('call second');
            expect(drawn(host, line(true)).querySelector('[data-group]')).toBeNull();
        }

        expect(drawn(host, fold([], false)).querySelector('[data-group]')).toBeNull();
    });

    test('the host words the line of a group, and the running call is then not named beside it', () => {
        const settled = drawn(worded, group([first, second], false)).querySelector('button')!;
        const running = drawn(worded, group([first, busy], false)).querySelector('button')!;

        expect(settled.textContent).toContain('Drew shapes');
        expect(settled.textContent).toContain('2 steps');
        expect(settled.textContent).not.toContain('2 commands');
        expect(running.textContent).toContain('Drawing shapes');
        expect(running.textContent).not.toContain('bun run build');
    });

    test('a host that hands null keeps the line of the thread, and draws nothing under it', () => {
        const silent: ChatHostLayer = { renderToolCall: () => null, renderToolGroup: () => null, toolGroupLine: () => null };

        for (const node of [group([first, busy], false, 'chat'), fold([first], false), createElement(WorkRow, { tool: first })]) {
            expect(drawn(silent, node).toString()).toBe(render(node).toString());
        }

        expect(drawn(silent, group([first, busy], false)).documentElement.textContent).toContain('bun run build');
    });
});

describe('WorkflowRow', () => {
    test('one that was cut off says so, and not in the color of a failure', () => {
        const call = { ...tool({}, null, 'Workflow'), state: 'error' as const, stopped: true };
        const document = render(createElement(WorkflowRow, { tool: call, workflow: { phases: [], agents: [] } as unknown as ChatWorkflow }));

        expect(document.documentElement.textContent).toContain('interrupted');
        expect(document.querySelector('.text-status-error')).toBeNull();
    });
});

describe('WorkingRow', () => {
    const startedAt = 1_700_000_000_000;

    test('says what the turn did so far, and how far the thinking got only while there is an estimate', () => {
        const counts = { ...turnCounts([]), steps: 2, errors: 1 };
        const working = render(createElement(WorkingRow, { startedAt, counts }));
        const thinking = render(createElement(WorkingRow, { startedAt, counts, thinkingTokens: 3_400 }));

        expect(working.querySelector('span.truncate')?.textContent).toBe('2 steps · 1 error');
        expect(working.querySelector('span.truncate .text-status-error')?.textContent).toBe('1 error');
        expect(thinking.querySelector('span.truncate')?.textContent).toBe('2 steps · 1 error · thinking, ~3.4K tokens');
    });

    test('a canceled task is no error, and one that failed is', () => {
        const failed = (id: string) =>
            ({ ...tool({}, null), id: taskRowId(id), kind: 'subagent', origin: HOST_TASK_ORIGIN, status: 'failed' }) as unknown as ChatSubagentItem;
        const counts = turnCounts([failed('canceled'), failed('broken')]);
        const tasks = { canceled: { status: 'cancelled', createdAt: 1, settledAt: 2 }, broken: { status: 'failed', createdAt: 1, settledAt: 2 } } as const;
        const host = { tasks: { useTasks: () => tasks, useTask: () => null } } as unknown as ChatHostLayer;
        const document = render(createElement(ChatHostProvider, { host }, createElement(WorkingRow, { startedAt, counts })));

        expect(counts.errors).toBe(2);
        expect(document.querySelector('.text-status-error')?.textContent).toBe('1 error');
    });

    test('shows a pause and no thinking while it waits on the person', () => {
        const waiting = render(createElement(WorkingRow, { startedAt, thinkingTokens: 3_400, waitingSince: startedAt + 1000 }));

        expect(waiting.querySelector('.text-status-needs-you svg.lucide-circle-pause')).not.toBeNull();
        expect(waiting.querySelector('.text-status-running')).toBeNull();
        expect(waiting.documentElement.textContent).not.toContain('thinking');
    });
});

describe('TurnFoldRow', () => {
    const turn: ChatTurnItem = { id: 't1', kind: 'turn', createdAt: 1_700_000_000_000, turnId: 't1', state: 'done', endedAt: null, costUsd: 0 };

    test('shows when the turn started', () => {
        const document = render(
            createElement(TurnFoldRow, { turn, label: 'Worked, 2m', counts: turnCounts([]), expanded: false, expandable: true, onToggle: () => undefined })
        );
        expect(document.querySelector('button time')).not.toBeNull();
    });

    test('a fold with nothing to open is a label, not a button', () => {
        const document = render(
            createElement(TurnFoldRow, {
                turn,
                label: 'Worked, 2m',
                counts: { ...turnCounts([]), steps: 2 },
                expanded: false,
                expandable: false,
                onToggle: () => undefined
            })
        );

        expect(document.querySelector('button')).toBeNull();
        expect(document.querySelector('svg.lucide-chevron-right')).toBeNull();
        expect(document.documentElement.textContent).toContain('Worked, 2m2 steps');
        expect(document.querySelector('time')).not.toBeNull();
    });
});

describe('ToolBody', () => {
    test('shows an MCP result that carries its data as text, as structured content and with metadata, once', () => {
        const data = { views: [{ id: 'view-1', name: 'Notes' }] };

        const result = {
            content: [{ type: 'text', text: JSON.stringify(data) }],
            structuredContent: data,
            _meta: { 'example.dev/trace': 'trace-7' }
        };

        const document = render(createElement(ToolBody, { tool: tool({ project: 'p' }, JSON.stringify(result), 'mcp__notes__view_list') }));
        const shown = document.querySelector('[data-find-field="output"]')!.textContent!;
        expect(shown).toBe(JSON.stringify(data));
        expect(shown).not.toContain('trace-7');
        expect(shown).not.toContain('structuredContent');
    });

    test('shows the structured content of an MCP result without text', () => {
        const result = { content: [], structuredContent: { count: 2 }, _meta: { trace: 'trace-7' } };
        const document = render(createElement(ToolBody, { tool: tool({}, JSON.stringify(result), 'mcp__notes__count') }));
        expect(document.querySelector('[data-find-field="output"]')!.textContent).toBe('{\n  "count": 2\n}');
    });
});
