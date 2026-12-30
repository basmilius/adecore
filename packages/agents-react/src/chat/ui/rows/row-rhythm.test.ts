import { describe, expect, test } from 'bun:test';
import type { ChatAssistantItem, ChatToolItem, ChatTurnItem, ChatUserItem, ChatVisual } from '@adecore/agent-contracts';
import type { TimelineRow } from '../../../host/timeline-row';
import { replyGoesOn, replyHeader, rowRhythm, saidToChat } from './row-rhythm';

function user(id: string, createdAt = 0): TimelineRow {
    return { kind: 'user', id, item: { id, kind: 'user', createdAt } as ChatUserItem };
}

function opener(id: string, createdAt: number): TimelineRow {
    return { kind: 'turn-start', id, label: '', turn: { id, kind: 'turn', createdAt } as ChatTurnItem };
}

function prose(id: string): TimelineRow {
    return { kind: 'assistant', id, item: { id, kind: 'assistant' } as ChatAssistantItem };
}

function call(id: string): TimelineRow {
    return { kind: 'work', id, tool: { id, kind: 'tool' } as ChatToolItem };
}

function visual(id: string): TimelineRow {
    return { kind: 'visual', id, visual: { id } as ChatVisual };
}

function card(id: string): TimelineRow {
    return { kind: 'app-card', id, card: { id, at: 0, render: () => null } };
}

function message(id: string, opens = false): TimelineRow {
    return { kind: 'message', id, message: { from: 'chat-b', title: 'Reviewer', text: 'hi' }, createdAt: 0, ...(opens ? { opens } : {}) };
}

function sent(id: string): TimelineRow {
    return { kind: 'sent', id, tool: { id, kind: 'tool' } as ChatToolItem, sent: { to: 'chat-b', text: 'hi', state: 'delivered' } };
}

function run(id: string): TimelineRow {
    return { kind: 'work-card', id, card: { takes: () => true, Card: () => null }, items: [], expanded: false, toggleId: id };
}

describe('the gaps a row wears', () => {
    test("the answer to a message another node opened a turn with gets the answer gap, and under a person's their actions are there", () => {
        expect(rowRhythm(prose('a1'), message('m1', true))).toBe('pt-(--chat-answer-gap)');
        expect(rowRhythm(prose('a1'), user('u1'))).toBe('');
        expect(rowRhythm(prose('a1'), user('u1'), false, false)).toBe('pt-(--chat-answer-gap)');
    });

    test('the actions of the closing answer make room for what the turn leaves under it', () => {
        const forks: TimelineRow = { kind: 'forks', id: 'k1', turnId: 't1' };

        expect(rowRhythm(forks, prose('a1'))).toBe('');
        expect(rowRhythm(forks, run('r1'))).toBe('pt-(--chat-block-gap)');
    });

    test('what opens a turn gets the turn gap, whatever stands above it', () => {
        for (const opening of [user('u2'), opener('t2', 0), message('m2', true)]) {
            expect(rowRhythm(opening, null)).toBe('');
            expect(rowRhythm(opening, prose('a1'))).toBe('pt-(--chat-turn-gap)');
            expect(rowRhythm(opening, run('r1'))).toBe('pt-(--chat-turn-gap)');
            expect(rowRhythm(opening, call('w1'))).toBe('pt-(--chat-turn-gap)');
        }
    });

    test('two blocks never touch, whatever they are', () => {
        const login: TimelineRow = { kind: 'note', id: 'n1', level: 'error', text: 'The login no longer works', signIn: { account: 'claude' } };
        const image: TimelineRow = { kind: 'work', id: 'i1', tool: { id: 'i1', kind: 'tool', name: 'ImageGeneration' } as ChatToolItem };

        const blocks: TimelineRow[] = [
            prose('a1'),
            visual('v1'),
            card('c1'),
            run('r1'),
            sent('s1'),
            message('m1'),
            login,
            image,
            { kind: 'report', id: 'p1', text: 'Done' },
            { kind: 'todos', id: 'l1', tool: { id: 'l1', kind: 'tool' } as ChatToolItem, todos: [], running: false, expanded: false, toggleId: 'l1' },
            { kind: 'changed-files', id: 'f1', turnId: 't1', tools: [], diff: null, checkpoint: false }
        ];

        for (const previous of blocks) {
            expect(rowRhythm(call('w1'), previous)).toBe('pt-(--chat-block-gap)');
            expect(rowRhythm(previous, call('w1'))).toBe('pt-(--chat-block-gap)');

            for (const row of blocks) {
                expect(rowRhythm(row, previous, false, false)).toContain('--chat-block-gap');
            }
        }
    });

    test('the seam where tool lines meet prose gets the block gap', () => {
        expect(rowRhythm(prose('a1'), call('w1'))).toBe('pt-(--chat-block-gap)');
        expect(rowRhythm(call('w2'), prose('a1'))).toBe('pt-(--chat-block-gap)');
    });

    test('lines of work sit tight against each other, and under the line that opens a turn', () => {
        expect(rowRhythm(call('w2'), call('w1'))).toBe('');
        expect(rowRhythm(call('w1'), opener('t1', 0))).toBe('');
    });

    test('a text floats its actions only while the reply goes on after it', () => {
        expect(replyGoesOn(prose('a1'), call('w1'))).toBe(true);
        expect(replyGoesOn(prose('a1'), null)).toBe(false);
        expect(replyGoesOn(prose('a1'), user('u2'))).toBe(false);
        expect(replyGoesOn(prose('a1'), opener('t2', 0))).toBe(false);
        expect(replyGoesOn(user('u1'), prose('a1'))).toBe(false);
    });

    test('a note the host opened a turn with is a question where the host draws it as a message, and a note line where it does not', () => {
        const said: TimelineRow = { kind: 'note', id: 'n1', level: 'info', text: 'the linked context changed', said: true, opens: true };

        expect(saidToChat({ kind: 'note', id: 'n1', level: 'info', text: 'the linked context changed', said: true }, true)).toBe(false);
        expect(rowRhythm(said, prose('a0'), true)).toBe('pt-(--chat-turn-gap)');
        expect(rowRhythm(call('w1'), said, true)).toBe('pt-(--chat-answer-gap)');
        expect(rowRhythm({ ...said, opens: undefined } as TimelineRow, call('w0'), true)).toBe('pt-(--chat-block-gap)');
        expect(rowRhythm(said, prose('a0'))).toBe('pt-(--chat-block-gap)');
        expect(saidToChat(said)).toBe(false);
    });
});

