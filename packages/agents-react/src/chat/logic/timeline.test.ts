import { afterAll, beforeAll, describe, expect, mock, setSystemTime, spyOn, test } from 'bun:test';
import type { ChatSubagentItem, ChatToolItem, ChatTurnItem } from '@adecore/agent-contracts';
import { HOST_TASK_ORIGIN, notResumedNote } from '@adecore/agent-contracts';
import i18next from 'i18next';
import type { ChatThreadItem } from '../../chat-sink';
import type { CommandLook, ToolLook, ToolLookCall } from '../../host/host';
import { AGENTS_LOCALES } from '../../locales';
import { summarizeAside } from './card-rows';
import { questionCallsOf } from './question-calls';
import {
    agentTurnLabel,
    createTimelineDeriver,
    cardRunsOf,
    deriveTimelineRows,
    findSubagentBranch,
    isBlock,
    keepUnchangedRows,
    latestCardOf,
    summarizeGroup,
    taskCallsOf,
    turnCounts,
    turnLabel
} from './timeline';

function tool(id: string, name: string, input: unknown, state: ChatToolItem['state'] = 'done', turnId = 't1'): ChatToolItem {
    return {
        id,
        kind: 'tool',
        createdAt: 1,
        turnId,
        toolUseId: id,
        name,
        input,
        output: '',
        state,
        parentToolUseId: null
    };
}

