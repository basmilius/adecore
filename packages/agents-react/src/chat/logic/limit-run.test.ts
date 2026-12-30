import { describe, expect, test } from 'bun:test';
import { HOST_TASK_ORIGIN, type ChatNoteItem, type ChatSubagentItem, type ChatToolItem, type ChatTurnItem } from '@adecore/agent-contracts';
import type { ChatThreadItem } from '../../chat-sink';
import type { ToolLook } from '../../host/host';
import type { TimelineRow } from '../../host/timeline-row';
import { agentsRefused, type LimitRow } from './limit-run';
import { rowOfTick } from './scrubber';
import { createTimelineDeriver, deriveTimelineRows, taskCallsOf } from './timeline';

const LIMIT = "You've hit your 5-hour limit · resets 12pm (Europe/Amsterdam)";
const options = { expandedGroups: new Set<string>(), expandedTurns: new Set<string>(), expandedSubagents: new Set<string>(), activeTurnId: null };

function turn(id: string, at: number, extra: Partial<ChatTurnItem> = {}): ChatTurnItem {
    return { id, kind: 'turn', createdAt: at, turnId: id, state: 'done', endedAt: at + 1000, costUsd: 0, ...extra };
}

function note(id: string, at: number, extra: Partial<ChatNoteItem> = {}): ChatNoteItem {
    return { id, kind: 'note', createdAt: at, turnId: null, level: 'error', text: 'The request failed: rate limit', ...extra };
}

function reply(id: string, turnId: string, at: number, text: string): ChatThreadItem {
    return { id, kind: 'assistant', createdAt: at, turnId, text, streaming: false, parentToolUseId: null };
}

function agent(id: string, turnId: string, description: string): ChatSubagentItem {
    return {
        id: `row-${id}`,
        kind: 'subagent',
        createdAt: 10,
        turnId,
        toolUseId: id,
        description,
        subagentType: null,
        prompt: null,
        background: true,
        status: 'failed',
        startedAt: 10,
        finishedAt: 5000,
        summary: null,
        result: null,
        usage: null,
        lastTool: null,
        itemsTruncated: false
    };
}

/* A turn the limit stopped at once: the answer, the request and the error of the turn all say so. */
function refusedTurn(id: string, at: number, extra: Partial<ChatTurnItem> = {}, marked = true): ChatThreadItem[] {
    const limit = marked ? { limit: { kind: 'usage' as const } } : {};

    return [
        turn(id, at, { state: 'error', limit: { kind: 'usage' }, ...extra }),
        reply(`${id}-reply`, id, at, LIMIT),
        note(`${id}-request`, at, { turnId: id, ...limit }),
        note(`${id}-error`, at, { turnId: id, text: LIMIT, ...limit })
    ];
}

const asked: ChatThreadItem[] = [
    turn('t1', 1),
    { id: 'u1', kind: 'user', createdAt: 1, turnId: 't1', text: 'review it' },
    agent('a1', 't1', 'Review the parser'),
    agent('a2', 't1', 'Check CI'),
    reply('r1', 't1', 20, 'The reviews are running.')
];

const refusedAgent = (id: string, at: number): ChatNoteItem => note(`note-${id}`, at, { limit: { kind: 'usage' }, parentToolUseId: id });
const kinds = (rows: readonly TimelineRow[]): string[] => rows.map((row) => row.kind);
const limitRows = (rows: readonly TimelineRow[]): LimitRow[] => rows.filter((row) => row.kind === 'limit');

