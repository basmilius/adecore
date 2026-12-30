import { describe, expect, test } from 'bun:test';
import type { ChatThreadItem } from '../../chat-sink';
import { bookmarkRows } from './bookmarks';
import {
    EARLIER_ROW,
    layoutTicks,
    messageAt,
    messagesInView,
    rowOfTick,
    slotInView,
    slotOf,
    stepMessage,
    threadPaddingLeft,
    tickOfRow,
    ticksWithHits,
    tickWidth,
    ticksOf,
    type ScrubberTick,
    type TickKind
} from './scrubber';
import { deriveTimelineRows } from './timeline';

const options = { expandedGroups: new Set<string>(), expandedTurns: new Set<string>(), expandedSubagents: new Set<string>(), activeTurnId: null };

const thread: ChatThreadItem[] = [
    { id: 't1', kind: 'turn', createdAt: 1000, turnId: 't1', state: 'done', endedAt: 2000, costUsd: 0 },
    { id: 'u1', kind: 'user', createdAt: 1000, turnId: 't1', text: 'fix it' },
    { id: 'a1', kind: 'assistant', createdAt: 1500, turnId: 't1', text: 'Done.', streaming: false },
    { id: 't2', kind: 'turn', createdAt: 3000, turnId: 't2', state: 'done', endedAt: 4000, costUsd: 0, origin: 'agent', taskIds: ['k1', 'k2'] },
    { id: 'a2', kind: 'assistant', createdAt: 3500, turnId: 't2', text: 'Both tasks are in.', streaming: false },
    { id: 't3', kind: 'turn', createdAt: 5000, turnId: 't3', state: 'done', endedAt: 6000, costUsd: 0, origin: 'agent', label: 'lint' },
    { id: 'a3', kind: 'assistant', createdAt: 5500, turnId: 't3', text: 'Lint is clean.', streaming: false },
    { id: 't4', kind: 'turn', createdAt: 7000, turnId: 't4', state: 'done', endedAt: 8000, costUsd: 0 },
    {
        id: 'u4',
        kind: 'user',
        createdAt: 7000,
        turnId: 't4',
        text: '',
        attachments: [{ id: 'f1', name: 'shot.png', mime: 'image/png', size: 10 }]
    } as ChatThreadItem
];