const thread: ChatThreadItem[] = [
    { id: 't1', kind: 'turn', createdAt: 1000, turnId: 't1', state: 'done', endedAt: 13_000, costUsd: 0 },
    { id: 'u1', kind: 'user', createdAt: 1000, turnId: 't1', text: 'fix it' },
    tool('r1', 'Read', { file_path: 'a.ts' }),
    tool('r2', 'Read', { file_path: 'b.ts' }),
    tool('e1', 'Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }),
    { id: 'a1', kind: 'assistant', createdAt: 5000, turnId: 't1', text: 'Done.', streaming: false }
];

const options = { expandedGroups: new Set<string>(), expandedTurns: new Set<string>(), expandedSubagents: new Set<string>(), activeTurnId: null };

describe('isBlock', () => {
    test('a changed files card is a block, so both threads set it apart from the tool lines above it', () => {
        const rows = deriveTimelineRows(thread, { ...options, expandedTurns: new Set(['t1']) });
        const kinds = rows.filter(isBlock).map((row) => row.kind);
        expect(kinds).toEqual(['assistant', 'changed-files']);
    });
});

describe('the base moving during a turn', () => {
    const rowsFor = (heads: { checkpointHead?: string; checkpointHeadAfter?: string }) => {
        const turn = {
            ...thread[0]!,
            checkpoint: 'tree',
            checkpointDiff: { files: [{ path: 'a.ts', status: 'modified', added: 1, deleted: 0, patch: '' }], truncated: false },
            ...heads
        };

        const rows = deriveTimelineRows([turn as ChatThreadItem, ...thread.slice(1)], { ...options, expandedTurns: new Set(['t1']) });

        return rows.find((row) => row.kind === 'changed-files');
    };

    test('is named only when both heads are there and differ', () => {
        expect(rowsFor({ checkpointHead: 'aaa', checkpointHeadAfter: 'bbb' })).toMatchObject({ baseMoved: { from: 'aaa', to: 'bbb' } });
        expect(rowsFor({ checkpointHead: 'aaa', checkpointHeadAfter: 'aaa' })).not.toHaveProperty('baseMoved');
        expect(rowsFor({ checkpointHead: 'aaa' })).not.toHaveProperty('baseMoved');
        expect(rowsFor({})).not.toHaveProperty('baseMoved');
    });
});

describe('deriveTimelineRows', () => {
    test('a tool run keeps its group identity and call order from the first call through completion', () => {
        const rowsOf = (first: ChatToolItem['state'], second: ChatToolItem['state'], third: ChatToolItem['state'], expandedGroups = new Set<string>()) =>
            deriveTimelineRows([tool('first', 'Read', {}, first), tool('second', 'Read', {}, second), tool('third', 'Read', {}, third)], {
                ...options,
                activeTurnId: 't1',
                expandedGroups
            }).map((row) => [row.kind, row.id]);

        const working = ['working', 'working-t1'];

        const line = [working, ['work-group', 'group-first']];
        expect(rowsOf('running', 'running', 'running')).toEqual(line);
        expect(rowsOf('done', 'running', 'running')).toEqual(line);
        expect(rowsOf('done', 'done', 'done')).toEqual(line);
        expect(rowsOf('done', 'done', 'running', new Set(['group-first']))).toEqual([
            working,
            ['work-group', 'group-first'],
            ['work', 'first'],
            ['work', 'second'],
            ['work-live', 'third']
        ]);
    });

    test('a call a person opened stays open in the group it joins, until a person closes that', () => {
        const calls = (first: ChatToolItem['state']): ChatThreadItem[] => [
            tool('make', 'Bash', { command: 'make' }, first),
            tool('ls', 'Bash', { command: 'ls' }, 'running')
        ];
        const derive = createTimelineDeriver();
        const openCalls = new Set(['make']);
        const rowsOf = (items: ChatThreadItem[], given: Partial<typeof options> = {}) => derive(items, { ...options, openCalls, ...given });

        expect(rowsOf(calls('running').slice(0, 1)).find((row) => row.id === 'make')).toMatchObject({ kind: 'work-live', open: true });

        for (const state of ['running', 'done'] as const) {
            const rows = rowsOf(calls(state));
            expect(rows.find((row) => row.kind === 'work-group')).toMatchObject({ expanded: true });
            expect(rows.find((row) => row.id === 'make')).toMatchObject({ kind: state === 'running' ? 'work-live' : 'work', nested: true, open: true });
        }

        const group = rowsOf(calls('done')).find((row) => row.kind === 'work-group')!;
        expect(rowsOf(calls('done'), { expandedGroups: new Set([group.toggleId]) }).some((row) => row.id === 'make')).toBe(false);
    });

    test('folding the one call that held its group open leaves the group open', () => {
        const calls = [tool('make', 'Bash', { command: 'make' }), tool('ls', 'Bash', { command: 'ls' }, 'running')];
        const derive = createTimelineDeriver();
        const held = derive(calls, { ...options, openCalls: new Set(['make']) }).find((row) => row.id === 'make');
        expect(held).toMatchObject({ holds: 'group-make' });

        // What a press on that call leaves behind.
        const folded = derive(calls, { ...options, openCalls: new Set(), expandedGroups: new Set(['group-make']) });
        expect(folded.find((row) => row.kind === 'work-group')).toMatchObject({ expanded: true, toggleId: 'group-make' });
        expect(folded.find((row) => row.id === 'make')).not.toHaveProperty('open');

        // A group with another reason to stay open keeps its own.
        const both = derive(calls, { ...options, openCalls: new Set(['make', 'ls']) });
        expect(both.some((row) => 'holds' in row)).toBe(false);
    });

    test('a failure leaves the group of a running turn closed', () => {
        const items = [
            tool('ok', 'Bash', { command: 'ls' }),
            tool('bad', 'Bash', { command: 'bun test' }, 'error'),
            tool('next', 'Bash', { command: 'ls' }, 'running')
        ];
        const rows = deriveTimelineRows(items, { ...options, activeTurnId: 't1' });

        expect(rows.map((row) => row.kind)).toEqual(['working', 'work-group']);
        expect(rows.at(-1)).toMatchObject({ expanded: false, toggleId: 'group-ok' });
    });

    test.each(['running', 'done', 'error'] as const)('a %s image stays outside a settled turn fold', (state) => {
        const items: ChatThreadItem[] = [
            thread[0]!,
            thread[1]!,
            tool('r1', 'Read', {}),
            tool('image', 'ImageGeneration', {}, state),
            tool('r2', 'Read', {}),
            thread[5]!
        ];

        const collapsed = deriveTimelineRows(items, options);
        expect(collapsed.map((row) => row.id)).toEqual(['u1', 'fold-t1', 'image', 'a1']);
        expect(collapsed[1]).toMatchObject({ hiddenCount: 2, counts: { steps: 3 } });
        expect(isBlock(collapsed[2]!)).toBe(true);
        const expanded = deriveTimelineRows(items, { ...options, expandedTurns: new Set(['t1']) });
        expect(expanded.map((row) => row.id)).toEqual(['u1', 'fold-t1', 'r1', 'image', 'r2', 'a1']);
    });

    test('a fold names exactly the calls it hides, each once and in order', () => {
        const items: ChatThreadItem[] = [
            thread[0]!,
            thread[1]!,
            tool('r1', 'Read', {}),
            tool('r2', 'Read', {}),
            tool('image', 'ImageGeneration', {}),
            tool('b1', 'Bash', { command: 'ls' }),
            thread[5]!
        ];
        const callsOf = (given: Partial<Parameters<typeof deriveTimelineRows>[1]> = {}) => {
            const fold = deriveTimelineRows(items, { ...options, ...given }).find((row) => row.kind === 'turn-fold');

            return fold?.kind === 'turn-fold' ? fold.tools.map((call) => call.id) : null;
        };

        expect(callsOf()).toEqual(['r1', 'r2', 'b1']);
        // The calls of an open group stand below it as rows too.
        expect(callsOf({ expandedGroups: new Set(['group-r1']) })).toEqual(['r1', 'r2', 'b1']);
        expect(callsOf({ hideTools: true })).toEqual([]);
    });

    test('a fold names the calls inside a card it hides', () => {
        const look: ToolLook = {
            server: 'deploy',
            Mark: () => null,
            describe: (name) => ({ label: name }),
            runCard: { takes: () => true, gathers: true, Card: () => null }
        };
        const items: ChatThreadItem[] = [
            thread[0]!,
            thread[1]!,
            tool('d1', 'mcp__deploy__build', {}),
            tool('b1', 'Bash', { command: 'ls' }),
            tool('d2', 'mcp__deploy__push', {}),
            thread[5]!
        ];
        const open = deriveTimelineRows(items, { ...options, toolLooks: [look], expandedTurns: new Set(['t1']) });
        const fold = open.find((row) => row.kind === 'turn-fold');

        expect(open.map((row) => row.kind)).toContain('work-card');
        expect(fold?.kind === 'turn-fold' && fold.tools.map((call) => call.id)).toEqual(['d1', 'b1', 'd2']);
    });

    test('hidden tools leave a settled turn its fold and a running turn its working row', () => {
        const hidden = { ...options, hideTools: true };
        const settled = deriveTimelineRows(thread, { ...hidden, expandedTurns: new Set(['t1']) });
        const running = deriveTimelineRows(thread.slice(0, 5), { ...hidden, activeTurnId: 't1' });

        expect(settled.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'assistant', 'changed-files']);
        expect(settled[1]).toMatchObject({ label: 'Worked, 12s' });
        expect(running.map((row) => row.kind)).toEqual(['user', 'working']);
    });

    test('hidden tools leave a fold of only tool lines a label that opens nothing, and one with more a fold that opens', () => {
        const hidden = { ...options, hideTools: true, expandedTurns: new Set(['t1']) };
        const thought: ChatThreadItem = {
            id: 'th1',
            kind: 'thinking',
            createdAt: 2000,
            turnId: 't1',
            text: 'Which file first?',
            streaming: false,
            endedAt: 3000
        };
        const onlyTools = deriveTimelineRows(thread, hidden);
        const withThought = deriveTimelineRows([...thread.slice(0, 2), thought, ...thread.slice(2)], hidden);

        expect(onlyTools[1]).toMatchObject({ kind: 'turn-fold', counts: { steps: 3 }, expandable: false, expanded: false });
        expect(withThought[1]).toMatchObject({ kind: 'turn-fold', expandable: true, expanded: true });
        expect(withThought.map((row) => row.id)).toContain('th1');
        expect(deriveTimelineRows(thread, { ...options, expandedTurns: new Set(['t1']) })[1]).toMatchObject({ expandable: true, expanded: true });
    });

    test('hidden tools keep a generated image in a folded turn, an opened one and a live one', () => {
        const hidden = { ...options, hideTools: true };
        const items: ChatThreadItem[] = [
            thread[0]!,
            thread[1]!,
            tool('r1', 'Read', {}),
            tool('image', 'ImageGeneration', {}),
            tool('r2', 'Read', {}),
            thread[5]!
        ];
        const collapsed = deriveTimelineRows(items, hidden);
        const expanded = deriveTimelineRows(items, { ...hidden, expandedTurns: new Set(['t1']) });
        const live = deriveTimelineRows(items.slice(0, 5), { ...hidden, activeTurnId: 't1' });

        expect(collapsed.map((row) => row.id)).toEqual(['u1', 'fold-t1', 'image', 'a1']);
        expect(collapsed[1]).toMatchObject({ expandable: false });
        expect(expanded.map((row) => row.id)).toEqual(['u1', 'fold-t1', 'image', 'a1']);
        expect(live.map((row) => row.id)).toEqual(['u1', 'working-t1', 'image']);
    });

    test('hidden tools keep a generated image in a thread without turns and before steering', () => {
        const hidden = { ...options, hideTools: true };
        const turnless = deriveTimelineRows(
            [
                { ...tool('r1', 'Read', {}), turnId: null },
                { ...tool('image', 'ImageGeneration', {}), turnId: null }
            ],
            hidden
        );
        const steered = deriveTimelineRows(
            [
                thread[0]!,
                thread[1]!,
                tool('r1', 'Read', {}),
                tool('image', 'ImageGeneration', {}),
                { id: 'u2', kind: 'user', createdAt: 3000, turnId: 't1', text: 'now the other one' },
                thread[5]!
            ],
            hidden
        );

        expect(turnless.map((row) => row.id)).toEqual(['image']);
        expect(steered.map((row) => row.id)).toEqual(['u1', 'image', 'u2', 'a1']);
    });

    test('a generated image interrupts tool grouping during a live turn', () => {
        const items: ChatThreadItem[] = [thread[0]!, thread[1]!, tool('r1', 'Read', {}), tool('image', 'ImageGeneration', {}), tool('r2', 'Read', {})];
        const rows = deriveTimelineRows(items, { ...options, activeTurnId: 't1' });
        expect(rows.map((row) => row.id)).toEqual(['u1', 'working-t1', 'r1', 'image', 'r2']);
        expect(rows.map((row) => row.kind)).toEqual(['user', 'working', 'work', 'work', 'work']);
    });

    test('a completed generation without assistant text needs no work fold', () => {
        const rows = deriveTimelineRows([thread[0]!, thread[1]!, tool('image', 'ImageGeneration', {})], options);
        expect(rows.map((row) => row.id)).toEqual(['u1', 'image']);
    });

    test('an image that settles after the closing answer keeps both visible', () => {
        const rows = deriveTimelineRows([thread[0]!, thread[1]!, tool('r1', 'Read', {}), thread[5]!, tool('image', 'ImageGeneration', {})], options);
        expect(rows.map((row) => row.id)).toEqual(['u1', 'fold-t1', 'a1', 'image']);
    });

    test('steering stays after the earlier response while running and after settling', () => {
        const conversation: ChatThreadItem[] = [
            { id: 't1', kind: 'turn', createdAt: 1, turnId: 't1', state: 'running', endedAt: null, costUsd: 0 },
            { id: 'u1', kind: 'user', createdAt: 1, turnId: 't1', text: 'Write about this project' },
            { id: 'a1', kind: 'assistant', createdAt: 2, turnId: 't1', text: 'I will read the project first.', streaming: false },
            tool('r1', 'Read', { file_path: 'a.ts' }),
            { id: 'u2', kind: 'user', createdAt: 3, turnId: 't1', text: 'Use the other project instead' },
            tool('r2', 'Read', { file_path: '../other/a.ts' }),
            { id: 'a2', kind: 'assistant', createdAt: 4, turnId: 't1', text: 'Here is the result.', streaming: false }
        ];

        const active = deriveTimelineRows(conversation, { ...options, activeTurnId: 't1' });
        expect(active.filter((row) => row.kind === 'user' || row.kind === 'assistant').map((row) => row.id)).toEqual(['u1', 'a1', 'u2', 'a2']);
        const settled = deriveTimelineRows([{ ...conversation[0]!, state: 'done', endedAt: 5 } as ChatTurnItem, ...conversation.slice(1)], options);
        expect(settled.filter((row) => row.kind === 'user' || row.kind === 'assistant').map((row) => row.id)).toEqual(['u1', 'a1', 'u2', 'a2']);
        expect(new Set(settled.map((row) => row.id)).size).toBe(settled.length);
    });

    test('a settled turn folds its work behind a label and keeps the final answer and changed files', () => {
        const rows = deriveTimelineRows(thread, options);
        expect(rows.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'assistant', 'changed-files']);
        expect(rows[1]).toMatchObject({ label: 'Worked, 12s', counts: { steps: 3, errors: 0 }, hiddenCount: 1, expanded: false });
        expect(rows[3]).toMatchObject({ tools: [{ id: 'e1' }] });
    });

    test('a turn that ends on a refused call keeps the answer before it in sight with the call and its denial, and folds an allowed one', () => {
        const refusal = (decision: 'deny' | 'allow'): ChatThreadItem[] => [
            { id: 't5', kind: 'turn', createdAt: 1000, turnId: 't5', state: 'done', endedAt: 9000, costUsd: 0 },
            { id: 'u5', kind: 'user', createdAt: 1000, turnId: 't5', text: 'create probe.txt' },
            tool('r5', 'Read', { file_path: 'a.ts' }, 'done', 't5'),
            { id: 'a5', kind: 'assistant', createdAt: 2000, turnId: 't5', text: 'I will create probe.txt.', streaming: false },
            tool('c5', 'Change', { description: 'Create probe.txt' }, 'error', 't5'),
            {
                id: 'p5',
                kind: 'approval',
                createdAt: 3000,
                turnId: 't5',
                requestId: 'r5',
                toolUseId: 'c5',
                toolName: 'Write',
                input: {},
                description: null,
                canAllowAlways: false,
                decision
            }
        ];

        expect(deriveTimelineRows(refusal('deny'), options).map((row) => row.id)).toEqual(['u5', 'fold-t5', 'a5', 'c5', 'p5']);
        expect(deriveTimelineRows(refusal('allow'), options).map((row) => row.id)).toEqual(['u5', 'fold-t5', 'a5']);
    });

    test('a line leads to the forks under a settled turn a fork went on after', () => {
        const rows = deriveTimelineRows(thread, { ...options, forkedTurns: new Set(['t1']) });
        expect(rows.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'assistant', 'changed-files', 'forks']);
        expect(rows[4]).toMatchObject({ id: 'forks-t1', turnId: 't1' });
        expect(deriveTimelineRows(thread, { ...options, forkedTurns: new Set(['t2']) }).map((row) => row.kind)).not.toContain('forks');
    });

    test('expanding the turn shows the grouped tool run, expanding the group shows every call', () => {
        const unfolded = deriveTimelineRows(thread, { ...options, expandedTurns: new Set(['t1']) });
        expect(unfolded.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'work-group', 'assistant', 'changed-files']);
        expect(unfolded[2]).toMatchObject({ summary: '2 files, 1 file edited', expanded: false });

        const group = (unfolded[2] as { id: string }).id;
        const everything = deriveTimelineRows(thread, { ...options, expandedTurns: new Set(['t1']), expandedGroups: new Set([group]) });
        expect(everything.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'work-group', 'work', 'work', 'work', 'assistant', 'changed-files']);
    });

    test('the active turn opens with its header and counts a running call in the line of the calls before it', () => {
        const active: ChatThreadItem[] = [
            { id: 't2', kind: 'turn', createdAt: 1, turnId: 't2', state: 'running', endedAt: null, costUsd: 0 },
            { id: 'u2', kind: 'user', createdAt: 1, turnId: 't2', text: 'go' },
            tool('b1', 'Bash', { command: 'ls' }, 'done', 't2'),
            tool('b2', 'Bash', { command: 'bun test' }, 'running', 't2'),
            { id: 'a2', kind: 'assistant', createdAt: 2, turnId: 't2', text: '', streaming: true }
        ];

        const rows = deriveTimelineRows(active, { ...options, activeTurnId: 't2' });
        expect(rows.map((row) => row.kind)).toEqual(['user', 'working', 'work-group', 'assistant']);
        expect(rows[2]).toMatchObject({ summary: '2 commands', expanded: false });
    });

    test('a turn the agent started itself opens on one line that says why it went on and how its work went', () => {
        const turn: ChatTurnItem = {
            id: 'ta',
            kind: 'turn',
            createdAt: 1000,
            turnId: 'ta',
            state: 'done',
            origin: 'agent',
            label: 'Report written',
            taskToolUseId: 'toolu_report',
            endedAt: 4000,
            costUsd: 0
        };

        const work = tool('r9', 'Read', { file_path: 'a.ts' }, 'done', 'ta');
        const items: ChatThreadItem[] = [
            turn,
            work,
            { id: 'a9', kind: 'assistant', createdAt: 3000, turnId: 'ta', text: 'The report is ready.', streaming: false }
        ];
        const rows = deriveTimelineRows(items, options);
        expect(rows.map((row) => row.kind)).toEqual(['turn-fold', 'assistant']);
        expect(rows[0]).toMatchObject({ id: 'fold-ta', label: 'Worked, 3s', start: { turn, label: 'Continued, "Report written" is done' } });

        const running: ChatThreadItem[] = [{ ...turn, state: 'running', endedAt: null }, work];
        const live = deriveTimelineRows(running, { ...options, activeTurnId: 'ta' });
        expect(live.map((row) => row.kind)).toEqual(['working', 'work']);
        expect(live[0]).toMatchObject({ start: { label: 'Continued, "Report written" is done' } });

        // With nothing folded behind it, the turn has no header to take the line in.
        const answer: ChatThreadItem[] = [turn, items[2]!];
        expect(deriveTimelineRows(answer, options).map((row) => row.kind)).toEqual(['turn-start', 'assistant']);
    });

    test('a message another node sent is said to the chat, and the turn it opened needs no line of its own', () => {
        const note = (id: string, from: string): ChatThreadItem => ({
            id,
            kind: 'note',
            createdAt: 500,
            turnId: null,
            level: 'info',
            text: `${from} sent a message: go`,
            message: { from, title: from, text: 'go' }
        });

        const turn: ChatTurnItem = {
            id: 'tm',
            kind: 'turn',
            createdAt: 1000,
            turnId: 'tm',
            state: 'done',
            origin: 'agent',
            label: 'Message from Lead',
            messageFrom: ['lead'],
            endedAt: 2000,
            costUsd: 0
        };

        const answer: ChatThreadItem = { id: 'am', kind: 'assistant', createdAt: 1500, turnId: 'tm', text: 'On it.', streaming: false };
        const rows = deriveTimelineRows([note('n1', 'lead'), turn, answer], options);
        expect(rows.map((row) => row.kind)).toEqual(['message', 'assistant']);
        expect(rows[0]).toMatchObject({ message: { from: 'lead', title: 'lead', text: 'go' }, createdAt: 500 });

        // A turn opened by a sender whose message is not right above it keeps its line.
        const both: ChatTurnItem = { ...turn, messageFrom: ['lead', 'docs'] };
        expect(deriveTimelineRows([note('n1', 'lead'), both, answer], options).map((row) => row.kind)).toEqual(['message', 'turn-start', 'assistant']);
        expect(deriveTimelineRows([note('n1', 'lead'), note('n2', 'docs'), both, answer], options).map((row) => row.kind)).toEqual([
            'message',
            'message',
            'assistant'
        ]);
    });

    test('a message that joined a turn stands where it landed, also once the turn settled', () => {
        const joined: ChatThreadItem = {
            id: 'n1',
            kind: 'note',
            createdAt: 2500,
            turnId: 't1',
            level: 'info',
            text: 'Lead sent a message: go',
            message: { from: 'lead', title: 'Lead', text: 'go' }
        };
        const items = [thread[0]!, thread[1]!, tool('r1', 'Read', {}), joined, tool('r2', 'Read', {})];

        expect(deriveTimelineRows(items, { ...options, activeTurnId: 't1' }).map((row) => row.id)).toEqual(['u1', 'working-t1', 'r1', 'n1', 'r2']);
        expect(deriveTimelineRows([...items, thread[5]!], options).map((row) => row.id)).toEqual(['u1', 'fold-t1', 'a1']);
    });

    test('pending approvals and questions stay off the transcript, answered ones are history', () => {
        const items: ChatThreadItem[] = [
            { id: 't3', kind: 'turn', createdAt: 1, turnId: 't3', state: 'running', endedAt: null, costUsd: 0 },
            {
                id: 'q',
                kind: 'question',
                createdAt: 1,
                turnId: 't3',
                requestId: 'r',
                questions: [{ id: '0', header: 'H', question: 'Q?', choices: [], multiSelect: false }],
                answers: null,
                state: 'pending'
            },
            {
                id: 'p',
                kind: 'approval',
                createdAt: 1,
                turnId: 't3',
                requestId: 'r2',
                toolUseId: null,
                toolName: 'Bash',
                input: {},
                description: null,
                canAllowAlways: false,
                decision: 'deny'
            }
        ];

        const rows = deriveTimelineRows(items, { ...options, activeTurnId: 't3' });
        expect(rows.map((row) => row.kind)).toEqual(['working', 'approval']);
    });

    test("a turn's checkpoint diff carries the card, also when no tool call reported an edit", () => {
        const checkpointDiff = { files: [{ path: 'src/a.ts', kind: 'update' as const, added: 2, deleted: 1, diff: '@@\n+a\n' }], truncated: false };

        const items: ChatThreadItem[] = [
            { id: 't4', kind: 'turn', createdAt: 1, turnId: 't4', state: 'done', endedAt: 2, costUsd: 0, checkpoint: 'abc', checkpointDiff },
            { id: 'u4', kind: 'user', createdAt: 1, turnId: 't4', text: 'patch it' },
            tool('s1', 'Bash', { command: 'sed -i s/a/b/ src/a.ts' }, 'done', 't4')
        ];

        const rows = deriveTimelineRows(items, options);
        expect(rows.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'changed-files']);
        expect(rows[2]).toMatchObject({ diff: checkpointDiff, checkpoint: true, tools: [] });
    });

    test('a checkpoint diff without files leaves the card out', () => {
        const items: ChatThreadItem[] = [
            {
                id: 't5',
                kind: 'turn',
                createdAt: 1,
                turnId: 't5',
                state: 'done',
                endedAt: 2,
                costUsd: 0,
                checkpoint: 'abc',
                checkpointDiff: { files: [], truncated: false }
            },
            { id: 'u5', kind: 'user', createdAt: 1, turnId: 't5', text: 'look around' },
            { ...tool('e5', 'Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }), turnId: 't5' }
        ];

        expect(deriveTimelineRows(items, options).map((row) => row.kind)).toEqual(['user', 'turn-fold']);
    });

    test('a subagent is one row that carries its own work, and its text stays out of the thread', () => {
        const subagent: ChatThreadItem = {
            id: 'sa1',
            kind: 'subagent',
            createdAt: 2,
            turnId: 't6',
            toolUseId: 'toolu_agent',
            description: 'Find the bug',
            subagentType: 'general-purpose',
            prompt: 'look around',
            background: true,
            status: 'running',
            startedAt: 2,
            finishedAt: null,
            summary: null,
            result: null,
            usage: null,
            lastTool: 'Grep',
            itemsTruncated: false
        };

        const items: ChatThreadItem[] = [
            { id: 't6', kind: 'turn', createdAt: 1, turnId: 't6', state: 'running', endedAt: null, costUsd: 0 },
            { id: 'u6', kind: 'user', createdAt: 1, turnId: 't6', text: 'find it' },
            subagent,
            { ...tool('c1', 'Grep', { pattern: 'x' }, 'done', 't6'), parentToolUseId: 'toolu_agent' },
            { id: 'c2', kind: 'assistant', createdAt: 3, turnId: 't6', text: 'the bug is in a.ts', streaming: false, parentToolUseId: 'toolu_agent' }
        ];

        const rows = deriveTimelineRows(items, { ...options, activeTurnId: 't6' });
        expect(rows.map((row) => row.kind)).toEqual(['user', 'working', 'subagent']);
        expect(rows[2]).toMatchObject({ id: 'sa1', expanded: false, children: [{ id: 'c1' }, { id: 'c2' }] });
        expect(deriveTimelineRows(items, { ...options, activeTurnId: 't6', expandedSubagents: new Set(['sa1']) })[2]).toMatchObject({ expanded: true });
    });

    test('an agent a subagent opened is a row under its parent, found from a header that names it', () => {
        const row = (id: string, toolUseId: string, parentToolUseId?: string): ChatThreadItem => ({
            id,
            kind: 'subagent',
            createdAt: 2,
            turnId: 't7',
            toolUseId,
            description: id,
            subagentType: null,
            prompt: null,
            background: false,
            status: 'running',
            startedAt: 2,
            finishedAt: null,
            summary: null,
            result: null,
            usage: null,
            lastTool: null,
            itemsTruncated: false,
            ...(parentToolUseId === undefined ? {} : { parentToolUseId })
        });

        const items: ChatThreadItem[] = [
            { id: 't7', kind: 'turn', createdAt: 1, turnId: 't7', state: 'running', endedAt: null, costUsd: 0 },
            { id: 'u7', kind: 'user', createdAt: 1, turnId: 't7', text: 'go' },
            row('middle', 'toolu_mid'),
            { ...tool('c1', 'Grep', { pattern: 'x' }, 'done', 't7'), parentToolUseId: 'toolu_mid' },
            row('leaf', 'toolu_leaf', 'toolu_mid'),
            row('deep', 'toolu_deep', 'toolu_leaf')
        ];

        const rows = deriveTimelineRows(items, { ...options, activeTurnId: 't7' });
        expect(rows.map((entry) => entry.kind)).toEqual(['user', 'working', 'subagent']);

        expect(rows[2]).toMatchObject({
            id: 'middle',
            children: [{ id: 'c1' }],
            nested: [{ id: 'leaf', children: [], nested: [{ id: 'deep', nested: [] }] }]
        });

        expect(findSubagentBranch(rows, 'toolu_deep')).toMatchObject({ index: 2, branch: { id: 'deep' } });
        expect(findSubagentBranch(rows, 'toolu_none')).toBeNull();
    });

    test('subagent tool calls of an older record stay hidden and items without a turn render as they are', () => {
        const items: ChatThreadItem[] = [
            { id: 'u', kind: 'user', createdAt: 1, turnId: null, text: 'old' },
            { ...tool('inner', 'Read', {}), turnId: null, parentToolUseId: 'task-1' },
            { id: 'a', kind: 'assistant', createdAt: 2, turnId: null, text: 'old answer', streaming: false }
        ];

        expect(deriveTimelineRows(items, options).map((row) => row.kind)).toEqual(['user', 'assistant']);
    });

    test('a workflow is a row of its own, and stays out of the fold of its settled turn until it ends', () => {
        const workflow = { name: 'review', phases: [{ index: 1, title: 'Read' }], agents: [] };

        const items = (state: ChatToolItem['state']): ChatThreadItem[] => [
            thread[0]!,
            thread[1]!,
            tool('r1', 'Read', { file_path: 'a.ts' }),
            { ...tool('wf', 'Workflow', { script: '' }, state), workflow },
            tool('r2', 'Read', { file_path: 'b.ts' }),
            { id: 'a1', kind: 'assistant', createdAt: 5000, turnId: 't1', text: 'It runs.', streaming: false }
        ];

        expect(deriveTimelineRows(items('running'), options).map((row) => [row.kind, row.id])).toEqual([
            ['user', 'u1'],
            ['turn-fold', 'fold-t1'],
            ['workflow', 'wf'],
            ['assistant', 'a1']
        ]);

        expect(deriveTimelineRows(items('done'), options).map((row) => row.kind)).toEqual(['user', 'turn-fold', 'assistant']);
        const unfolded = deriveTimelineRows(items('done'), { ...options, expandedTurns: new Set(['t1']) });
        expect(unfolded.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'work', 'workflow', 'work', 'assistant']);
    });

    test('a subagent stays out of the fold of its settled turn, also once it ends', () => {
        const subagent = (status: ChatSubagentItem['status']): ChatSubagentItem => ({
            id: 'sa1',
            kind: 'subagent',
            createdAt: 3,
            turnId: 't1',
            toolUseId: 'toolu_agent',
            description: 'Watch the build',
            subagentType: 'general-purpose',
            prompt: 'watch it',
            background: true,
            status,
            startedAt: 3,
            finishedAt: status === 'running' ? null : 9,
            summary: null,
            result: null,
            usage: null,
            lastTool: null,
            itemsTruncated: false
        });

        const items = (status: ChatSubagentItem['status']): ChatThreadItem[] => [
            thread[0]!,
            thread[1]!,
            tool('r1', 'Read', { file_path: 'a.ts' }),
            subagent(status),
            { id: 'a1', kind: 'assistant', createdAt: 5000, turnId: 't1', text: 'It runs in the background.', streaming: false }
        ];

        for (const status of ['running', 'done', 'failed'] as const) {
            expect(deriveTimelineRows(items(status), options).map((row) => [row.kind, row.id])).toEqual([
                ['user', 'u1'],
                ['turn-fold', 'fold-t1'],
                ['subagent', 'sa1'],
                ['assistant', 'a1']
            ]);
        }
    });
});