describe('a run of requests a limit refused', () => {
    const items = [
        ...asked,
        refusedAgent('a1', 5000),
        ...refusedTurn('t2', 5100, { origin: 'agent', label: 'Review the parser', taskToolUseId: 'a1', taskFailed: true }),
        refusedAgent('a2', 6000)
    ];

    test('is one line under the reply, over the turns it goes on in', () => {
        const rows = deriveTimelineRows(items, options);

        expect(kinds(rows)).toEqual(['user', 'subagent', 'subagent', 'assistant', 'limit']);

        const [row] = limitRows(rows);
        expect(row).toMatchObject({ limit: 'usage', expanded: false });
        expect(row!.failures.map((failure) => [failure.agent?.name, failure.turn?.id])).toEqual([
            ['Review the parser', undefined],
            ['Review the parser', 't2'],
            ['Check CI', undefined]
        ]);
        expect(agentsRefused(row!.failures)).toBe(2);
    });

    test('ends where the chat goes on', () => {
        const rows = deriveTimelineRows(
            [...items, turn('t3', 9000, { origin: 'agent', label: 'the usage limit reset' }), reply('r3', 't3', 9100, 'Ready.')],
            options
        );

        expect(kinds(rows).slice(-3)).toEqual(['limit', 'turn-start', 'assistant']);
    });

    test('keeps its id and the other rows while it grows, and opens by that id', () => {
        const derive = createTimelineDeriver();
        const before = derive(items.slice(0, -1), options);
        const after = derive(items, options);
        const id = limitRows(before)[0]!.id;

        expect(limitRows(after)[0]).toMatchObject({ id });
        expect(after.slice(0, -1)).toEqual(before.slice(0, -1));
        expect(after[0]).toBe(before[0]!);
        expect(derive([...items], options)).toBe(after);
        expect(limitRows(derive(items, { ...options, expandedGroups: new Set([id]) }))[0]).toMatchObject({ expanded: true });
    });

    test('of a host that does not mark them is gathered by the turn that names the limit', () => {
        const rows = deriveTimelineRows([...asked, note('n1', 5000), ...refusedTurn('t2', 5100, { origin: 'agent' }, false), note('n2', 6000)], options);

        expect(limitRows(rows)).toHaveLength(1);
        expect(limitRows(rows)[0]!.failures).toHaveLength(3);
        expect(agentsRefused(limitRows(rows)[0]!.failures)).toBeNull();
        expect(kinds(rows)).not.toContain('note');
    });

    test('stays the notes it came as while nothing names the limit', () => {
        const rows = deriveTimelineRows([...asked, note('n1', 5000)], options);

        expect(rows.at(-1)).toMatchObject({ kind: 'note', id: 'n1', level: 'error', text: 'The request failed: rate limit' });
    });
});

describe('a jump to a refused request', () => {
    const items = [...asked, refusedAgent('a1', 5000), ...refusedTurn('t2', 5100), refusedAgent('a2', 6000)];
    const byId = Object.fromEntries(items.map((item) => [item.id, item]));
    const order = items.map((item) => item.id);

    test('lands on the line that gathered it, also for what the line says once for a whole turn', () => {
        const rows = deriveTimelineRows(items, options);
        const landing = (id: string): string | undefined => rows[rowOfTick(rows, id, byId, order)]?.kind;

        expect(['note-a1', 'note-a2', 't2-error', 't2-request', 't2-reply'].map(landing)).toEqual(Array(5).fill('limit'));
    });

    test('waits for the turn to open where the thread hides more of it than the limit', () => {
        const [head, ...rest] = refusedTurn('t3', 100);
        const worked: ChatThreadItem[] = [head!, reply('early', 't3', 105, 'First.'), reply('later', 't3', 110, 'I start with the parser.'), ...rest];
        const rows = deriveTimelineRows(worked, options);

        expect(kinds(rows)).toEqual(['turn-fold', 'assistant', 'limit']);
        expect(
            rowOfTick(
                rows,
                'early',
                Object.fromEntries(worked.map((item) => [item.id, item])),
                worked.map((item) => item.id)
            )
        ).toBe(-1);
    });
});