describe('where a reply gets its header', () => {
    test('over the first row after the question, dated when it was asked', () => {
        expect(replyHeader(prose('a1'), user('u1', 1000))).toEqual({ at: 1000 });
        expect(replyHeader(call('w1'), user('u1', 1000))).toEqual({ at: 1000 });
    });

    test('over the first row of a turn the agent opened itself', () => {
        expect(replyHeader(prose('a1'), opener('t1', 2000))).toEqual({ at: 2000 });
        expect(replyHeader(opener('t1', 2000), prose('a0'))).toBeNull();
    });

    test('not again further into the reply', () => {
        expect(replyHeader(prose('a2'), call('w1'))).toBeNull();
        expect(replyHeader(prose('a2'), prose('a1'))).toBeNull();
    });

    test('never over a question', () => {
        expect(replyHeader(user('u2'), prose('a1'))).toBeNull();
        expect(replyHeader(user('u1'), null)).toBeNull();
    });

    test('under a note the host said, dated by it, where the host draws that note as a message', () => {
        const said: TimelineRow = { kind: 'note', id: 'n1', level: 'info', text: 'the linked context changed', said: true, opens: true, createdAt: 3000 };

        expect(replyHeader(said, opener('t1', 2000), true)).toBeNull();
        expect(replyHeader(said, null, true)).toBeNull();
        expect(replyHeader(prose('a1'), said, true)).toEqual({ at: 3000 });
        expect(replyHeader(said, opener('t1', 2000))).toEqual({ at: 2000 });
        expect(replyHeader(prose('a1'), said)).toBeNull();
    });

    test('without a time on a thread that starts halfway through a reply', () => {
        expect(replyHeader(prose('a1'), null)).toEqual({ at: null });
    });
});

describe('a run of messages', () => {
    test('sits closer together inside and takes a whole gap at each end', () => {
        const half = 'pt-[calc(var(--chat-block-gap)/2)]';

        expect(rowRhythm(sent('b'), sent('a'))).toBe(half);
        expect(rowRhythm(message('b'), sent('a'))).toBe(half);
        expect(rowRhythm(message('b', true), message('a', true))).toBe(half);
        expect(rowRhythm(message('b', true), message('a'))).toBe('pt-(--chat-turn-gap)');
        expect(rowRhythm(sent('a'), prose('p'))).toContain('chat-block-gap');
        expect(rowRhythm(prose('p'), sent('a'))).toContain('chat-block-gap');
        expect(rowRhythm(sent('a'), call('c'))).toContain('chat-block-gap');
    });

    test('takes no reply header of its own after it', () => {
        expect(replyHeader(prose('p'), sent('a'))).toBeNull();
    });
});