describe('keepUnchangedRows', () => {
    const expanded = { ...options, expandedTurns: new Set(['t1']) };

    test('keeps every row a new derivation holds the same, and the list itself when nothing changed', () => {
        const before = deriveTimelineRows(thread, expanded);
        const again = deriveTimelineRows(thread, expanded);

        expect(keepUnchangedRows(before, again)).toBe(before);
    });

    test('hands out the new row where a call changed, and keeps the rows around it', () => {
        const before = deriveTimelineRows(thread, expanded);
        const failed = thread.map((item) => (item.id === 'e1' ? tool('e1', 'Edit', { file_path: 'a.ts', old_string: 'x', new_string: 'y' }, 'error') : item));
        const after = keepUnchangedRows(before, deriveTimelineRows(failed, expanded));
        const edit = after.findIndex((row) => row.kind === 'work-group' || (row.kind === 'work' && row.tool.id === 'e1'));

        expect(after[edit]).not.toBe(before[edit]);
        expect(after.find((row) => row.id === 'u1')).toBe(before.find((row) => row.id === 'u1')!);
        expect(after.find((row) => row.id === 'a1')).toBe(before.find((row) => row.id === 'a1')!);
    });
});

describe('labels', () => {
    test('turnCounts', () => {
        const base = { steps: 0, thoughts: 0, questions: 0, subagents: 0, tasks: 0, messages: 0, errors: 0 };
        const child = { ...tool('3', 'Read', {}), parentToolUseId: 'toolu_agent' };

        expect(turnCounts([])).toEqual(base);
        expect(turnCounts([tool('1', 'Read', {}), tool('2', 'mcp__x', {}, 'error'), child])).toEqual({ ...base, steps: 2, errors: 1 });

        const failed: ChatSubagentItem = {
            id: 's',
            kind: 'subagent',
            createdAt: 1,
            turnId: 't1',
            toolUseId: 'toolu_agent',
            description: 'Look around',
            subagentType: null,
            prompt: null,
            background: false,
            status: 'failed',
            startedAt: 1,
            finishedAt: 2,
            summary: null,
            result: null,
            usage: null,
            lastTool: null,
            itemsTruncated: false
        };

        expect(turnCounts([failed])).toEqual({ ...base, subagents: 1, errors: 1 });
        expect(turnCounts([{ ...failed, stopped: true }])).toEqual({ ...base, subagents: 1 });
    });

    test('summarizeGroup', () => {
        expect(summarizeGroup([tool('1', 'Read', {}), tool('2', 'Read', {})])).toBe('2 files');
        expect(summarizeGroup([tool('1', 'Bash', {})])).toBe('1 command');
        expect(summarizeGroup([tool('1', 'PowerShell', {}), tool('2', 'PowerShell', {})])).toBe('2 commands');
        expect(summarizeGroup([tool('1', 'Bash', {}), tool('2', 'PowerShell', {})])).toBe('2 commands');
        expect(summarizeGroup([tool('1', 'Edit', { file_path: 'a' }), tool('2', 'Write', { file_path: 'a' })])).toBe('1 file edited');
        expect(summarizeGroup([tool('1', 'Read', {}), tool('2', 'Bash', {}), tool('3', 'mcp__x', {}), tool('4', 'Read', {})])).toBe(
            '2 files, 1 command, 1 tool'
        );
    });

    test('a run that only edits counts the files it touched, whichever tool touched them', () => {
        expect(summarizeGroup([tool('1', 'Edit', { file_path: 'a' }), tool('2', 'Edit', { file_path: 'a' })])).toBe('1 file edited');
        expect(summarizeGroup([tool('1', 'MultiEdit', { file_path: 'a' }), tool('2', 'ApplyPatch', { file_path: 'b' })])).toBe('2 files edited');
        expect(summarizeGroup([tool('1', 'Write', { file_path: 'a' }), tool('2', 'Write', { file_path: 'b' })])).toBe('2 files edited');
    });

    test('a patch counts the files in its changes, each once', () => {
        const patch = (id: string, paths: string[]): ChatToolItem => ({
            ...tool(id, 'ApplyPatch', { summary: paths.join(', ') }),
            changes: paths.map((path) => ({ path, kind: 'update', diff: '' }))
        });

        expect(summarizeGroup([patch('1', ['a.ts', 'b.ts', 'c.ts'])])).toBe('3 files edited');
        expect(summarizeGroup([patch('1', ['a.ts']), patch('2', ['a.ts'])])).toBe('1 file edited');
        expect(summarizeGroup([patch('1', ['a.ts', 'b.ts']), patch('2', ['b.ts'])])).toBe('2 files edited');
        expect(summarizeGroup([patch('1', [])])).toBe('1 file edited');
    });

    test('an edit that failed or was refused counts as a call, never as a file edited', () => {
        expect(summarizeGroup([tool('1', 'Write', { file_path: 'a' }, 'error')])).toBe('1 tool');
        expect(summarizeGroup([tool('1', 'Edit', { file_path: 'a' }), tool('2', 'Write', { file_path: 'b' }, 'error')])).toBe('1 file edited, 1 tool');
    });

    test('turnLabel', () => {
        expect(turnLabel({ id: 't', kind: 'turn', createdAt: 0, turnId: 't', state: 'aborted', endedAt: 8000, costUsd: 0 })).toBe('Stopped by you after 8s');
        expect(turnLabel({ id: 't', kind: 'turn', createdAt: 0, turnId: 't', state: 'done', endedAt: 72_000, costUsd: 0 })).toBe('Worked, 1m 12s');
        expect(turnLabel({ id: 't', kind: 'turn', createdAt: 0, turnId: 't', state: 'error', endedAt: 500, costUsd: 0 })).toBe('Failed after 1s');
    });

    test('an aborted turn the machine ended after a restart is not one the person stopped', () => {
        const turn = { id: 't', kind: 'turn' as const, createdAt: 0, turnId: 't', state: 'aborted' as const, endedAt: 8000, costUsd: 0 };

        const note = (text: string, level: 'info' | 'warning' = 'warning'): ChatThreadItem => ({
            id: 'n',
            kind: 'note',
            createdAt: 1,
            turnId: 't',
            level,
            text
        });

        expect(turnLabel(turn, [turn, note(notResumedNote('the agent had not started a session to resume yet'))])).toBe('Stopped after 8s');
        // Any other warning in a turn a person stopped (a CLI that retried, say) leaves it theirs.
        expect(turnLabel(turn, [turn, note('Codex could not resume its thread. Started a new one.')])).toBe('Stopped by you after 8s');
        expect(turnLabel(turn, [turn, { ...note(notResumedNote('x')), turnId: 'other' }])).toBe('Stopped by you after 8s');
    });

    test('agentTurnLabel', () => {
        const turn = { id: 't', kind: 'turn' as const, createdAt: 0, turnId: 't', state: 'done' as const, endedAt: 1, costUsd: 0 };
        expect(agentTurnLabel({ ...turn, origin: 'agent', label: 'slept', taskToolUseId: 'toolu_agent' })).toBe('Continued, "slept" is done');
        expect(agentTurnLabel({ ...turn, origin: 'agent', label: 'Lexer', taskToolUseId: 'toolu_agent', taskFailed: true })).toBe('Continued, "Lexer" failed');
        expect(agentTurnLabel({ ...turn, origin: 'agent' })).toBe('Continued by itself');
        expect(agentTurnLabel({ ...turn, origin: 'agent', wakeup: true })).toBe('Continued at a scheduled wake-up');
        expect(agentTurnLabel({ ...turn, origin: 'agent', label: 'Lexer', taskIds: ['task-1'] })).toBe('Continued, "Lexer" is done');
        expect(agentTurnLabel({ ...turn, origin: 'agent', label: 'Lexer, Docs', taskIds: ['task-1', 'task-2'] })).toBe('Continued, 2 tasks are done');

        expect(agentTurnLabel({ ...turn, origin: 'agent', label: 'Message from Lexer', messageFrom: ['chat-2'] })).toBe('Continued after a message');
        expect(agentTurnLabel({ ...turn, origin: 'agent', label: 'Messages from Lexer, Docs', messageFrom: ['chat-2', 'chat-3'] })).toBe(
            'Continued after 2 messages'
        );
    });

    test('a turn that failed before it said anything keeps its last error in sight, and folds the rest', () => {
        const failed: ChatThreadItem = { id: 'tf', kind: 'turn', createdAt: 1000, turnId: 'tf', state: 'error', endedAt: 9000, costUsd: 0 };
        const asked: ChatThreadItem = { id: 'uf', kind: 'user', createdAt: 1000, turnId: 'tf', text: 'go' };
        const error = (id: string): ChatThreadItem => ({ id, kind: 'note', createdAt: 8000, turnId: 'tf', level: 'error', text: 'The login no longer works.' });
        const ids = (items: ChatThreadItem[]): string[] => deriveTimelineRows(items, options).map((row) => row.id);

        expect(ids([asked, error('n1'), failed])).toEqual(['uf', 'fold-tf', 'n1']);
        expect(ids([asked, error('n1'), tool('r1', 'Read', {}, 'done', 'tf'), error('n2'), failed])).toEqual(['uf', 'fold-tf', 'n2']);
    });

    test('a warning about MCP servers stays in sight above the answer, until every server connected', () => {
        const ids = (mcpServers: string[]): string[] =>
            deriveTimelineRows(
                [
                    { id: 'tw', kind: 'turn', createdAt: 1000, turnId: 'tw', state: 'done', endedAt: 9000, costUsd: 0 },
                    { id: 'uw', kind: 'user', createdAt: 1000, turnId: 'tw', text: 'go' },
                    { id: 'nw', kind: 'note', createdAt: 1500, turnId: 'tw', level: 'warning', text: 'Without "tracker".', mcpServers },
                    tool('r1', 'Read', {}, 'done', 'tw'),
                    { id: 'aw', kind: 'assistant', createdAt: 8000, turnId: 'tw', text: 'Done.', streaming: false }
                ],
                options
            ).map((row) => row.id);

        expect(ids(['tracker'])).toEqual(['uw', 'fold-tw', 'nw', 'aw']);
        expect(ids([])).toEqual(['uw', 'fold-tw', 'aw']);
    });

    test('a turn the machine could not resume keeps what it last said in sight, under how long it ran', () => {
        const rows = deriveTimelineRows(
            [
                { id: 'tm', kind: 'turn', createdAt: 1000, turnId: 'tm', state: 'aborted', endedAt: 9000, costUsd: 0 },
                { id: 'um', kind: 'user', createdAt: 1000, turnId: 'tm', text: 'count to thirty' },
                tool('b1', 'Bash', { command: 'echo 1' }, 'done', 'tm'),
                { id: 'am', kind: 'assistant', createdAt: 5000, turnId: 'tm', text: 'Counted to twelve.', streaming: false },
                tool('b2', 'Bash', { command: 'echo 13' }, 'error', 'tm'),
                {
                    id: 'nm',
                    kind: 'note',
                    createdAt: 9500,
                    turnId: 'tm',
                    level: 'warning',
                    text: notResumedNote('it was already resumed after an earlier restart')
                }
            ],
            options
        );

        expect(rows.find((row) => row.kind === 'turn-fold')).toMatchObject({ label: 'Stopped after 8s' });
        expect(rows.some((row) => row.kind === 'assistant' && row.item.text === 'Counted to twelve.')).toBe(true);
    });

    test('a turn the CLI opened after a background command names a task, not a sub-agent', () => {
        const command = tool('toolu_bg', 'Bash', { command: 'sleep 3; echo ok', run_in_background: true }, 'done', 't0');
        const label = 'Background command "Run sleep" completed (exit code 0)';

        const rows = deriveTimelineRows(
            [
                { id: 't0', kind: 'turn', createdAt: 0, turnId: 't0', state: 'done', endedAt: 1000, costUsd: 0 },
                { id: 'u0', kind: 'user', createdAt: 0, turnId: 't0', text: 'start it' },
                command,
                {
                    id: 't1',
                    kind: 'turn',
                    createdAt: 2000,
                    turnId: 't1',
                    state: 'done',
                    endedAt: 3000,
                    costUsd: 0,
                    // The machine names no subagent row for a command, so the turn carries no `taskToolUseId`.
                    origin: 'agent',
                    label
                },
                { id: 'a1', kind: 'assistant', createdAt: 2500, turnId: 't1', text: 'It printed ok.', streaming: false }
            ],
            options
        );

        expect(rows.find((row) => row.kind === 'turn-start')).toMatchObject({ label: 'Continued, "Run sleep" is done' });
    });
});

