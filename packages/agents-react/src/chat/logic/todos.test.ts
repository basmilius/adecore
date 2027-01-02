import { describe, expect, test } from 'bun:test';
import type { ChatToolItem } from '@adecore/agent-contracts';
import type { ChatThreadItem } from '../../chat-sink';
import type { TimelineRow, TodoItem } from '../../host/timeline-row';
import { deriveTimelineRows } from './timeline';
import { messageTextOf } from './timeline-copy';
import { shortTodos, todoListOf, todosOf } from './todos';

const options = { expandedGroups: new Set<string>(), expandedTurns: new Set<string>(), expandedSubagents: new Set<string>(), activeTurnId: null };

function call(id: string, name: string, input: unknown, state: ChatToolItem['state'] = 'done'): ChatToolItem {
    return { id, kind: 'tool', createdAt: 1, turnId: 't1', toolUseId: id, name, input, output: null, state, parentToolUseId: null };
}

/* A plan as the backends write it: `x` is done, `>` is the one the agent is on. */
function plan(id: string, steps: string[], state?: ChatToolItem['state']): ChatToolItem {
    const status = (step: string): string => (step.startsWith('x') ? 'completed' : step.startsWith('>') ? 'in_progress' : 'pending');

    return call(id, 'TodoWrite', { todos: steps.map((step) => ({ content: step.slice(2), status: status(step), activeForm: step.slice(2) })) }, state);
}

function turn(state: 'running' | 'done' | 'aborted'): ChatThreadItem {
    return { id: 't1', kind: 'turn', createdAt: 0, turnId: 't1', state, endedAt: state === 'running' ? null : 10, costUsd: 0 } as ChatThreadItem;
}

const answer: ChatThreadItem = { id: 'a1', kind: 'assistant', createdAt: 5, turnId: 't1', text: 'Done.', streaming: false };

function listOf(rows: readonly TimelineRow[]): Extract<TimelineRow, { kind: 'todos' }> {
    const lists = rows.filter((row) => row.kind === 'todos');
    expect(lists).toHaveLength(1);

    return lists[0]!;
}

describe('the to-do list of a turn', () => {
    test('is one row where the agent began it, with what its last update says', () => {
        const rows = deriveTimelineRows(
            [
                turn('running'),
                call('r1', 'Read', { file_path: 'a.ts' }),
                plan('p1', ['> Parse', '- Test']),
                call('r2', 'Read', { file_path: 'b.ts' }),
                plan('p2', ['x Parse', '> Test']),
                call('r3', 'Read', { file_path: 'c.ts' })
            ],
            { ...options, activeTurnId: 't1' }
        );

        expect(rows.map((row) => row.kind)).toEqual(['working', 'work', 'todos', 'work-group']);

        expect(listOf(rows)).toMatchObject({
            id: 'p1',
            running: true,
            expanded: true,
            todos: [
                { text: 'Parse', state: 'done' },
                { text: 'Test', state: 'active' }
            ]
        });

        // The update between the two reads broke their run no more than a hidden line does.
        expect(rows[3]).toMatchObject({ tools: [{ id: 'r2' }, { id: 'r3' }] });
    });

    test('is nothing for an agent that keeps none, or cleared its own', () => {
        const kinds = (items: ChatThreadItem[]): string[] => deriveTimelineRows([turn('done'), ...items, answer], options).map((row) => row.kind);

        expect(kinds([])).toEqual(['assistant']);
        expect(kinds([plan('p1', [])])).toEqual(['assistant']);
        expect(kinds([plan('p1', ['> Parse']), plan('p2', [])])).toEqual(['assistant']);
        expect(kinds([plan('p1', []), plan('p2', ['> Parse'])])).toEqual(['todos', 'assistant']);
    });

    test('stays in sight after its turn, closed once all of it is done', () => {
        const items = [turn('done'), plan('p1', ['> Parse']), call('r1', 'Read', { file_path: 'a.ts' }), plan('p2', ['x Parse']), answer];
        const rows = deriveTimelineRows(items, options);

        expect(rows.map((row) => row.kind)).toEqual(['turn-fold', 'todos', 'assistant']);
        expect(rows[0]).toMatchObject({ counts: { steps: 1 }, hiddenCount: 1 });

        const list = listOf(rows);
        expect(list.expanded).toBe(false);
        expect(listOf(deriveTimelineRows(items, { ...options, expandedGroups: new Set([list.toggleId]) })).expanded).toBe(true);
    });

    test('stays open after a turn that stopped halfway, and a person closes it', () => {
        const items = [turn('aborted'), plan('p1', ['x Parse', '> Test'])];
        const list = listOf(deriveTimelineRows(items, options));

        expect(list).toMatchObject({ running: false, expanded: true });
        expect(listOf(deriveTimelineRows(items, { ...options, expandedGroups: new Set([list.toggleId]) })).expanded).toBe(false);
    });

    test('closes by itself also when a person had closed and opened it while the agent worked', () => {
        const during = listOf(deriveTimelineRows([turn('running'), plan('p1', ['> Parse'])], { ...options, activeTurnId: 't1' }));
        const toggled = { ...options, expandedGroups: new Set([during.toggleId]) };

        expect(listOf(deriveTimelineRows([turn('running'), plan('p1', ['x Parse'])], { ...toggled, activeTurnId: 't1' })).expanded).toBe(false);
        expect(listOf(deriveTimelineRows([turn('done'), plan('p1', ['x Parse'])], toggled)).expanded).toBe(false);
    });

    test('stays when a message in the middle splits the turn', () => {
        const steer: ChatThreadItem = { id: 'u2', kind: 'user', createdAt: 3, turnId: 't1', text: 'Also the docs.' };
        const rows = deriveTimelineRows([turn('done'), plan('p1', ['> Parse']), steer, plan('p2', ['x Parse', '> Docs']), answer], options);

        expect(rows.map((row) => row.kind)).toEqual(['todos', 'user', 'assistant']);
        expect(listOf(rows).todos).toHaveLength(2);
    });

    test('keeps what it said when a write of it failed, and shows that call', () => {
        const rows = deriveTimelineRows([turn('running'), plan('p1', ['> Parse']), plan('p2', ['x Parse'], 'error')], { ...options, activeTurnId: 't1' });

        expect(listOf(rows).todos).toEqual([{ text: 'Parse', state: 'active' }]);
        expect(JSON.stringify(rows.filter((row) => row.kind !== 'todos'))).toContain('"p2"');
    });

    test('copies as a list', () => {
        const list = listOf(deriveTimelineRows([turn('aborted'), plan('p1', ['x Parse', '> Test'])], options));
        expect(messageTextOf(list)).toBe('[x] Parse\n[ ] Test');
    });
});