describe('ticksOf', () => {
    test('a message of the person and a wake by tasks get a tick, a turn the CLI opened on its own gets none', () => {
        const rows = deriveTimelineRows(thread, options);
        const ticks = ticksOf(rows);

        expect(ticks.map((tick) => [tick.id, tick.kind])).toEqual([
            ['u1', 'person'],
            ['start-t2', 'wake'],
            ['u4', 'person']
        ]);

        expect(ticks.every((tick) => rows[tick.rowIndex]!.id === tick.id)).toBe(true);
        expect(ticks[1]!.text).toBe('Continued, 2 tasks are done');
    });

    test('a wake by a message is a place to return to as much as a wake by a task', () => {
        const woken: ChatThreadItem[] = [
            {
                id: 't5',
                kind: 'turn',
                createdAt: 9000,
                turnId: 't5',
                state: 'done',
                endedAt: 10000,
                costUsd: 0,
                origin: 'agent',
                label: 'Message from Lexer',
                messageFrom: ['chat-2']
            },
            { id: 'a5', kind: 'assistant', createdAt: 9500, turnId: 't5', text: 'Noted.', streaming: false }
        ];

        const ticks = ticksOf(deriveTimelineRows(woken, options));
        expect(ticks.map((tick) => [tick.id, tick.kind, tick.text])).toEqual([['start-t5', 'wake', 'Continued after a message']]);
    });

    test('a wake whose turn stands under its messages lands on the first of them, and any other on its own line', () => {
        const message = (id: string, from: string) => ({
            id,
            kind: 'note' as const,
            createdAt: 8500,
            turnId: null,
            level: 'info' as const,
            text: id,
            message: { from, name: from, text: id }
        });

        const woken = {
            id: 't5',
            kind: 'turn' as const,
            createdAt: 9000,
            turnId: 't5',
            state: 'done' as const,
            endedAt: 10000,
            costUsd: 0,
            origin: 'agent' as const,
            messageFrom: ['chat-2', 'chat-3']
        };

        const held = [...thread, message('n1', 'chat-2'), message('n2', 'chat-3'), woken] as ChatThreadItem[];
        const rows = deriveTimelineRows(held, options);
        const items = Object.fromEntries(held.map((item) => [item.id, item]));
        const order = held.map((item) => item.id);
        const [tick] = ticksOf([], new Map(), [woken]);

        expect(rows[rowOfTick(rows, tick!.id, items, order)]?.id).toBe('n1');
        expect(rows[rowOfTick(rows, 'start-t2', items, order)]?.id).toBe('start-t2');
        expect(rowOfTick(rows, 'start-t9', items, order)).toBe(-1);
        expect(rowOfTick([], 'u1')).toBe(-1);
    });

    test('a jump to an item another row draws lands on that row', () => {
        const call = (id: string, name: string, input: Record<string, unknown> = {}): ChatThreadItem => ({
            id,
            kind: 'tool',
            createdAt: 1,
            turnId: 't1',
            toolUseId: id,
            name,
            input,
            state: 'done',
            output: '',
            parentToolUseId: null
        });

        const todos = (id: string, status: string): ChatThreadItem => call(id, 'TodoWrite', { todos: [{ content: 'Build', status }] });

        const looks = [{ server: 'orbit', Mark: () => null, describe: (name: string) => ({ label: name }), runCard: { takes: () => true, Card: () => null } }];

        const held = [
            todos('todo-1', 'pending'),
            call('card-a', 'mcp__orbit__state'),
            call('card-b', 'mcp__orbit__act'),
            call('group-a', 'Bash'),
            call('group-b', 'Bash'),
            todos('todo-2', 'in_progress')
        ];

        const rows = deriveTimelineRows(held, { ...options, activeTurnId: 't1', toolLooks: looks });
        const items = Object.fromEntries(held.map((item) => [item.id, item]));
        const order = held.map((item) => item.id);
        const landing = (id: string) => rows[rowOfTick(rows, id, items, order)]?.id;

        expect(landing('card-b')).toBe('card-card-a');
        expect(landing('group-b')).toBe('group-group-a');
        expect(landing('todo-2')).toBe('todo-1');
        expect(landing('gone')).toBeUndefined();

        const gathering = [{ ...looks[0]!, runCard: { ...looks[0]!.runCard, gathers: true } }];
        const gathered = [call('card-a', 'mcp__orbit__state'), call('group-a', 'Bash'), call('group-b', 'Bash'), call('card-b', 'mcp__orbit__act')];
        expect(rowOfTick(deriveTimelineRows(gathered, { ...options, activeTurnId: 't1', toolLooks: gathering }), 'group-b')).toBe(1);
    });

    test('a jump to an update of a to-do list outside a turn lands on the list of its own run', () => {
        const todos = (id: string): ChatThreadItem => ({
            id,
            kind: 'tool',
            createdAt: 1,
            turnId: null,
            toolUseId: id,
            name: 'TodoWrite',
            input: { todos: [{ content: 'Build', status: 'pending' }] },
            state: 'done',
            output: '',
            parentToolUseId: null
        });

        const held = [todos('first-1'), todos('first-2'), ...thread.slice(0, 3), todos('second-1'), todos('second-2')];
        const rows = deriveTimelineRows(held, options);
        const items = Object.fromEntries(held.map((item) => [item.id, item]));
        const order = held.map((item) => item.id);

        expect(rows[rowOfTick(rows, 'first-2', items, order)]?.id).toBe('first-1');
        expect(rows[rowOfTick(rows, 'second-2', items, order)]?.id).toBe('second-1');
    });

    test('a bookmark marks the tick of its message, and a marked reply gets a tick of its own, or its fold does', () => {
        const bookmark = (itemId: string) => ({ itemId, excerpt: `start of ${itemId}`, createdAt: 1 });

        const rows = deriveTimelineRows(thread, options);
        const marks = bookmarkRows(rows, [bookmark('u1'), bookmark('a2')], Object.fromEntries(thread.map((item) => [item.id, item])));
        const ticks = ticksOf(rows, marks);

        expect(ticks.map((tick) => [tick.id, tick.kind, tick.bookmark?.itemId ?? null])).toEqual([
            ['u1', 'person', 'u1'],
            ['start-t2', 'wake', null],
            ['a2', 'bookmark', 'a2'],
            ['u4', 'person', null]
        ]);

        const folded: ChatThreadItem[] = [
            { id: 't9', kind: 'turn', createdAt: 1, turnId: 't9', state: 'done', endedAt: 2, costUsd: 0 },
            { id: 'u9', kind: 'user', createdAt: 1, turnId: 't9', text: 'go' },
            { id: 'a9', kind: 'assistant', createdAt: 1, turnId: 't9', text: 'On it.', streaming: false },
            { id: 'x9', kind: 'tool', createdAt: 1, turnId: 't9', toolUseId: 'x9', name: 'Bash', input: {}, state: 'done', output: '', parentToolUseId: null },
            { id: 'b9', kind: 'assistant', createdAt: 2, turnId: 't9', text: 'Done.', streaming: false }
        ];

        const foldedRows = deriveTimelineRows(folded, options);
        const hidden = ticksOf(foldedRows, bookmarkRows(foldedRows, [bookmark('a9')], Object.fromEntries(folded.map((item) => [item.id, item]))));

        expect(hidden.map((tick) => [tick.id, tick.kind, tick.text])).toEqual([
            ['u9', 'person', 'go'],
            ['fold-t9', 'bookmark', 'start of a9']
        ]);
    });

    test('a wake whose line went into the header of its work lands on that header, which keeps the mark of a reply it folds', () => {
        const woken: ChatThreadItem[] = [
            { id: 't6', kind: 'turn', createdAt: 1, turnId: 't6', state: 'done', endedAt: 2, costUsd: 0, origin: 'agent', taskIds: ['k1'], label: 'Lint' },
            { id: 'a6', kind: 'assistant', createdAt: 1, turnId: 't6', text: 'Looking.', streaming: false },
            { id: 'x6', kind: 'tool', createdAt: 1, turnId: 't6', toolUseId: 'x6', name: 'Bash', input: {}, state: 'done', output: '', parentToolUseId: null },
            { id: 'b6', kind: 'assistant', createdAt: 2, turnId: 't6', text: 'Clean.', streaming: false }
        ];

        const rows = deriveTimelineRows(woken, options);
        const marks = bookmarkRows(rows, [{ itemId: 'a6', excerpt: 'Looking.', createdAt: 1 }], Object.fromEntries(woken.map((item) => [item.id, item])));
        const ticks = ticksOf(rows, marks);

        expect(rows[0]?.id).toBe('fold-t6');
        expect(ticks.map((tick) => [tick.id, tick.kind, tick.rowIndex, tick.bookmark?.itemId ?? null])).toEqual([['start-t6', 'wake', 0, 'a6']]);
        expect(rowOfTick(rows, 'start-t6')).toBe(0);
    });

    test('a message of only attachments reads as their names', () => {
        const ticks = ticksOf(deriveTimelineRows(thread, options));
        expect(ticks[2]!.text).toBe('shot.png');
    });

    test('the outline before the rows this client holds comes first, with the ids its rows will have and its bookmarks', () => {
        const bookmark = { itemId: 'a2', excerpt: 'Both tasks', createdAt: 1 };
        const rows = deriveTimelineRows(thread.slice(7), options);
        const ticks = ticksOf(rows, new Map(), thread.slice(0, 7), [bookmark]);

        expect(ticks.map((tick) => [tick.id, tick.kind, tick.rowIndex, tick.bookmark?.itemId ?? null])).toEqual([
            ['u1', 'person', EARLIER_ROW, null],
            ['start-t2', 'wake', EARLIER_ROW, null],
            ['a2', 'bookmark', EARLIER_ROW, 'a2'],
            ['u4', 'person', rows.findIndex((row) => row.id === 'u4'), null]
        ]);

        expect(ticks[1]!.text).toBe('Continued, 2 tasks are done');
    });
});