describe('thinking rows', () => {
    const thinking = (streaming: boolean): ChatThreadItem => ({
        id: 'k1',
        kind: 'thinking',
        createdAt: 1000,
        turnId: 't2',
        text: 'weighing it',
        streaming,
        endedAt: streaming ? null : 9000
    });

    test('a stretch that still runs sits in front of the answer, inside the open turn', () => {
        const rows = deriveTimelineRows(
            [
                { id: 't2', kind: 'turn', createdAt: 1000, turnId: 't2', state: 'running', endedAt: null, costUsd: 0 },
                { id: 'u2', kind: 'user', createdAt: 1000, turnId: 't2', text: 'think' },
                thinking(true)
            ],
            { ...options, activeTurnId: 't2' }
        );

        expect(rows.map((row) => row.kind)).toEqual(['user', 'working', 'thinking']);
    });

    test('a settled stretch folds behind the turn label, before the answer it led to', () => {
        const rows = deriveTimelineRows(
            [
                { id: 't2', kind: 'turn', createdAt: 1000, turnId: 't2', state: 'done', endedAt: 13_000, costUsd: 0 },
                { id: 'u2', kind: 'user', createdAt: 1000, turnId: 't2', text: 'think' },
                thinking(false),
                { id: 'a2', kind: 'assistant', createdAt: 9000, turnId: 't2', text: 'Done.', streaming: false }
            ],
            { ...options, expandedTurns: new Set(['t2']) }
        );

        expect(rows.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'thinking', 'assistant']);
    });
});

describe('a thought before calls', () => {
    const running: ChatThreadItem = { id: 't2', kind: 'turn', createdAt: 1000, turnId: 't2', state: 'running', endedAt: null, costUsd: 0 };
    const asked: ChatThreadItem = { id: 'u2', kind: 'user', createdAt: 1000, turnId: 't2', text: 'fix it' };

    const thought = (id: string, text = 'The entry is written first.'): ChatThreadItem => ({
        id,
        kind: 'thinking',
        createdAt: 1000,
        turnId: 't2',
        text,
        streaming: false,
        endedAt: 2000
    });

    const call = (id: string, state: ChatToolItem['state']): ChatToolItem => ({ ...tool(id, 'Bash', { command: 'bun test' }, state, 't2'), createdAt: 3000 });

    const kinds = (items: ChatThreadItem[], activeTurnId: string | null = 't2') =>
        deriveTimelineRows(items, { ...options, activeTurnId }).map((row) => row.kind);

    test.each([false, true])('titles the calls it led to, also when they are listed (%s)', (expanded) => {
        const rows = deriveTimelineRows([running, asked, thought('k1'), call('r1', 'done'), call('b1', 'running')], {
            ...options,
            activeTurnId: 't2',
            expandedGroups: new Set(expanded ? ['group-r1'] : [])
        });

        expect(rows.map((row) => row.kind)).toEqual(['user', 'working', 'work-group', ...(expanded ? (['work', 'work-live'] as const) : [])]);
        expect(rows[2]).toMatchObject({ id: 'group-r1', thought: { id: 'k1' }, expanded });
    });

    test('stays a line of its own until it led to a call', () => {
        expect(kinds([running, asked, thought('k1')])).toEqual(['user', 'working', 'thinking']);
        expect(kinds([running, asked, thought('k1'), call('r1', 'running')])).toEqual(['user', 'working', 'work-group']);
    });

    test('goes along with an image being made right after it, and with none that comes after other calls', () => {
        const image = { ...call('image', 'running'), name: 'ImageGeneration' };
        const last = (items: ChatThreadItem[]) => deriveTimelineRows(items, { ...options, activeTurnId: 't2' }).at(-1);

        expect(last([running, asked, thought('k1'), image])).toMatchObject({ kind: 'work-live', thought: { id: 'k1' } });
        expect(last([running, asked, thought('k1'), call('r1', 'done'), image])).not.toHaveProperty('thought');
    });
});

test("a subagent's handback call reads as its report, and one without a message stays a tool call", () => {
    const items: ChatThreadItem[] = [
        tool('b1', 'Bash', { command: 'git diff' }, 'done', 'x'),
        tool('h1', 'SubagentHandback', { message: '## Review\n\nAll good.' }, 'done', 'x'),
        tool('h2', 'SubagentHandback', {}, 'done', 'x')
    ].map((item) => ({ ...item, turnId: null }));

    const rows = deriveTimelineRows(items, options);
    expect(rows.map((row) => row.kind)).toEqual(['work', 'report', 'work']);
    expect(rows[1]).toEqual({ kind: 'report', id: 'h1', text: '## Review\n\nAll good.' });
});