test('a state nobody knows is a step that is still open', () => {
    for (const status of ['constructor', 'toString', 'cancelled', undefined, { toString: null }]) {
        expect(todosOf(call('p1', 'TodoWrite', { todos: [{ content: 'Read', status }] }))).toEqual([{ text: 'Read', state: 'open' }]);
    }
});

test('an input that holds no list stays a tool call', () => {
    expect(todosOf(call('p1', 'TodoWrite', { note: 'none' }))).toBeNull();
    expect(todosOf(call('p1', 'TodoWrite', { todos: [1, {}] }))).toBeNull();
    expect(todosOf(call('p1', 'Read', { todos: [] }))).toBeNull();
    expect(todosOf(call('p1', 'TodoWrite', { todos: [{ content: 'Parse', status: 'later' }] }))).toEqual([{ text: 'Parse', state: 'open' }]);
});

describe('shortTodos', () => {
    const list = (...states: TodoItem['state'][]): TodoItem[] => states.map((state, index) => ({ text: String(index), state }));
    const shown = (todos: TodoItem[]): unknown => {
        const short = shortTodos(todos);

        return short === null ? null : [short.done, short.shown.map((todo) => todo.text), short.more];
    };

    test('folds what is done and what comes later, so the step the agent is on stays in view', () => {
        const long = list(...Array<'done'>(9).fill('done'), 'active', 'open', 'open', 'open', 'open');
        expect(shown(long)).toEqual([9, ['9', '10', '11'], 2]);
    });

    test('keeps a step the agent is on further down, and never folds one step alone', () => {
        const ahead = list('open', 'open', 'open', 'open', 'open', 'open', 'open', 'open', 'active');
        expect(shown(ahead)).toEqual([0, ['0', '1', '8'], 6]);

        const near = list('done', 'done', 'done', 'done', 'done', 'active', 'open', 'open', 'open');
        expect(shown(near)).toEqual([5, ['5', '6', '7', '8'], 0]);
    });

    test('leaves a short list whole, and one that is all done', () => {
        expect(shown(list('done', 'active', 'open', 'open', 'open', 'open'))).toBeNull();
        expect(shown(list(...Array<'done'>(12).fill('done')))).toBeNull();
    });
});

describe('the list a turn has', () => {
    test('goes by the call that began it and says what the last update says', () => {
        const items = [plan('empty', []), plan('p1', ['> Parse', '- Test']), answer, plan('p2', ['x Parse', '> Test'])];

        expect(todoListOf(items)).toMatchObject({
            tool: { id: 'p1' },
            todos: [
                { text: 'Parse', state: 'done' },
                { text: 'Test', state: 'active' }
            ]
        });
    });

    test('is none once the agent cleared it', () => {
        expect(todoListOf([plan('p1', ['> Parse']), plan('p2', [])])).toBeNull();
    });
});
