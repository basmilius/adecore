import { describe, expect, test } from 'bun:test';
import type { ChatToolItem, ChatVisual } from '@adecore/agent-contracts';
import type { ChatThreadItem } from '../../chat-sink';
import type { ThreadCard } from '../../host/host';
import { type TimelineRow } from '../../host/timeline-row';
import { cardRows, createTimedRowKeeper, timedRowsOf, withTimedRows } from './thread-cards';
import { createRowKeeper, deriveTimelineRows } from './timeline';

function tool(id: string, createdAt: number, turnId: string, state: ChatToolItem['state'] = 'done'): ChatToolItem {
    return {
        id,
        kind: 'tool',
        createdAt,
        turnId,
        toolUseId: id,
        name: 'Bash',
        input: { command: 'ls' },
        output: '',
        state,
        parentToolUseId: null
    };
}

const settled: ChatThreadItem[] = [
    { id: 't1', kind: 'turn', createdAt: 1000, turnId: 't1', state: 'done', endedAt: 9000, costUsd: 0 },
    { id: 'u1', kind: 'user', createdAt: 1000, turnId: 't1', text: 'make a cut' },
    tool('b1', 2000, 't1'),
    { id: 'n1', kind: 'assistant', createdAt: 3000, turnId: 't1', text: 'Rendering.', streaming: false },
    tool('b2', 4000, 't1'),
    { id: 'a1', kind: 'assistant', createdAt: 8000, turnId: 't1', text: 'Done.', streaming: false }
];

const options = { expandedGroups: new Set<string>(), expandedTurns: new Set<string>(), expandedSubagents: new Set<string>(), activeTurnId: null };

function card(id: string, at: number): ThreadCard {
    return { id, at, render: () => null };
}

function visual(id: string, at: number): ChatVisual {
    return { id, title: id, at, maxHeight: 600, size: 1 };
}

function shape(rows: readonly TimelineRow[]): string[] {
    return rows.map((row) => (row.kind === 'app-card' || row.kind === 'visual' ? row.id : row.kind));
}

function withThreadCards(rows: TimelineRow[], cards: readonly ThreadCard[]): TimelineRow[] {
    return withTimedRows(rows, cardRows(cards));
}

describe('withThreadCards', () => {
    test('without cards the thread keeps the very rows it derived', () => {
        const rows = deriveTimelineRows(settled, options);
        expect(withThreadCards(rows, [])).toBe(rows);
    });

    test('a card from inside a folded turn waits under the fold, above the answer that closed it', () => {
        const rows = deriveTimelineRows(settled, options);
        expect(shape(withThreadCards(rows, [card('v1', 3500)]))).toEqual(['user', 'turn-fold', 'app-card-v1', 'assistant']);
    });

    test('an open turn shows the card between the calls it came between', () => {
        const rows = deriveTimelineRows(settled, { ...options, expandedTurns: new Set(['t1']) });
        expect(shape(withThreadCards(rows, [card('v1', 3500)]))).toEqual([
            'user',
            'turn-fold',
            'work-group',
            'assistant',
            'app-card-v1',
            'work-group',
            'assistant'
        ]);
    });

    test('a card from before the thread opens it, and one from after closes it', () => {
        const rows = deriveTimelineRows(settled, options);

        expect(shape(withThreadCards(rows, [card('late', 20_000), card('early', 10)]))).toEqual([
            'app-card-early',
            'user',
            'turn-fold',
            'assistant',
            'app-card-late'
        ]);
    });

    test('a running turn keeps its working row last, under every card', () => {
        const running: ChatThreadItem[] = [
            { id: 't2', kind: 'turn', createdAt: 1000, turnId: 't2', state: 'running', endedAt: null, costUsd: 0 },
            { id: 'u2', kind: 'user', createdAt: 1000, turnId: 't2', text: 'again' },
            tool('b3', 2000, 't2', 'running')
        ];

        const rows = deriveTimelineRows(running, { ...options, activeTurnId: 't2' });
        expect(shape(withThreadCards(rows, [card('v2', 50_000)]))).toEqual(['user', 'work-group', 'app-card-v2', 'working']);
    });

    test('cards of the same moment keep the order the app gave them', () => {
        const rows = deriveTimelineRows(settled, options);
        expect(shape(withThreadCards(rows, [card('b', 20_000), card('a', 20_000)])).slice(-2)).toEqual(['app-card-b', 'app-card-a']);
    });

    test('a card keeps its row key apart from the chat items, whatever id the app gave it', () => {
        const rows = deriveTimelineRows(settled, options);
        const merged = withThreadCards(rows, [card('u1', 20_000)]);
        expect(new Set(merged.map((row) => row.id)).size).toBe(merged.length);
    });
});