describe('a message sent with a command of a look', () => {
    /* An invented CLI whose `say <id> <text>` is a message, read back from its state. */
    const CHATTER: CommandLook = {
        program: 'chatter',
        Mark: () => null,
        describe: ([verb]) =>
            verb === undefined ? null : { label: verb, detailFrom: 1, group: { key: verb, sentence: (count) => `Used ${verb} ${count} times` } },
        sent: ({ args, heredoc, state }) => {
            const [verb, to, words] = args;

            if (verb !== 'say' || to === undefined || (words ?? heredoc) === undefined) {
                return null;
            }

            const said = words ?? heredoc;

            return said === null ? null : { to, text: said, state: state === 'error' ? 'failed' : 'delivered' };
        }
    };

    const LOOKS = [CHATTER];
    const looked = { ...options, commandLooks: LOOKS };
    const bash = (id: string, command: string, state: ChatToolItem['state'] = 'done'): ChatToolItem => tool(id, 'Bash', { command }, state);

    test('a line of only that call becomes a row of its own, with tool lines kept apart around it', () => {
        const items: ChatThreadItem[] = [bash('1', 'ls'), bash('2', "chatter say chat-b 'on it'"), bash('3', 'ls')].map((call) => ({ ...call, turnId: null }));
        const rows = deriveTimelineRows(items, looked);
        expect(rows.map((row) => row.kind)).toEqual(['work', 'sent', 'work']);
        expect(rows[1]).toMatchObject({ id: '2', sent: { to: 'chat-b', text: 'on it', state: 'delivered' } });
    });

    test.each([
        ['another program in front', "cd x && chatter say chat-b 'hi'"],
        ['a second call', "chatter say chat-b 'hi'; chatter say chat-c 'hi'"],
        ['a pipe into it', 'echo hi | chatter say chat-b'],
        ['a variable', 'chatter say chat-b "$MESSAGE"'],
        ['a command substitution', 'chatter say chat-b "$(cat note.md)"'],
        ['a verb that sends nothing', 'chatter read chat-b']
    ])('%s stays a tool line', (_label, command) => {
        const rows = deriveTimelineRows([{ ...bash('1', command), turnId: null }], looked);
        expect(rows.map((row) => row.kind)).toEqual(['work']);
    });

    test('one that was cut off is no error of its turn', () => {
        const call = bash('1', "chatter say chat-b 'hi'", 'error');
        expect(turnCounts([call], LOOKS)).toMatchObject({ messages: 1, errors: 1 });
        expect(turnCounts([{ ...call, stopped: true }], LOOKS)).toMatchObject({ messages: 1, errors: 0 });
    });

    test('a dollar in single quotes is text, and the body of a quoted heredoc is the message', () => {
        const dollar = deriveTimelineRows([{ ...bash('1', "chatter say chat-b 'costs $5'"), turnId: null }], looked);
        expect(dollar[0]).toMatchObject({ kind: 'sent', sent: { text: 'costs $5' } });
        const fed = deriveTimelineRows([{ ...bash('1', "chatter say chat-b <<'EOF'\ncosts $5\nEOF"), turnId: null }], looked);
        expect(fed[0]).toMatchObject({ kind: 'sent', sent: { text: 'costs $5\n' } });
        const filled = deriveTimelineRows([{ ...bash('1', 'chatter say chat-b <<EOF\ncosts $PRICE\nEOF'), turnId: null }], looked);
        expect(filled.map((row) => row.kind)).toEqual(['work']);
    });

    test('a settled turn folds it with the work and says how many went, failed ones among the calls', () => {
        const turn: ChatThreadItem[] = [
            { id: 't1', kind: 'turn', createdAt: 1000, turnId: 't1', state: 'done', endedAt: 13_000, costUsd: 0 },
            { id: 'u1', kind: 'user', createdAt: 1000, turnId: 't1', text: 'tell them' },
            bash('1', "chatter say chat-b 'one'"),
            bash('2', "chatter say chat-c 'two'"),
            bash('3', "chatter say chat-d 'three'", 'error'),
            { id: 'a1', kind: 'assistant', createdAt: 5000, turnId: 't1', text: 'Told them.', streaming: false }
        ];

        const rows = deriveTimelineRows(turn, looked);
        expect(rows.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'assistant']);
        expect(rows[1]).toMatchObject({ counts: { steps: 0, messages: 3, errors: 1 } });
        const open = deriveTimelineRows(turn, { ...looked, expandedTurns: new Set(['t1']) });
        expect(open.filter((row) => row.kind === 'sent')).toHaveLength(3);
    });

    test('hiding the tool lines keeps it', () => {
        const rows = deriveTimelineRows([{ ...bash('1', "chatter say chat-b 'hi'"), turnId: null }], { ...looked, hideTools: true });
        expect(rows.map((row) => row.kind)).toEqual(['sent']);
    });
});

describe('runs of a command look', () => {
    /* An invented CLI whose areas are its group keys. */
    const ORBIT: CommandLook = {
        program: 'orbit',
        brand: 'Orbit',
        Mark: () => null,
        describe: ([area]) =>
            area === undefined ? null : { label: area, detailFrom: 1, group: { key: area, sentence: (count) => `Used Orbit ${area} ${count} times` } },
        sentence: (count) => `Used Orbit ${count} times`
    };

    const LOOKS = [ORBIT];

    const bash = (id: string, command: string): ChatToolItem => tool(id, 'Bash', { command });

    const loose = (calls: ChatToolItem[]): ChatThreadItem[] => calls.map((call) => ({ ...call, turnId: null }));

    test('a group of one key reads as its sentence, and carries the look', () => {
        const calls = [bash('1', 'orbit probe a'), bash('2', 'sleep 1; orbit probe b')];
        expect(summarizeGroup(calls, LOOKS)).toBe('Used Orbit probe 2 times');
        const rows = deriveTimelineRows(loose(calls), { ...options, commandLooks: LOOKS });
        expect(rows).toEqual([expect.objectContaining({ kind: 'work-group', summary: 'Used Orbit probe 2 times', look: ORBIT })]);
    });

    test('keys apart read as the look, a look without a sentence of its own and a mix with plain shell as commands', () => {
        expect(summarizeGroup([bash('1', 'orbit probe a'), bash('2', 'orbit link b')], LOOKS)).toBe('Used Orbit 2 times');
        expect(summarizeGroup([bash('1', 'orbit probe a'), bash('2', 'orbit link b')], [{ ...ORBIT, sentence: undefined }])).toBe(
            'Used Orbit probe 1 times, Used Orbit link 1 times'
        );
        expect(summarizeGroup([bash('1', 'orbit probe a'), bash('2', 'ls')], LOOKS)).toBe('Used Orbit probe 1 times, 1 command');
        expect(summarizeGroup([bash('1', 'orbit probe a'), bash('2', 'orbit probe b')])).toBe('2 commands');
        const rows = deriveTimelineRows(loose([bash('1', 'orbit probe a'), bash('2', 'ls')]), { ...options, commandLooks: LOOKS });
        expect(rows).toEqual([expect.objectContaining({ kind: 'work-group', summary: 'Used Orbit probe 1 times, 1 command' })]);
        expect(rows[0]).not.toHaveProperty('look');
    });

    test('a mixed group says each key once, where its first call came, and counts the rest of the shell as commands', () => {
        const calls = [tool('r', 'Read', {}), bash('1', 'orbit probe a'), bash('2', 'ls'), bash('3', 'orbit probe b'), bash('4', 'orbit link c')];
        expect(summarizeGroup(calls, LOOKS)).toBe('1 file, Used Orbit probe 2 times, 1 command, Used Orbit link 1 times');
        expect(summarizeGroup(calls)).toBe('1 file, 4 commands');
    });
});

describe('runs of a tool look', () => {
    /* An invented MCP server whose tools are `<area>_<action>`, with `say` a message. */
    const ORBIT: ToolLook = {
        server: 'orbit',
        brand: 'Orbit',
        Mark: () => null,
        describe: (name) => {
            const area = name.split('_')[0]!;

            return { label: area, group: { key: area, sentence: (count) => `Used Orbit ${area} ${count} times` } };
        },
        sentence: (count) => `Used Orbit ${count} times`,
        sent: ({ tool: name, input }) => (name === 'say' && typeof input.text === 'string' ? { to: 'chat-b', text: input.text, state: 'delivered' } : null)
    };

    const LOOKS = [ORBIT];

    const loose = (calls: ChatToolItem[]): ChatThreadItem[] => calls.map((call) => ({ ...call, turnId: null }));

    test('calls in the shapes of different CLIs read as one look', () => {
        const calls = [tool('1', 'mcp__orbit__probe_send', {}), tool('2', 'orbit/probe_list', {}), tool('3', 'Tool', { description: 'orbit-probe_stop' })];
        expect(summarizeGroup(calls, [], LOOKS)).toBe('Used Orbit probe 3 times');
        expect(summarizeGroup([calls[0]!, tool('4', 'mcp__orbit__link_new', {})], [], LOOKS)).toBe('Used Orbit 2 times');
        expect(summarizeGroup(calls)).toBe('3 tools');
        const rows = deriveTimelineRows(loose(calls), { ...options, toolLooks: LOOKS });
        expect(rows).toEqual([expect.objectContaining({ kind: 'work-group', summary: 'Used Orbit probe 3 times', look: ORBIT })]);
    });

    test('a message is a row of its own and counts in a folded turn', () => {
        const turn: ChatThreadItem[] = [
            { id: 't1', kind: 'turn', createdAt: 1000, turnId: 't1', state: 'done', endedAt: 13_000, costUsd: 0 },
            tool('1', 'mcp__orbit__probe_send', {}),
            tool('2', 'mcp__orbit__say', { text: 'on it' }),
            { id: 'a1', kind: 'assistant', createdAt: 5000, turnId: 't1', text: 'Done.', streaming: false }
        ];

        expect(deriveTimelineRows(loose(turn.slice(2, 3) as ChatToolItem[]), { ...options, toolLooks: LOOKS })).toEqual([
            expect.objectContaining({ kind: 'sent', sent: { to: 'chat-b', text: 'on it', state: 'delivered' } })
        ]);
        expect(deriveTimelineRows(turn, { ...options, toolLooks: LOOKS })[0]).toMatchObject({
            kind: 'turn-fold',
            counts: { steps: 1, messages: 1 }
        });
    });
});