function kinds(count: number): TickKind[] {
    return Array.from({ length: count }, (_, i) => (i % 5 === 4 ? 'wake' : 'person'));
}

describe('layoutTicks', () => {
    test('a few messages sit at the full pitch, centered in whole pixels', () => {
        const layout = layoutTicks(kinds(3), 101);
        expect(layout.pitch).toBe(8);
        expect(layout.top).toBe(38);
        expect(layout.slots.map((slot) => slot.y)).toEqual([41, 49, 57]);

        expect(layout.slots.map((slot) => [slot.first, slot.last])).toEqual([
            [0, 0],
            [1, 1],
            [2, 2]
        ]);
    });

    test('more messages than the full pitch allows squeeze the pitch, one tick each', () => {
        const layout = layoutTicks(kinds(30), 180);
        expect(layout.pitch).toBe(6);
        expect(layout.slots).toHaveLength(30);
        expect(Number.isInteger(layout.top)).toBe(true);
    });

    test('more messages than pixels merge into ticks that each cover a run', () => {
        const layout = layoutTicks(kinds(1000), 200);
        expect(layout.pitch).toBe(4);
        expect(layout.slots).toHaveLength(50);
        expect(layout.slots[0]).toMatchObject({ first: 0, last: 19 });
        expect(layout.slots[49]).toMatchObject({ first: 980, last: 999 });
        const covered = layout.slots.reduce((sum, slot) => sum + slot.last - slot.first + 1, 0);
        expect(covered).toBe(1000);
    });

    test("a merged tick is the person's when one message in it is", () => {
        const layout = layoutTicks(['wake', 'wake', 'person', 'wake', 'wake', 'wake'], 12);
        expect(layout.slots.map((slot) => slot.kind)).toEqual(['wake', 'person', 'wake']);
    });

    test('a merged tick is marked when a message in it has a bookmark', () => {
        const layout = layoutTicks(['wake', 'wake', 'bookmark', 'wake', 'person', 'wake'], 12, [false, false, true, false, false, false]);

        expect(layout.slots.map((slot) => [slot.kind, slot.marked])).toEqual([
            ['wake', false],
            ['bookmark', true],
            ['person', false]
        ]);
    });

    test('a strip without room draws nothing', () => {
        expect(layoutTicks(kinds(5), 2).slots).toEqual([]);
    });

    test('a merged tick is found when a find hit falls under a message in it', () => {
        const layout = layoutTicks(['person', 'person', 'person', 'person'], 8, [], [false, false, false, true]);
        expect(layout.slots.map((slot) => slot.found)).toEqual([false, true]);
    });
});