test('a task whose call gave way to its row, and whose sub-agent a limit refused, is one line for each', () => {
    const LOOKS: ToolLook[] = [
        { server: 'orbit', Mark: () => null, describe: (label) => ({ label }), openedTasks: ({ output }) => (output === null ? null : [output]) }
    ];
    const start: ChatToolItem = {
        id: 'start',
        kind: 'tool',
        createdAt: 5,
        turnId: 't1',
        toolUseId: 'start',
        name: 'mcp__orbit__crew_start',
        input: {},
        output: 'one',
        state: 'done',
        parentToolUseId: null
    };
    const task: ChatSubagentItem = { ...agent('task-one', 't1', 'Review the parser'), id: 'task-one', origin: HOST_TASK_ORIGIN };
    const items = [turn('t1', 1), start, task, reply('r1', 't1', 20, 'The review is running.'), refusedAgent('task-one', 5000), ...refusedTurn('t2', 5100)];
    const rows = deriveTimelineRows(items, { ...options, toolLooks: LOOKS });

    expect(rows.map((row) => row.id)).toEqual(['task-one', 'r1', 'limit-note-task-one']);
    expect(limitRows(rows)[0]!.failures.map((failure) => failure.agent?.name)).toEqual(['Review the parser', undefined]);

    const byId = Object.fromEntries(items.map((item) => [item.id, item]));
    const calls = taskCallsOf(items, LOOKS);
    const landing = (id: string): string | undefined => rows[rowOfTick(rows, calls.get(id) ?? id, byId)]?.id;

    expect(['start', 'task-one', 'note-task-one'].map(landing)).toEqual(['task-one', 'task-one', 'limit-note-task-one']);
});

describe('a turn a limit stopped', () => {
    test('keeps the message of the person, and says nothing of a turn that did nothing else', () => {
        const [head, ...rest] = refusedTurn('t1', 100);
        const rows = deriveTimelineRows([head!, { id: 'u1', kind: 'user', createdAt: 100, turnId: 't1', text: 'go on' }, ...rest], options);

        expect(kinds(rows)).toEqual(['user', 'limit']);
        expect(limitRows(rows)[0]!.failures).toHaveLength(1);
    });

    test('keeps what it did behind its header and its last reply in sight', () => {
        const [head, ...rest] = refusedTurn('t1', 100);
        const rows = deriveTimelineRows([head!, reply('r1', 't1', 110, 'I start with the parser.'), ...rest], options);

        expect(kinds(rows)).toEqual(['turn-fold', 'assistant', 'limit']);
    });

    test('gathers the tries over an overloaded model without the lines between them', () => {
        const attempt = (id: string, at: number): ChatThreadItem[] => [
            turn(id, at, { state: 'error', origin: 'agent', limit: { kind: 'overload' }, label: 'Overloaded model' }),
            note(`${id}-again`, at, { turnId: id, level: 'info', text: 'Tried again after the model was overloaded' }),
            note(`${id}-error`, at, { turnId: id, text: 'Overloaded', limit: { kind: 'overload' } })
        ];
        const rows = deriveTimelineRows([...attempt('t1', 100), ...attempt('t2', 200)], options);

        expect(kinds(rows)).toEqual(['limit']);
        expect(rows[0]).toMatchObject({ limit: 'overload', failures: [{ turn: { id: 't1' } }, { turn: { id: 't2' } }] });
    });

    test('leaves an error that is no limit an error', () => {
        const rows = deriveTimelineRows(
            [turn('t1', 100, { state: 'error' }), note('n1', 100, { turnId: 't1', text: 'The request failed: invalid request' })],
            options
        );

        expect(kinds(rows)).toEqual(['turn-fold', 'note']);
    });
});

test('a refused request of a turn that went on is told apart', () => {
    const rows = deriveTimelineRows([turn('t1', 100), note('n1', 200, { turnId: 't1', limit: { kind: 'overload' } }), reply('r1', 't1', 300, 'Done.')], {
        ...options,
        expandedTurns: new Set(['t1'])
    });

    expect(limitRows(rows)[0]).toMatchObject({ limit: 'overload', recovered: true });
});