describe('a call that opened tasks', () => {
    const row = (taskId: string, turnId: string | null = 't1'): ChatSubagentItem => ({
        id: `task-${taskId}`,
        kind: 'subagent',
        createdAt: 2,
        turnId,
        toolUseId: `task-${taskId}`,
        description: taskId,
        subagentType: null,
        prompt: null,
        background: true,
        status: 'running',
        startedAt: 2,
        finishedAt: null,
        summary: null,
        result: null,
        usage: null,
        lastTool: null,
        itemsTruncated: false,
        origin: HOST_TASK_ORIGIN
    });
    const call = (id: string, name: string, output: string, over: Partial<ChatToolItem> = {}): ChatToolItem => ({ ...tool(id, name, {}), output, ...over });

    /* An invented server whose `crew_` tools answer `task` lines, and a `warning` line a person has to see. */
    const openedTasks = ({ tool: name, output }: ToolLookCall): string[] | null => {
        const lines = (output ?? '').split('\n').map((line) => line.split('\t'));

        return !name.startsWith('crew_') || lines.some(([word]) => word === 'warning')
            ? null
            : lines.flatMap(([word, id]) => (word === 'task' && id !== undefined ? [id] : []));
    };
    const CREW: ToolLook = { server: 'orbit', Mark: () => null, describe: (name) => ({ label: name }), openedTasks };
    const LOOKS = [CREW];

    const rowsOf = (items: ChatThreadItem[], toolLooks: readonly ToolLook[] = LOOKS) =>
        deriveTimelineRows(items, { ...options, activeTurnId: 't1', expandedGroups: new Set(['group-list', 'group-start', 'group-refused']), toolLooks });
    const idsOf = (items: ChatThreadItem[], toolLooks?: readonly ToolLook[]): string[] => rowsOf(items, toolLooks).map(({ id }) => id);

    const start = call('start', 'mcp__orbit__crew_start', 'task\ttask-1\nnext\tEnd your turn');
    const team = call('team', 'orbit/crew_team', 'task\ttask-2\ntask\ttask-3');

    test('gives way to their rows, in the thread and in the count of steps', () => {
        const items = [start, row('task-1'), team, row('task-2'), row('task-3')];

        expect(idsOf(items)).toEqual(['working-t1', 'task-task-1', 'task-task-2', 'task-task-3']);
        expect(rowsOf(items)[0]).toMatchObject({ counts: { steps: 0, tasks: 3 } });
    });

    test('is one the host says opened them, so a call that only names a task keeps its line', () => {
        const list = call('list', 'mcp__orbit__task_list', 'task\ttask-1\topen');
        const refused = call('refused', 'mcp__orbit__crew_start', 'refused\tagent-busy\ttask-1 is still open');

        expect(rowsOf([list, start, row('task-1')])[0]).toMatchObject({ counts: { steps: 1, tasks: 1 } });
        expect(taskCallsOf([list, refused, start, row('task-1')], LOOKS)).toEqual(new Map([['start', 'task-task-1']]));
        // A host that names no such tools sees every call.
        expect(idsOf([start, row('task-1')], [{ ...CREW, openedTasks: undefined }])).toEqual(['working-t1', 'start', 'task-task-1']);
    });

    test('keeps its line until every task it opened has a row below it', () => {
        expect(idsOf([team, row('task-2')])).toContain('team');
        expect(idsOf([start])).toContain('start');
        expect(idsOf([row('task-1'), start])).toContain('start');
        expect(idsOf([start, row('task-12')])).toContain('start');
    });

    test('keeps its line while it runs, when it failed, and when its answer is cut off or says more than the rows', () => {
        const kept: Array<Partial<ChatToolItem>> = [
            { state: 'running', output: null },
            { state: 'running' },
            { state: 'error' },
            { outcomeUnknown: true },
            { outputRef: { id: 'whole', bytes: 90_000 } },
            { output: `${start.output}\nwarning\t.env was not copied` }
        ];

        for (const over of kept) {
            expect(idsOf([{ ...start, ...over }, row('task-1')])).toContain('start');
        }
    });

    test('keeps its line when the envelope of its answer does not say it went well, whatever the host reads in the text', () => {
        const failed = [
            { content: [{ type: 'text', text: start.output }], isError: true },
            { type: 'MCP', output: { ErrorOutput: start.output } },
            { type: 'MCP', output: { PartialOutput: start.output } }
        ];

        for (const envelope of failed) {
            expect(idsOf([{ ...start, output: JSON.stringify(envelope) }, row('task-1')])).toContain('start');
        }

        const fine = [
            { content: [{ type: 'text', text: start.output }], isError: false },
            { type: 'MCP', output: { OkayOutput: start.output } }
        ];

        for (const envelope of fine) {
            expect(idsOf([{ ...start, output: JSON.stringify(envelope) }, row('task-1')])).not.toContain('start');
        }
    });

    test('is named with the row that stands for it, per turn as the thread draws them', () => {
        const later = { ...start, id: 'later', output: 'task\ttask-9' };

        expect(taskCallsOf([start, row('task-1'), team, row('task-2'), row('task-3'), later, row('task-9', 't2')], LOOKS)).toEqual(
            new Map([
                ['start', 'task-task-1'],
                ['team', 'task-task-2']
            ])
        );
        expect(taskCallsOf([start, row('task-1')], undefined).size).toBe(0);
    });

    test('of a subagent stays among the work of that subagent', () => {
        // The thread draws no row for a parent id that is empty either, so it stands for no call.
        expect(idsOf([start, { ...row('task-1'), parentToolUseId: '' }])).toEqual(['working-t1', 'start']);
        expect(taskCallsOf([{ ...start, parentToolUseId: 'toolu_1' }, row('task-1')], LOOKS).size).toBe(0);
    });

    test('has its answer read once, however often the thread changes', () => {
        const read = mock(openedTasks);
        const looks = [{ ...CREW, openedTasks: read }];
        const derive = createTimelineDeriver();
        const items: ChatThreadItem[] = [start, row('task-1')];

        for (let i = 0; i < 3; i++) {
            items.push(row(`task-more-${i}`));
            derive([...items], { ...options, activeTurnId: 't1', toolLooks: looks });
        }

        expect(read).toHaveBeenCalledTimes(1);
    });
});

describe('a run of calls the host draws as a card', () => {
    const card = { takes: (name: string) => name !== 'apps', Card: () => null };
    const looks = [{ server: 'orbit', Mark: () => null, describe: (name: string) => ({ label: name }), runCard: card }];
    const carded = { ...options, toolLooks: looks };

    const thought = (id: string): ChatThreadItem => ({
        id,
        kind: 'thinking',
        createdAt: 2000,
        turnId: null,
        text: 'Now the subject',
        streaming: false,
        endedAt: 2500
    });
    const reply: ChatThreadItem = { id: 'a1', kind: 'assistant', createdAt: 5000, turnId: null, text: 'Halfway.', streaming: false };
    const at = (id: string, name: string): ChatThreadItem => ({ ...tool(id, name, {}), turnId: null });

    test('goes on over a thought, which moves in once a call follows it', () => {
        const rows = deriveTimelineRows([at('1', 'mcp__orbit__state'), thought('h1'), at('2', 'mcp__orbit__act'), thought('h2')], carded);

        expect(rows.map((row) => row.kind)).toEqual(['work-card', 'thinking']);
        expect(rows[0]).toMatchObject({ id: 'card-1', items: [{ id: '1' }, { id: 'h1' }, { id: '2' }] });
        expect(rows[1]).toMatchObject({ id: 'h2' });
    });

    test('ends at a reply and at a call the card does not take', () => {
        const items = [
            at('1', 'mcp__orbit__state'),
            reply,
            at('2', 'mcp__orbit__act'),
            at('3', 'Bash'),
            at('4', 'mcp__orbit__act'),
            at('5', 'mcp__orbit__apps')
        ];
        const rows = deriveTimelineRows(items, carded);

        expect(rows.map((row) => row.kind)).toEqual(['work-card', 'assistant', 'work-card', 'work', 'work-card', 'work']);
        expect(latestCardOf(rows)).toBe('card-4');
    });

    test('leaves the calls as lines when the card fails to say whether it takes them', () => {
        const logged = spyOn(console, 'error').mockImplementation(() => undefined);

        const takes = (): boolean => {
            throw new Error('broken');
        };

        try {
            const broken = { ...options, toolLooks: [{ ...looks[0]!, runCard: { ...card, takes } }] };
            const rows = deriveTimelineRows([at('1', 'mcp__orbit__state'), reply, at('2', 'mcp__orbit__act')], broken);

            expect(rows.map((row) => row.kind)).toEqual(['work', 'assistant', 'work']);
            expect(logged).toHaveBeenCalledTimes(1);
        } finally {
            logged.mockRestore();
        }
    });

    test('leaves out the answered requests to run its calls', () => {
        const approval: ChatThreadItem = {
            id: 'p1',
            kind: 'approval',
            createdAt: 3000,
            turnId: null,
            requestId: 'r1',
            toolName: 'mcp__orbit__act',
            toolUseId: tool('2', 'mcp__orbit__act', {}).toolUseId,
            input: {},
            decision: 'allow'
        } as ChatThreadItem;
        const rows = deriveTimelineRows([at('1', 'mcp__orbit__state'), approval, at('2', 'mcp__orbit__act')], carded);

        expect(rows.map((row) => row.kind)).toEqual(['work-card']);
        expect(deriveTimelineRows([approval, at('2', 'mcp__orbit__act')], carded).map((row) => row.kind)).toEqual(['work-card']);

        // The call of a subagent has no card here, so its answer would be nowhere.
        const inner = { ...at('2', 'mcp__orbit__act'), parentToolUseId: 'toolu_agent' } as ChatThreadItem;
        expect(deriveTimelineRows([{ ...approval, decision: 'deny' } as ChatThreadItem, inner], carded).map((row) => row.kind)).toEqual(['approval']);
    });

    test('is the same run for a host that asks for the steps of every card, folded or not', () => {
        const inner = { ...reply, id: 'inner', parentToolUseId: 'toolu_agent' } as ChatThreadItem;
        const list = { ...tool('list', 'TodoWrite', { todos: [{ content: 'Mail', status: 'pending' }] }), turnId: null };
        const items = [
            at('1', 'mcp__orbit__state'),
            inner,
            thought('h1'),
            at('2', 'mcp__orbit__act'),
            list,
            at('3', 'mcp__orbit__act'),
            { ...list, id: 'update' },
            at('4', 'mcp__orbit__act')
        ];
        const runs = [
            ['1', 'h1', '2'],
            ['3', '4']
        ];

        expect(cardRunsOf(items, looks).map((run) => run.map((step) => step.id))).toEqual(runs);
        expect(cardRunsOf([...items.map((item) => ({ ...item, turnId: 't1' })), reply], looks).map((run) => run.map((step) => step.id))).toEqual(runs);
    });

    test('keeps the thoughts between its calls when tool lines are left out', () => {
        const items = [at('1', 'mcp__orbit__state'), thought('h1'), at('2', 'mcp__orbit__act')];
        expect(deriveTimelineRows(items, { ...carded, hideTools: true }).map((row) => row.id)).toEqual(['h1']);
    });

    test('folds away with its turn, which counts its calls', () => {
        const turn: ChatThreadItem[] = [
            { id: 't1', kind: 'turn', createdAt: 1000, turnId: 't1', state: 'done', endedAt: 13_000, costUsd: 0 },
            tool('0', 'Bash', { command: 'ls' }),
            tool('1', 'mcp__orbit__act', {}),
            { id: 'a1', kind: 'assistant', createdAt: 5000, turnId: 't1', text: 'Done.', streaming: false }
        ];

        const rows = deriveTimelineRows(turn, carded);

        expect(rows.map((row) => row.kind)).toEqual(['turn-fold', 'assistant']);
        expect(rows[0]).toMatchObject({ counts: { steps: 2 }, expandable: true });
        expect(deriveTimelineRows(turn, { ...carded, expandedTurns: new Set(['t1']) }).map((row) => row.kind)).toEqual([
            'turn-fold',
            'work',
            'work-card',
            'assistant'
        ]);
    });
});