describe('find hits on the strip', () => {
    const tickAt = (rowIndex: number): ScrubberTick => ({
        id: `r${rowIndex}`,
        rowIndex,
        kind: 'person',
        text: '',
        createdAt: 0,
        turnId: null,
        bookmark: null
    });

    const ticks = [tickAt(2), tickAt(10), tickAt(20)];

    test('a row counts under the tick before it, and a row above the first tick under the first', () => {
        expect(tickOfRow(ticks, 0)).toBe(0);
        expect(tickOfRow(ticks, 10)).toBe(1);
        expect(tickOfRow(ticks, 19)).toBe(1);
        expect(tickOfRow(ticks, 99)).toBe(2);
        expect(tickOfRow([], 3)).toBeNull();
    });

    test('marks every tick a hit falls under, once', () => {
        expect(ticksWithHits(ticks, [3, 4, 25])).toEqual([true, false, true]);
    });
});

describe('messageAt and slotOf', () => {
    test('a height picks the tick under it and clamps outside the ticks', () => {
        const layout = layoutTicks(kinds(3), 101);
        expect(messageAt(layout, 0)).toBe(0);
        expect(messageAt(layout, 47)).toBe(1);
        expect(messageAt(layout, 50)).toBe(1);
        expect(messageAt(layout, 100)).toBe(2);
    });

    test('inside a merged tick the height picks the nearest of its messages', () => {
        const layout = layoutTicks(kinds(1000), 200);
        expect(messageAt(layout, 0)).toBe(0);
        expect(messageAt(layout, 2)).toBe(10);
        expect(messageAt(layout, 199)).toBe(995);
        expect(messageAt(layout, 240)).toBe(999);
    });

    test('a message finds the tick it is drawn under', () => {
        const layout = layoutTicks(kinds(1000), 200);
        expect(slotOf(layout, 0)).toBe(0);
        expect(slotOf(layout, 19)).toBe(0);
        expect(slotOf(layout, 20)).toBe(1);
        expect(slotOf(layout, 999)).toBe(49);
        expect(slotOf(layout, 1000)).toBeNull();
    });

    test('without a pointer every tick of a kind has one length', () => {
        expect(tickWidth('person', null)).toBe(8);
        expect(tickWidth('wake', null)).toBe(5);
    });

    test('under a pointer the hovered tick is longest and its neighbors grow a step', () => {
        expect(tickWidth('person', 0)).toBe(16);
        expect(tickWidth('wake', 0)).toBe(16);
        expect(tickWidth('person', 1)).toBeGreaterThan(tickWidth('person', null));
        expect(tickWidth('wake', 1)).toBeGreaterThan(tickWidth('wake', null));
        expect(tickWidth('person', 2)).toBe(tickWidth('person', null));
        expect(tickWidth('wake', 5)).toBe(tickWidth('wake', null));
    });
});

