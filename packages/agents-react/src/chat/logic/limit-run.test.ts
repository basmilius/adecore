import { describe, expect, test } from 'bun:test';
import { HOST_TASK_ORIGIN, type ChatNoteItem, type ChatSubagentItem, type ChatToolItem, type ChatTurnItem } from '@adecore/agent-contracts';
import type { ChatThreadItem } from '../../chat-sink';
import type { ToolLook } from '../../host/host';
import type { TimelineRow } from '../../host/timeline-row';
import { bookmarkRows } from './bookmarks';
import { agentsRefused, limitRowsOf, type LimitRow } from './limit-run';
import { rowOfTick, ticksOf } from './scrubber';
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

function agent(id: string, turnId: string, description: string, extra: Partial<ChatSubagentItem> = {}): ChatSubagentItem {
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
        itemsTruncated: false,
        ...extra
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
const FAILED_WAKE: Partial<ChatTurnItem> = { origin: 'agent', label: 'Review the parser', taskToolUseId: 'a1', taskFailed: true };
const limitRows = (rows: readonly TimelineRow[]): LimitRow[] => rows.filter((row) => row.kind === 'limit');

describe('a run of requests a limit refused', () => {
    const items = [...asked, refusedAgent('a1', 5000), ...refusedTurn('t2', 5100, FAILED_WAKE), refusedAgent('a2', 6000)];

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
        const rows = deriveTimelineRows([...asked, note('n1', 5000), ...refusedTurn('t2', 5100, {}, false), note('n2', 6000)], options);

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

describe('an error of a turn that is no limit', () => {
    // A host that named a limit on every error while a window of the plan was spent wrote these.
    const stopped = turn('t1', 100, { state: 'error', limit: { kind: 'usage' } });

    test('keeps the way to sign in', () => {
        const signIn = { account: 'work' };
        const rows = deriveTimelineRows([stopped, note('n1', 110, { turnId: 't1', text: 'Session expired', limit: { kind: 'usage' }, signIn })], options);

        expect(rows.at(-1)).toMatchObject({ kind: 'note', id: 'n1', signIn });
        expect(limitRows(rows)).toEqual([]);
    });

    test('keeps its explanation, also beside a refused sub-agent', () => {
        const items = [
            stopped,
            refusedAgent('a1', 105),
            note('n1', 110, { turnId: 't1', text: 'The request failed: invalid request' }),
            note('n2', 120, { turnId: 't1', text: 'Prompt is too long', limit: { kind: 'usage' } })
        ];
        const rows = deriveTimelineRows(items, { ...options, expandedTurns: new Set(['t1']) });

        expect(rows.flatMap((row) => (row.kind === 'note' ? [row.text] : []))).toEqual(['The request failed: invalid request', 'Prompt is too long']);
        expect(limitRows(rows).flatMap((row) => row.failures.map((failure) => failure.id))).toEqual(['note-a1']);
    });
});

test('an error without the mark of a limit keeps its line beside a marked request', () => {
    const limit = { kind: 'overload' as const };
    const items = [
        turn('t1', 100, { state: 'error', limit }),
        note('n1', 110, { turnId: 't1', text: 'The request failed: overloaded', limit }),
        note('n2', 120, { turnId: 't1', text: 'Prompt is too long' })
    ];
    const rows = deriveTimelineRows(items, { ...options, expandedTurns: new Set(['t1']) });

    expect(rows.flatMap((row) => (row.kind === 'note' ? [row.text] : []))).toEqual(['Prompt is too long']);
    expect(limitRows(rows)[0]!.failures.map((failure) => failure.turn)).toEqual([undefined]);
});

describe('refusals in one turn', () => {
    const inTurn = (marked: boolean): ChatThreadItem[] => {
        const [head, ...rest] = refusedTurn('t1', 100, {}, marked);
        const of = (id: string): ChatNoteItem => note(id, 90, { turnId: 't1', ...(marked ? { limit: { kind: 'usage' }, parentToolUseId: id } : {}) });

        return [head!, of('a1'), of('a2'), ...rest];
    };

    for (const marked of [true, false]) {
        test(`of two sub-agents and the chat are three, marked ${marked}`, () => {
            expect(limitRows(deriveTimelineRows(inTurn(marked), options))[0]!.failures.map((failure) => failure.id)).toEqual(['a1', 'a2', 't1-request']);
        });
    }

    test('without a mark and without the answer of the chat keep every line', () => {
        const items = inTurn(false).filter((item) => item.kind !== 'assistant');

        expect(deriveTimelineRows(items, options).flatMap((row) => (row.kind === 'note' ? [row.id] : []))).toHaveLength(1);
        expect(deriveTimelineRows(items, { ...options, expandedTurns: new Set(['t1']) }).flatMap((row) => (row.kind === 'note' ? [row.id] : []))).toEqual([
            'a1',
            'a2',
            't1-request',
            't1-error'
        ]);
    });

    test('of the chat stay two on the same open line when the turn ends', () => {
        const limit = { kind: 'usage' as const };
        const live = [
            turn('t1', 100, { state: 'running', endedAt: undefined }),
            note('n1', 110, { turnId: 't1', limit }),
            note('n2', 120, { turnId: 't1', limit })
        ];
        const settled = [turn('t1', 100, { state: 'error', limit }), ...live.slice(1), note('n3', 130, { turnId: 't1', text: LIMIT, limit })];
        const derive = createTimelineDeriver();
        const [before] = limitRows(derive(live, { ...options, activeTurnId: 't1' }));
        const [after] = limitRows(derive(settled, { ...options, expandedGroups: new Set(before!.toggleIds) }));

        expect(before!.failures).toHaveLength(2);
        expect(after).toMatchObject({ id: before!.id, expanded: true, failures: [{ id: 'n1' }, { id: 'n2', text: LIMIT, turn: { id: 't1' } }] });
    });

    test('that become one line keep it open, and close it at once', () => {
        const limit = { kind: 'usage' as const };
        const live = [
            turn('t1', 100, { state: 'running', endedAt: undefined }),
            note('n1', 110, { turnId: 't1', limit }),
            reply('r2', 't1', 115, LIMIT),
            note('n2', 120, { turnId: 't1', limit })
        ];
        const rows = limitRows(deriveTimelineRows(live, { ...options, activeTurnId: 't1' }));
        const settled = [turn('t1', 100, { state: 'error', limit }), ...live.slice(1), note('n3', 130, { turnId: 't1', text: LIMIT, limit })];

        for (const opened of [rows.slice(1), rows]) {
            const ids = opened.flatMap((row) => row.toggleIds);
            const after = limitRows(deriveTimelineRows(settled, { ...options, expandedGroups: new Set(ids) }));

            expect(after).toHaveLength(1);
            expect(after[0]).toMatchObject({ expanded: true, toggleIds: ids });
        }
    });
});

test('counts sub-agents only while each of them failed', () => {
    const count = (extra: Partial<ChatSubagentItem>): number | null => {
        const items = [
            turn('t1', 1),
            agent('a1', 't1', 'Review the parser'),
            agent('a2', 't1', 'Check CI', extra),
            refusedAgent('a1', 5000),
            refusedAgent('a2', 5100)
        ];

        return agentsRefused(limitRows(deriveTimelineRows(items, options))[0]!.failures);
    };

    expect(count({ status: 'failed' })).toBe(2);
    expect(count({ status: 'running' })).toBeNull();
    expect(count({ status: 'done' })).toBeNull();
    expect(count({ status: 'failed', stopped: true })).toBeNull();
    expect(count({ status: 'failed', startedAt: 9000 })).toBeNull();
});

describe('the header of a turn a limit stopped at once', () => {
    const headerOf = (items: ChatThreadItem[]): string[] =>
        deriveTimelineRows(items, options).flatMap((row) => (row.kind === 'turn-start' ? [row.turn.id] : []));

    test('goes when the line names the refused sub-agent that woke it', () => {
        expect(headerOf([...asked, refusedAgent('a1', 5000), ...refusedTurn('t2', 5100, FAILED_WAKE)])).toEqual([]);
    });

    test('stays when the line does not say why the chat went on', () => {
        const otherFailure = note('n1', 5000, { text: 'The request failed: invalid request', parentToolUseId: 'a1' });

        expect(headerOf([...asked, ...refusedTurn('t2', 5100, FAILED_WAKE)])).toEqual(['t2']);
        expect(headerOf([...asked, otherFailure, ...refusedTurn('t2', 5100, FAILED_WAKE)])).toEqual(['t2']);
        expect(headerOf([...asked, refusedAgent('a2', 5000), ...refusedTurn('t2', 5100, FAILED_WAKE)])).toEqual(['t2']);
        expect(headerOf([refusedAgent('a1', 5000), ...refusedTurn('t2', 5100, FAILED_WAKE)])).toEqual(['t2']);
        expect(headerOf([...asked, refusedAgent('a1', 5000), ...refusedTurn('t2', 5100, { origin: 'agent', taskIds: ['one'] })])).toEqual(['t2']);
    });

    test('comes back once the sub-agent it names no longer shows that it failed', () => {
        const thread = (extra: Partial<ChatSubagentItem>): ChatThreadItem[] => [
            turn('t1', 1),
            agent('a1', 't1', 'Review the parser', extra),
            refusedAgent('a1', 5000),
            ...refusedTurn('t2', 5100, FAILED_WAKE)
        ];

        expect(headerOf(thread({}))).toEqual([]);
        expect(headerOf(thread({ status: 'running', startedAt: 8000 }))).toEqual(['t2']);
        expect(headerOf(thread({ status: 'done', startedAt: 8000 }))).toEqual(['t2']);
        expect(headerOf(thread({ status: 'failed', startedAt: 8000 }))).toEqual(['t2']);
        expect(headerOf(thread({ status: 'failed', stopped: true }))).toEqual(['t2']);

        const derive = createTimelineDeriver();
        derive(thread({}), options);
        expect(kinds(derive(thread({ status: 'done', startedAt: 8000 }), options))).toContain('turn-start');
    });

    test('leaves the reset in sight where it names a message or a task instead', () => {
        const limit = { kind: 'overload' as const };
        const notice = 'Resumed after the usage limit reset';

        for (const wake of [{ messageFrom: ['node'] }, { taskIds: ['one'] }]) {
            const rows = deriveTimelineRows(
                [
                    ...refusedTurn('t1', 100, { origin: 'agent', ...wake }),
                    turn('t2', 5100, { state: 'error', origin: 'agent', limit, label: 'the usage limit reset', ...wake }),
                    note('t2-again', 5100, { turnId: 't2', level: 'info', text: notice }),
                    note('t2-error', 5200, { turnId: 't2', text: 'Overloaded', limit })
                ],
                options
            );

            expect(kinds(rows)).toEqual(['turn-start', 'limit', 'turn-start', 'note', 'limit']);
            expect(rows[3]).toMatchObject({ text: notice });
        }
    });

    test('stays when a reset took the chat up, before an overload stopped it', () => {
        const limit = { kind: 'overload' as const };
        const again = [
            turn('t2', 5100, { state: 'error', origin: 'agent', limit, label: 'the usage limit reset' }),
            note('t2-again', 5100, { turnId: 't2', level: 'info', text: 'Resumed after the usage limit reset' }),
            note('t2-error', 5200, { turnId: 't2', text: 'Overloaded', limit })
        ];
        const rows = deriveTimelineRows([...refusedTurn('t1', 100), ...again], options);

        expect(kinds(rows)).toEqual(['limit', 'turn-start', 'limit']);
        expect(limitRows(rows).map((row) => row.limit)).toEqual(['usage', 'overload']);

        // Without a header the notice is all that says so.
        const unnamed = deriveTimelineRows([...refusedTurn('t1', 100), { ...again[0]!, origin: undefined } as ChatThreadItem, ...again.slice(1)], options);
        expect(kinds(unnamed)).toEqual(['limit', 'note', 'limit']);
    });
});

test('a bookmark and a wake keep their ticks once their items load', () => {
    const items = [...asked, ...refusedTurn('t2', 5100, { origin: 'agent', taskIds: ['one'], label: 'Review the parser' })];
    const bookmark = { itemId: 't2-reply', excerpt: LIMIT, createdAt: 5100 };
    const marks = bookmarkRows(deriveTimelineRows(items, options), [bookmark], Object.fromEntries(items.map((item) => [item.id, item])));
    const kindsOf = (ticks: ReturnType<typeof ticksOf>): string[] => ticks.map((tick) => tick.kind);

    expect(kindsOf(ticksOf([], new Map(), items, [bookmark]))).toEqual(['person', 'wake', 'bookmark']);
    expect(kindsOf(ticksOf(deriveTimelineRows(items, options), marks))).toEqual(['person', 'wake', 'bookmark']);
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

    test('and to the header of a turn it took in lands there, not on a message before it', () => {
        const woken = [refusedAgent('a1', 5000), ...refusedTurn('t2', 5100, FAILED_WAKE)];
        const message = note('m1', 50, { level: 'info', text: '', message: { from: 'node', title: 'Other chat', text: 'Hello' } });
        const thread = [message, ...asked, ...woken];
        const rows = deriveTimelineRows(thread, options);
        const index = rowOfTick(
            rows,
            'start-t2',
            Object.fromEntries(thread.map((item) => [item.id, item])),
            thread.map((item) => item.id)
        );

        expect(rows[index]?.kind).toBe('limit');
    });

    test('is known to a search of the app for every item the thread leaves out', () => {
        const rows = deriveTimelineRows(items, options);
        const id = limitRows(rows)[0]!.id;

        expect(limitRowsOf(rows)).toEqual(new Map(['note-a1', 'note-a2', 't2-error', 't2-request', 't2-reply', 't2'].map((item) => [item, id])));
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
        const attempt = (id: string, at: number, again: boolean): ChatThreadItem[] => [
            turn(id, at, { state: 'error', limit: { kind: 'overload' }, ...(again ? { origin: 'agent', label: 'the model was overloaded' } : {}) }),
            ...(again ? [note(`${id}-again`, at, { turnId: id, level: 'info', text: 'Tried again after the model was overloaded' })] : []),
            note(`${id}-error`, at, { turnId: id, text: 'Overloaded', limit: { kind: 'overload' } })
        ];
        const rows = deriveTimelineRows([...attempt('t1', 100, false), ...attempt('t2', 200, true)], options);

        expect(kinds(rows)).toEqual(['limit']);
        expect(rows[0]).toMatchObject({ limit: 'overload', failures: [{ turn: { id: 't1' } }, { turn: { id: 't2' } }] });
        expect(limitRowsOf(rows).get('t2-again')).toBe(rows[0]!.id);
    });

    test('keeps what a host wrote about it, such as where the chat went on', () => {
        const items = [...refusedTurn('t1', 100), note('continued-t1', 200, { turnId: 't1', level: 'info', text: 'Continued on another account' })];
        const rows = deriveTimelineRows(items, options);

        expect(kinds(rows)).toEqual(['limit', 'note']);
        expect(rows[1]).toMatchObject({ id: 'continued-t1', text: 'Continued on another account' });
        expect(limitRowsOf(rows).has('continued-t1')).toBe(false);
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