describe('a card that gathers', () => {
    const card = { takes: (name: string) => name !== 'apps', gathers: true, Card: () => null };
    const looks = [{ server: 'orbit', Mark: () => null, describe: (name: string) => ({ label: name }), runCard: card }];
    const open = { ...options, toolLooks: looks, expandedTurns: new Set(['t1']) };
    const running = { ...open, activeTurnId: 't1' };

    const turn = (state: string): ChatThreadItem =>
        ({ id: 't1', kind: 'turn', createdAt: 1000, turnId: 't1', state, endedAt: state === 'running' ? null : 13_000, costUsd: 0 }) as ChatThreadItem;
    const act = (id: string): ChatThreadItem => tool(id, 'mcp__orbit__act', {});
    const says = (id: string, text = 'Now the next window.'): ChatThreadItem => ({
        id,
        kind: 'assistant',
        createdAt: 5000,
        turnId: 't1',
        text,
        streaming: false
    });
    const thinks = (id: string, text: string): ChatThreadItem => ({
        id,
        kind: 'thinking',
        createdAt: 2000,
        turnId: 't1',
        text,
        streaming: false,
        endedAt: 2500
    });

    /* The rows as their ids, a card with what is in it in order. */
    const shape = (items: ChatThreadItem[], how: Parameters<typeof deriveTimelineRows>[1] = open): string[] =>
        deriveTimelineRows(items, how).flatMap((row) =>
            row.kind !== 'work-card'
                ? row.kind === 'turn-fold' || row.kind === 'working'
                    ? []
                    : [row.id]
                : [
                      `card(${row.items
                          .flatMap((item) => [
                              item.id,
                              ...(row.between ?? []).flatMap(({ after, rows }) => (after === item.id ? rows.map(({ id }) => id) : []))
                          ])
                          .join(' ')})`
                  ]
        );

    test('goes on over commands and short replies, and keeps what happened in order', () => {
        const items = [turn('done'), act('1'), tool('2', 'Bash', { command: 'ls' }), act('3'), says('a1'), act('4'), says('a2', 'Done.')];

        expect(shape(items)).toEqual(['card(1 2 3 a1 4)', 'a2']);
        expect(shape(items, { ...open, expandedTurns: new Set() })).toEqual(['a2']);
    });

    test('leaves what follows its last call below it until another call comes', () => {
        const items = [turn('running'), act('1'), says('a1'), tool('2', 'Bash', { command: 'ls' })];

        expect(shape(items, running)).toEqual(['card(1)', 'a1', '2']);
        expect(shape([...items, act('3')], running)).toEqual(['card(1 a1 2 3)']);
    });

    test('keeps a command a person opened in sight when it goes on over it, until they close the card', () => {
        const items = [turn('running'), act('1'), tool('2', 'Bash', { command: 'ls' }), act('3')];
        const opened = { ...running, openCalls: new Set(['2']) };
        const cardIn = (how: typeof opened) => deriveTimelineRows(items, how).find((row) => row.kind === 'work-card')!;

        expect(cardIn(opened)).toMatchObject({ expanded: true, toggleId: 'card-1:2:open', between: [{ rows: [{ id: '2', open: true }] }] });
        const closed = { ...opened, expandedGroups: new Set(['card-1:2:open']) };
        expect(cardIn(closed).expanded).toBe(false);

        items.push(tool('4', 'Bash', { command: 'pwd' }), act('5'));
        expect(cardIn(closed).expanded).toBe(false);
        expect(cardIn({ ...closed, openCalls: new Set(['2', '4']) }).expanded).toBe(true);
    });

    test('keeps the reply a turn ended on in sight, also when a call came after it', () => {
        const items = [act('1'), says('a1', 'All set.'), act('2')];

        expect(shape([turn('running'), ...items], running)).toEqual(['card(1 a1 2)']);
        expect(shape([turn('done'), ...items])).toEqual(['card(1)', 'a1', 'card(2)']);
    });

    test('ends at what a person has to see', () => {
        const breaks = [
            says('x', 'A longer finding. '.repeat(20)),
            says('x', 'See ```ui\n{}\n```'),
            { id: 'x', kind: 'note', createdAt: 3000, turnId: 't1', level: 'error', text: 'The request failed' },
            { id: 'x', kind: 'compaction', createdAt: 3000, turnId: 't1', preTokens: 100 },
            { id: 'x', kind: 'user', createdAt: 3000, turnId: 't1', text: 'Stop there' }
        ] as ChatThreadItem[];

        for (const item of breaks) {
            expect(shape([turn('running'), act('1'), item, act('2')], { ...running, expandedTurns: new Set() })).toEqual(['card(1)', 'x', 'card(2)']);
        }
    });

    test('goes on over a request a person allowed, and ends at one they turned down', () => {
        const asked = (decision: string): ChatThreadItem =>
            ({
                id: 'p1',
                kind: 'approval',
                createdAt: 3000,
                turnId: 't1',
                requestId: 'r1',
                toolName: 'Bash',
                toolUseId: 'other',
                input: {},
                decision
            }) as ChatThreadItem;

        expect(shape([turn('running'), act('1'), asked('allow'), act('2')], running)).toEqual(['card(1 p1 2)']);
        expect(shape([turn('running'), act('1'), asked('pending'), act('2')], running)).toEqual(['card(1 2)']);
        expect(shape([turn('running'), act('1'), asked('deny'), act('2')], running)).toEqual(['card(1)', 'p1', 'card(2)']);
    });

    test('never goes on into another turn', () => {
        const next = [{ ...turn('done'), id: 't2' }, act('2'), says('a2', 'Done.')].map((item) => ({ ...item, turnId: 't2' }) as ChatThreadItem);
        const items = [turn('done'), act('1'), says('a1', 'Done.'), ...next];

        expect(shape(items, { ...open, expandedTurns: new Set(['t1', 't2']) })).toEqual(['card(1)', 'a1', 'card(2)', 'a2']);
    });

    test('leaves out a thought without words beside a command, and titles the command with one that has them', () => {
        expect(shape([turn('running'), act('1'), thinks('h1', ''), tool('2', 'Bash', { command: 'ls' }), act('3')], running)).toEqual(['card(1 2 3)']);
        expect(shape([turn('running'), act('1'), thinks('h1', 'Look first'), tool('2', 'Bash', { command: 'ls' }), act('3')], running)).toEqual([
            'card(1 group-2 3)'
        ]);
    });

    test('gives a find the same runs', () => {
        const items = [act('1'), says('a1', 'All set.'), act('2')];
        const runs = (state: string): string[][] => cardRunsOf([turn(state), ...items], looks).map((run) => run.map((step) => step.id));

        expect(runs('running')).toEqual([['1', '2']]);
        expect(runs('done')).toEqual([['1'], ['2']]);
    });

    test('counts the calls it went on over and keeps the last words between them', () => {
        const failed = { ...tool('3', 'Bash', { command: 'false' }), state: 'error' } as ChatThreadItem;
        const items = [turn('running'), act('1'), says('a1', 'Now the **next** window.'), tool('2', 'Bash', { command: 'ls' }), failed, act('4')];
        const row = deriveTimelineRows(items, { ...running, expandedGroups: new Set(['group-2']) }).find((candidate) => candidate.kind === 'work-card');

        expect(row?.kind === 'work-card' && summarizeAside(row.between![0]!.rows)).toEqual({ calls: 2, failed: 1, said: 'Now the next window.' });
    });
});

describe('the record of a request for a secret', () => {
    test('is a row of its own with the item, in its place among the turn', () => {
        const secret: ChatThreadItem = { id: 's1', kind: 'secret', createdAt: 4000, turnId: 't1', label: 'GitHub token', outcome: 'timed-out' };
        const rows = deriveTimelineRows([thread[0]!, thread[1]!, secret, thread[5]!], { ...options, expandedTurns: new Set(['t1']) });

        expect(rows.map((row) => row.kind)).toEqual(['user', 'turn-fold', 'secret', 'assistant']);
        expect(rows[2]).toEqual({ kind: 'secret', id: 's1', item: secret });
        expect(isBlock(rows[2]!)).toBe(false);
    });
});

describe('the closing answer of a settled turn', () => {
    const LONG_ANSWER = `The review found three problems. ${'The parser drops a trailing comment and the lexer reads a stray brace. '.repeat(4)}`;
    const settled: ChatThreadItem = { id: 't1', kind: 'turn', createdAt: 1000, turnId: 't1', state: 'done', endedAt: 13_000, costUsd: 0 };
    const asked: ChatThreadItem = { id: 'u1', kind: 'user', createdAt: 1000, turnId: 't1', text: 'review it' };

    const reply = (id: string, text: string, phase?: string): ChatThreadItem => ({
        id,
        kind: 'assistant',
        createdAt: 2000,
        turnId: 't1',
        text,
        streaming: false,
        ...(phase === undefined ? {} : { phase })
    });

    const visible = (items: ChatThreadItem[]): string[] => deriveTimelineRows([settled, asked, ...items], options).map((row) => row.id);

    test('stays in sight when a housekeeping call follows it', () => {
        expect(visible([tool('r1', 'Read', {}), reply('a1', 'All three tests pass.'), tool('w1', 'Bash', { command: 'gh run watch' })])).toEqual([
            'u1',
            'fold-t1',
            'a1'
        ]);
    });

    test('stays in sight beside a short follow-up a wake added to the same turn', () => {
        const items = [tool('r1', 'Read', {}), reply('a1', LONG_ANSWER), tool('l1', 'Bash', { command: 'link' }), reply('a2', 'Watching #12.')];
        expect(visible(items)).toEqual(['u1', 'fold-t1', 'a1', 'a2']);
        expect(visible([tool('r1', 'Read', {}), reply('a1', 'Short note.'), tool('l1', 'Bash', {}), reply('a2', 'Watching #12.')])).toEqual([
            'u1',
            'fold-t1',
            'a2'
        ]);
    });

    test('stays in sight before a question the person answered', () => {
        const question: ChatThreadItem = {
            id: 'q1',
            kind: 'question',
            createdAt: 3000,
            turnId: 't1',
            requestId: 'r',
            questions: [{ id: '0', header: 'Next', question: 'Ship it?', choices: [], multiSelect: false }],
            answers: { '0': 'Yes' },
            state: 'answered'
        };

        expect(visible([tool('r1', 'Read', {}), reply('a1', 'The fix is ready.'), question])).toEqual(['u1', 'fold-t1', 'a1']);
    });

    test('a question draws no line and counts no step for the call that put it, and that call alone', () => {
        const question: ChatThreadItem = {
            id: 'q1',
            kind: 'question',
            createdAt: 3000,
            turnId: 't1',
            requestId: 'r',
            questions: [{ id: '0', header: 'Next', question: 'Ship it?', choices: [], multiSelect: false }],
            answers: { '0': 'Yes' },
            state: 'answered'
        };
        const ask = tool('ask', 'AskUserQuestion', { questions: [{ question: 'Ship it?' }] });
        const malformed = tool('malformed', 'AskUserQuestion', {});
        const loose = [malformed, ask, question].map((item) => ({ ...item, turnId: null }));

        expect(visible([ask, question])).toEqual(visible([question]));
        expect(questionCallsOf([malformed, ask, question])).toEqual(new Set(['ask']));
        expect(questionCallsOf([tool('single', 'AskUserQuestion', { question: 'Ship it?', options: ['Yes'] }), question])).toEqual(new Set(['single']));
        expect(deriveTimelineRows(loose, options).map((row) => row.id)).toEqual(['malformed', 'q1']);
        // A question that never reached the person leaves its call as the only trace.
        expect(visible([ask, reply('a1', 'No answer.')])).toContain('fold-t1');
    });

    test('stays in sight above a steer that came after it', () => {
        const steer: ChatThreadItem = { id: 'u2', kind: 'user', createdAt: 3000, turnId: 't1', text: 'also check the docs' };
        expect(visible([tool('r1', 'Read', {}), reply('a1', 'The fix is ready.'), steer, tool('r2', 'Read', {}), reply('a2', 'The docs are fine.')])).toEqual([
            'u1',
            'r1',
            'a1',
            'u2',
            'fold-t1',
            'a2'
        ]);
    });

    test('is never a trailing empty reply, which shows nowhere', () => {
        expect(visible([tool('r1', 'Read', {}), reply('a1', 'The fix is ready.'), tool('r2', 'Read', {}), reply('a2', '  \n')])).toEqual([
            'u1',
            'fold-t1',
            'a1'
        ]);
    });

    test('is the reply marked as the final answer, and commentary stays folded', () => {
        const items = [reply('c1', 'Reading the parser first.', 'commentary'), tool('r1', 'Read', {}), reply('a1', 'The parser is fixed.', 'final_answer')];
        expect(visible([...items, reply('c2', 'Cleaning up.', 'commentary'), tool('r2', 'Bash', {})])).toEqual(['u1', 'fold-t1', 'a1']);
        expect(visible([reply('c1', LONG_ANSWER, 'commentary'), tool('r1', 'Read', {})])).toEqual(['u1', 'fold-t1']);
        expect(visible([reply('n1', 'I will read it.'), tool('r1', 'Read', {}), reply('a1', 'Done.', 'final_answer'), reply('n2', 'One more thing.')])).toEqual(
            ['u1', 'fold-t1', 'a1']
        );
    });
});

describe('createTimelineDeriver', () => {
    const subagent: ChatSubagentItem = {
        id: 'sa1',
        kind: 'subagent',
        createdAt: 2000,
        turnId: 't1',
        toolUseId: 'tu-sa1',
        description: 'worker',
        subagentType: null,
        prompt: null,
        background: false,
        status: 'done',
        startedAt: 2000,
        finishedAt: 3000,
        summary: null,
        result: null,
        usage: null,
        lastTool: null,
        itemsTruncated: false
    };

    const first: ChatThreadItem[] = [
        { id: 't1', kind: 'turn', createdAt: 1000, turnId: 't1', state: 'done', endedAt: 4000, costUsd: 0, selection: { model: 'm1', options: {} } },
        { id: 'u1', kind: 'user', createdAt: 1000, turnId: 't1', text: 'first' },
        tool('b1', 'Bash', { command: 'ls' }, 'done', 't1'),
        subagent,
        { id: 'a1', kind: 'assistant', createdAt: 4000, turnId: 't1', text: 'Done 1.', streaming: false }
    ];

    const second: ChatThreadItem[] = [
        { id: 't2', kind: 'turn', createdAt: 5000, turnId: 't2', state: 'done', endedAt: 8000, costUsd: 0, selection: { model: 'm2', options: {} } },
        { id: 'u2', kind: 'user', createdAt: 5000, turnId: 't2', text: 'second' },
        tool('b2', 'Bash', { command: 'pwd' }, 'done', 't2'),
        { id: 'a2', kind: 'assistant', createdAt: 8000, turnId: 't2', text: 'Done 2.', streaming: false }
    ];

    test('a settled turn keeps its rows while the turn after it grows', () => {
        const live: ChatThreadItem[] = [
            { id: 't3', kind: 'turn', createdAt: 9000, turnId: 't3', state: 'running', endedAt: null, costUsd: 0 },
            { id: 'u3', kind: 'user', createdAt: 9000, turnId: 't3', text: 'next' },
            tool('b3', 'Bash', { command: 'ls' }, 'running', 't3')
        ];

        const derive = createTimelineDeriver();
        const active = { ...options, activeTurnId: 't3' };
        const before = derive([...first, ...live], active);
        const grown = [...first, ...live, tool('b4', 'Bash', { command: 'ls' }, 'running', 't3')];
        const after = derive(grown, active);
        const settledRows = before.filter((row) => !row.id.endsWith('3'));
        expect(settledRows.length).toBeGreaterThan(0);
        expect(after.slice(0, settledRows.length)).toEqual(settledRows);
        expect(after.slice(0, settledRows.length).every((row, index) => row === settledRows[index])).toBe(true);
        expect(after).toEqual(deriveTimelineRows(grown, active));
    });

    test('a settled turn is derived again when what it shows changes, and the other keeps its rows', () => {
        const derive = createTimelineDeriver();
        const thread = [...first, ...second];
        const initial = derive(thread, options);
        const firstRows = initial.filter((row) => !row.id.endsWith('2'));

        const opened = { ...options, expandedTurns: new Set(['t2']), forkedTurns: new Set(['t2']) };
        const withSecondOpen = derive(thread, opened);
        expect(withSecondOpen).toEqual(deriveTimelineRows(thread, opened));
        expect(withSecondOpen.slice(0, firstRows.length).every((row, index) => row === firstRows[index])).toBe(true);

        const expandedSubagent = { ...options, expandedSubagents: new Set(['sa1']) };
        expect(derive(thread, expandedSubagent)).toEqual(deriveTimelineRows(thread, expandedSubagent));

        // A call of the sub-agent that arrives in a later turn still belongs to the row of the settled one.
        const lateChild: ChatToolItem = { ...tool('late', 'Read', { file_path: 'z.ts' }, 'done', 't2'), parentToolUseId: 'tu-sa1' };
        expect(derive([...thread, lateChild], options)).toEqual(deriveTimelineRows([...thread, lateChild], options));

        const remodeled = [{ ...first[0]!, selection: { model: 'm2', options: {} } } as ChatThreadItem, ...first.slice(1), ...second];
        expect(derive(remodeled, options)).toEqual(deriveTimelineRows(remodeled, options));
    });

    test('preserves unchanged row references when an active turn settles', () => {
        const running: ChatTurnItem = { id: 't1', kind: 'turn', createdAt: 1000, turnId: 't1', state: 'running', endedAt: null, costUsd: 0 };
        const user: ChatThreadItem = { id: 'u1', kind: 'user', createdAt: 1000, turnId: 't1', text: 'do it' };
        const call = tool('r1', 'Read', { file_path: 'a.ts' }, 'done', 't1');
        const reply: ChatThreadItem = { id: 'a1', kind: 'assistant', createdAt: 4000, turnId: 't1', text: 'Finished.', streaming: false };
        const settled: ChatTurnItem = { ...running, state: 'done', endedAt: 5000 };

        const derive = createTimelineDeriver();
        const activeRows = derive([running, user, call, reply], { ...options, activeTurnId: 't1' });
        const settledRows = derive([settled, user, call, reply], { ...options, activeTurnId: null });

        expect(settledRows.find((row) => row.id === 'u1')).toBe(activeRows.find((row) => row.id === 'u1'));
        expect(settledRows.find((row) => row.id === 'a1')).toBe(activeRows.find((row) => row.id === 'a1'));
    });
});