describe('messagesInView', () => {
    test('reads a bounded number of live measurement starts in a long thread', () => {
        let reads = 0;
        let shift = 0;

        const starts = {
            length: 30000,
            at: (index: number): number | undefined => {
                reads++;

                return index >= 0 && index < 30000 ? index * 100 + shift : undefined;
            }
        };

        expect(messagesInView({ starts, scrollTop: 1234500, visibleHeight: 500 })).toEqual({ first: 12345, last: 12349 });
        expect(reads).toBeLessThan(40);
        shift = 50;
        reads = 0;
        expect(messagesInView({ starts, scrollTop: 1234500, visibleHeight: 500 })).toEqual({ first: 12344, last: 12349 });
        expect(reads).toBeLessThan(40);
        expect(stepMessage(starts, (index) => index % 2 === 0, 1234500, -1)).toBe(12344);
        expect(stepMessage(starts, (index) => index % 2 === 0, 1234500, 1)).toBe(12346);
    });

    const starts = [0, 400, 1200, 1300, 2600];

    test('every message with part of its stretch on screen is in view', () => {
        expect(messagesInView({ starts, scrollTop: 0, visibleHeight: 800 })).toEqual({ first: 0, last: 1 });
        expect(messagesInView({ starts, scrollTop: 1100, visibleHeight: 800 })).toEqual({ first: 1, last: 3 });
    });

    test('a question whose answer fills the screen stays in view after it scrolled out', () => {
        expect(messagesInView({ starts, scrollTop: 1500, visibleHeight: 800 })).toEqual({ first: 3, last: 3 });
    });

    test('a message that starts on the last line is not in view yet', () => {
        expect(messagesInView({ starts, scrollTop: 400, visibleHeight: 800 })).toEqual({ first: 1, last: 1 });
        expect(messagesInView({ starts, scrollTop: 401, visibleHeight: 800 })).toEqual({ first: 1, last: 2 });
    });

    test('no messages, or none reached yet, nothing in view', () => {
        expect(messagesInView({ starts: [], scrollTop: 0, visibleHeight: 800 })).toBeNull();
        expect(messagesInView({ starts: [900], scrollTop: 0, visibleHeight: 800 })).toBeNull();
        expect(messagesInView({ starts, scrollTop: 0, visibleHeight: 0 })).toBeNull();
    });

    test('a merged tick is in view when any of its messages is', () => {
        const slot = { first: 20, last: 39, kind: 'person' as const, marked: false, found: false, y: 0 };
        expect(slotInView(slot, { first: 39, last: 41 })).toBe(true);
        expect(slotInView(slot, { first: 10, last: 20 })).toBe(true);
        expect(slotInView(slot, { first: 40, last: 45 })).toBe(false);
        expect(slotInView(slot, null)).toBe(false);
    });
});

describe('stepMessage', () => {
    const starts = [0, 400, 1200, 1300, 2600];

    const all = (): boolean => true;

    test('back from a message at the top is the one before it, back from inside one is its own start', () => {
        expect(stepMessage(starts, all, 1200, -1)).toBe(1);
        expect(stepMessage(starts, all, 1201, -1)).toBe(1);
        expect(stepMessage(starts, all, 1250, -1)).toBe(2);
        expect(stepMessage(starts, all, 0, -1)).toBeNull();
    });

    test('forward is the first message that starts below the top', () => {
        expect(stepMessage(starts, all, 1200, 1)).toBe(3);
        expect(stepMessage(starts, all, 1199.5, 1)).toBe(3);
        expect(stepMessage(starts, all, 2600, 1)).toBeNull();
    });

    test('only eligible messages are stepped to', () => {
        const even = (index: number): boolean => index % 2 === 0;

        expect(stepMessage(starts, even, 0, 1)).toBe(2);
        expect(stepMessage(starts, even, 2600, -1)).toBe(2);
    });
});

describe('threadPaddingLeft', () => {
    test('a thread without the strip keeps its usual padding', () => {
        expect(threadPaddingLeft(600, false)).toBe(16);
    });

    test('a wide view keeps the usual padding, its centered column already clears the strip', () => {
        expect(threadPaddingLeft(1600, true)).toBe(16);
        expect(threadPaddingLeft(848, true)).toBe(16);
    });

    test('a narrower view pads until the text starts 40 pixels in', () => {
        const textLeft = (width: number): number => {
            const padding = threadPaddingLeft(width, true);

            return padding + Math.max(0, (width - padding - 16 - 768) / 2);
        };

        expect(threadPaddingLeft(600, true)).toBe(40);
        expect(threadPaddingLeft(840, true)).toBe(24);

        for (const width of [500, 824, 830, 841, 843, 847, 850]) {
            expect(textLeft(width)).toBeGreaterThanOrEqual(40);
            expect(Number.isInteger(threadPaddingLeft(width, true))).toBe(true);
        }
    });

    test('the column follows the reading width, and a full one always pads clear of the strip', () => {
        expect(threadPaddingLeft(760, true, 640)).toBe(16);
        expect(threadPaddingLeft(760, true)).toBe(40);
        expect(threadPaddingLeft(2400, true, Number.POSITIVE_INFINITY)).toBe(40);
        expect(threadPaddingLeft(2400, false, Number.POSITIVE_INFINITY)).toBe(16);
    });
});