describe('visuals among the rows', () => {
    const running: ChatThreadItem[] = [
        { id: 't2', kind: 'turn', createdAt: 1000, turnId: 't2', state: 'running', endedAt: null, costUsd: 0 },
        { id: 'u2', kind: 'user', createdAt: 1000, turnId: 't2', text: 'chart it' },
        tool('b3', 2000, 't2'),
        tool('b4', 4000, 't2', 'running')
    ];

    test('a visual of a settled turn waits under the fold, above the answer that closed it', () => {
        const rows = deriveTimelineRows(settled, options);
        expect(shape(withTimedRows(rows, timedRowsOf([], [visual('chart', 7000)], null)))).toEqual(['user', 'turn-fold', 'visual-chart', 'assistant']);
    });

    test('a visual follows a closed tool group and keeps its place among the calls when opened', () => {
        const rows = deriveTimelineRows(running, { ...options, activeTurnId: 't2' });

        const timed = timedRowsOf([], [visual('early', 3000), visual('late', 9000)], null);
        expect(shape(withTimedRows(rows, timed))).toEqual(['user', 'work-group', 'visual-early', 'visual-late', 'working']);
        const opened = deriveTimelineRows(running, { ...options, activeTurnId: 't2', expandedGroups: new Set(['group-b3']) });
        expect(shape(withTimedRows(opened, timed))).toEqual(['user', 'work-group', 'work', 'visual-early', 'work-live', 'visual-late', 'working']);
    });

    test('a visual of the same moment as an app card comes first', () => {
        const rows = deriveTimelineRows(settled, options);

        expect(shape(withTimedRows(rows, timedRowsOf([card('version', 7000)], [visual('chart', 7000)], null)))).toEqual([
            'user',
            'turn-fold',
            'visual-chart',
            'app-card-version',
            'assistant'
        ]);
    });

    test('a host that draws no visuals keeps the thread as its cards alone make it', () => {
        const rows = deriveTimelineRows(settled, options);
        expect(withTimedRows(rows, timedRowsOf([], null, null))).toBe(rows);
        expect(shape(withTimedRows(rows, timedRowsOf([card('version', 7000)], null, null)))).toEqual(shape(withThreadCards(rows, [card('version', 7000)])));
    });

    test('a visual from before the page the thread holds waits for that page', () => {
        const rows = deriveTimelineRows(settled, options);

        expect(shape(withTimedRows(rows, timedRowsOf([], [visual('older', 500), visual('held', 1500)], 1000)))).toEqual([
            'user',
            'turn-fold',
            'visual-held',
            'assistant'
        ]);
    });

    test('a visual keeps its row key apart from the chat items and the cards, whatever its id', () => {
        const rows = deriveTimelineRows(settled, options);
        const merged = withTimedRows(rows, timedRowsOf([card('u1', 20_000)], [visual('u1', 20_000)], null));
        expect(new Set(merged.map((row) => row.id)).size).toBe(merged.length);
    });
});

describe('timed row object identity', () => {
    test('timedRowsOf preserves visual and card row references across structural thread updates', () => {
        const sharedCard = card('status', 7000);
        const sharedVisual = visual('chart', 3500);
        const beforeRows = deriveTimelineRows(settled, options);
        const afterRows = deriveTimelineRows(settled, { ...options, expandedTurns: new Set(['t1']) });

        const first = withTimedRows(beforeRows, timedRowsOf([sharedCard], [sharedVisual], null));
        const second = withTimedRows(afterRows, timedRowsOf([sharedCard], [sharedVisual], null));

        expect(second.find((row) => row.id === 'visual-chart')).toBe(first.find((row) => row.id === 'visual-chart'));
        expect(second.find((row) => row.id === 'app-card-status')).toBe(first.find((row) => row.id === 'app-card-status'));
    });

    test('createTimedRowKeeper preserves row identity even when wrapper objects are recreated with equal fields', () => {
        const render = () => null;
        const keepTimed = createTimedRowKeeper(createRowKeeper());

        const first = keepTimed(timedRowsOf([{ id: 'c1', at: 4000, render }], [visual('v1', 2000)], null));
        const second = keepTimed(timedRowsOf([{ id: 'c1', at: 4000, render }], [visual('v1', 2000)], null));

        expect(second).toBe(first);
        expect(second[0]!.row).toBe(first[0]!.row);
        expect(second[1]!.row).toBe(first[1]!.row);
    });
});