/* A generator that gives the same numbers for the same seed, so a thread that fails can be derived again. */
function seeded(seed: number): () => number {
    let state = seed;

    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;

        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
}

type Loose = ChatThreadItem & Record<string, unknown>;

interface DeriverOptions {
    expandedGroups: Set<string>;
    openCalls: Set<string>;
    expandedTurns: Set<string>;
    expandedSubagents: Set<string>;
    forkedTurns: Set<string>;
    activeTurnId: string | null;
    hideTools: boolean;
    language: string;
}

/*
 * A thread that changes one step at a time the way a chat does (a turn starts, settles or is taken up again, an
 * item arrives late, changes or goes, a person opens a fold, the language switches), derived after every step by
 * one deriver that saw every step before. The first step where it differs from deriving the thread from nothing
 * is returned as a sentence, or null when none does.
 */
async function firstDifference(seed: number, steps: number): Promise<string | null> {
    const random = seeded(seed);
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
    const chance = (odds: number): boolean => random() < odds;
    const turnIds: string[] = [];
    let items: Loose[] = [];
    let serial = 0;
    let clock = 1000;

    let deriverOptions: DeriverOptions = {
        expandedGroups: new Set(),
        openCalls: new Set(),
        expandedTurns: new Set(),
        expandedSubagents: new Set(),
        forkedTurns: new Set(),
        activeTurnId: null,
        hideTools: false,
        language: 'en'
    };

    const id = (prefix: string): string => `${prefix}${serial++}`;

    const tick = (): number => {
        clock += 1 + Math.floor(random() * 5000);

        return clock;
    };

    const call = (turnId: string | null, parent: string | null = null): Loose => {
        const name = pick(['Read', 'Read', 'Edit', 'Bash', 'Grep', 'Write']);
        const input =
            name === 'Bash' ? { command: pick(['ls', 'git status', 'bun test']) } : { file_path: pick(['a.ts', 'b.ts']), old_string: 'x', new_string: 'y' };

        return {
            ...tool(id('tool'), name, input, pick(['done', 'done', 'error', 'running']), turnId ?? undefined),
            createdAt: tick(),
            turnId,
            parentToolUseId: parent
        } as Loose;
    };

    const worker = (turnId: string, parent: string | null = null): Loose => {
        const workerId = id('sub');

        return {
            id: workerId,
            kind: 'subagent',
            createdAt: tick(),
            turnId,
            toolUseId: `tu-${workerId}`,
            description: 'worker',
            subagentType: null,
            prompt: null,
            background: chance(0.3),
            status: pick(['done', 'running', 'error']),
            startedAt: clock,
            finishedAt: null,
            summary: null,
            result: null,
            usage: null,
            lastTool: null,
            itemsTruncated: false,
            parentToolUseId: parent
        } as Loose;
    };

    const body = (turnId: string | null): Loose[] => {
        const roll = random();

        if (roll < 0.35) {
            return [call(turnId)];
        }

        if (roll < 0.55) {
            return [{ id: id('reply'), kind: 'assistant', createdAt: tick(), turnId, text: pick(['Done.', 'Looking.', '', ' ']), streaming: false } as Loose];
        }

        if (roll < 0.62) {
            return [{ id: id('thought'), kind: 'thinking', createdAt: tick(), turnId, text: 'hm' } as Loose];
        }

        if (roll < 0.72 && turnId !== null) {
            const parent = worker(turnId);
            const children = Array.from({ length: Math.floor(random() * 3) }, () =>
                chance(0.25) ? worker(turnId, parent.toolUseId as string) : call(turnId, parent.toolUseId as string)
            );

            return [parent, ...children];
        }

        if (roll < 0.78) {
            return [{ id: id('user'), kind: 'user', createdAt: tick(), turnId, text: 'steer' } as Loose];
        }

        if (roll < 0.84) {
            const message = { from: pick(['n1', 'n2']), title: 'Node', text: 'hello' };

            return [{ id: id('note'), kind: 'note', createdAt: tick(), turnId, level: 'info', text: 'said', message } as Loose];
        }

        if (roll < 0.92) {
            const text = pick(['plain', notResumedNote('gone')]);

            return [{ id: id('note'), kind: 'note', createdAt: tick(), turnId, level: pick(['info', 'warning', 'error']), text } as Loose];
        }

        return [{ id: id('fold'), kind: 'compaction', createdAt: tick(), turnId, preTokens: 1000 } as Loose];
    };

    const startTurn = (): void => {
        const turnId = id('turn');
        const state = pick(['running', 'done', 'done', 'aborted', 'error']);
        const byAgent = chance(0.3);
        turnIds.push(turnId);

        const turn = {
            id: turnId,
            kind: 'turn',
            createdAt: tick(),
            turnId,
            state,
            endedAt: state === 'running' ? null : clock + 3000,
            costUsd: 0,
            ...(byAgent ? { origin: 'agent' } : {}),
            ...(byAgent && chance(0.6) ? { messageFrom: chance(0.5) ? ['n1'] : ['n1', 'n2'] } : {}),
            ...(byAgent && chance(0.3) ? { taskIds: ['task1'], label: 'a task' } : {}),
            ...(chance(0.6) ? { selection: { model: pick(['m1', 'm2']), options: {} } } : {})
        } as Loose;

        const opening = byAgent ? [] : [{ id: id('user'), kind: 'user', createdAt: clock, turnId, text: 'go' } as Loose];
        items = [...items, turn, ...opening, ...Array.from({ length: Math.floor(random() * 6) }, () => body(turnId)).flat()];

        if (state === 'running' && chance(0.8)) {
            deriverOptions = { ...deriverOptions, activeTurnId: turnId };
        }
    };

    const change = (item: Loose, step: number): Loose => {
        switch (item.kind) {
            case 'tool':
                return { ...item, state: pick(['done', 'error', 'running']), output: `out ${step}` } as Loose;
            case 'assistant':
            case 'user':
            case 'thinking':
                return { ...item, text: pick(['', 'changed', `edit ${step}`]) } as Loose;
            case 'subagent':
                return { ...item, status: pick(['done', 'running', 'error']) } as Loose;
            case 'turn':
                return (
                    chance(0.5)
                        ? { ...item, selection: { model: pick(['m1', 'm2']), options: {} } }
                        : { ...item, state: pick(['running', 'done', 'aborted', 'error']), label: `label ${step}` }
                ) as Loose;
            default:
                return { ...item };
        }
    };

    const toggle = (key: 'expandedGroups' | 'openCalls' | 'expandedTurns' | 'expandedSubagents' | 'forkedTurns', value: string | undefined): void => {
        if (value === undefined) {
            return;
        }

        const next = new Set(deriverOptions[key]);

        if (!next.delete(value)) {
            next.add(value);
        }

        deriverOptions = { ...deriverOptions, [key]: next };
    };

    const derive = createTimelineDeriver();

    for (let step = 0; step < steps; step++) {
        const roll = random();
        const lastTurn = turnIds.at(-1) ?? null;

        if (items.length === 0 || roll < 0.1) {
            startTurn();
        } else if (roll < 0.25) {
            items = [...items, ...body(lastTurn)];
        } else if (roll < 0.45) {
            const at = Math.floor(random() * items.length);
            items = items.map((item, index) => (index === at ? change(item, step) : item));
        } else if (roll < 0.55) {
            const turnId = pick(turnIds);
            const at = chance(0.5) ? items.findLastIndex((item) => item.turnId === turnId) + 1 : items.findIndex((item) => item.turnId === turnId) + 1;
            items = [...items.slice(0, at), ...body(turnId ?? null), ...items.slice(at)];
        } else if (roll < 0.62) {
            const at = Math.floor(random() * items.length);
            items = items.filter((_, index) => index !== at);
        } else if (roll < 0.66) {
            items = items.filter((item) => item.turnId !== lastTurn);
            turnIds.pop();
        } else if (roll < 0.7) {
            const parents = items.filter((item) => item.kind === 'subagent');

            if (parents.length > 0 && lastTurn !== null) {
                items = [...items, call(lastTurn, pick(parents).toolUseId as string)];
            }
        } else if (roll < 0.74) {
            const at = Math.floor(random() * (items.length + 1));
            items = [...items.slice(0, at), ...body(null), ...items.slice(at)];
        } else if (roll < 0.8) {
            toggle('expandedTurns', pick(turnIds));
        } else if (roll < 0.86) {
            const calls = items.filter((item) => item.kind === 'tool');
            const id = calls.length === 0 ? undefined : pick(calls).id;
            const opens = chance(0.4);
            toggle(opens ? 'openCalls' : 'expandedGroups', opens || id === undefined ? id : `group-${id}${chance(0.3) ? ':open' : ''}`);
        } else if (roll < 0.9) {
            toggle('expandedSubagents', pick(items.filter((item) => item.kind === 'subagent'))?.id);
        } else if (roll < 0.93) {
            toggle('forkedTurns', pick(turnIds));
        } else if (roll < 0.95) {
            deriverOptions = { ...deriverOptions, hideTools: !deriverOptions.hideTools };
        } else if (roll < 0.975) {
            deriverOptions = { ...deriverOptions, language: deriverOptions.language === 'en' ? 'nl' : 'en' };
            await i18next.changeLanguage(deriverOptions.language);
        } else {
            deriverOptions = { ...deriverOptions, activeTurnId: chance(0.5) ? null : (pick(turnIds) ?? null) };
        }

        const stepped = derive(items, deriverOptions);
        const fresh = deriveTimelineRows(items, deriverOptions);
        const at =
            stepped.length === fresh.length
                ? stepped.findIndex((row, index) => !Bun.deepEquals(row, fresh[index], true))
                : Math.min(stepped.length, fresh.length);

        if (at !== -1) {
            return `seed ${seed}, step ${step}, row ${at}: ${JSON.stringify(stepped[at])} instead of ${JSON.stringify(fresh[at])}`;
        }
    }

    return null;
}

describe('createTimelineDeriver over a thread that changes step by step', () => {
    beforeAll(async () => {
        for (const [namespace, words] of Object.entries(await AGENTS_LOCALES.nl!())) {
            i18next.addResourceBundle('nl', namespace, words, true, true);
        }

        // A turn without its turn item starts "now", which has to be the same moment for both derivations.
        setSystemTime(new Date(2026, 0, 1));
    });

    afterAll(async () => {
        setSystemTime();
        await i18next.changeLanguage('en');
    });

    test('gives the rows that deriving the thread from nothing gives, after every step', async () => {
        const differences: string[] = [];

        for (let seed = 1; seed <= 40; seed++) {
            const difference = await firstDifference(seed, 40);

            if (difference !== null) {
                differences.push(difference);
            }
        }

        expect(differences).toEqual([]);
    });
});
