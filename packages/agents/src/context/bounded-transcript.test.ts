import { describe, expect, test } from 'bun:test';
import type { ChatItem } from '@adecore/agent-contracts';
import { boundedTranscript } from './bounded-transcript.ts';
import { renderTranscript } from './transcript.ts';

const BUDGET = 12 * 1024;

let nextId = 0;

function user(turnId: string, text: string): ChatItem {
    return { id: `item-${nextId++}`, kind: 'user', createdAt: 1, turnId, text };
}

function reply(turnId: string, text: string): ChatItem {
    return { id: `item-${nextId++}`, kind: 'assistant', createdAt: 1, turnId, text, streaming: false };
}

function tool(turnId: string, name: string): ChatItem {
    const id = `item-${nextId++}`;

    return {
        id,
        kind: 'tool',
        createdAt: 1,
        turnId,
        toolUseId: id,
        name,
        input: {},
        output: 'o'.repeat(1000),
        state: 'done',
        parentToolUseId: null
    };
}

function tools(turnId: string, count: number): ChatItem[] {
    return Array.from({ length: count }, (_, index) => tool(turnId, `${turnId}-step-${index}`));
}

describe('boundedTranscript', () => {
    test('a thread that fits reads whole, without what belongs to no turn', () => {
        const items = [user('t1', 'hello'), reply('t1', 'Hi.'), user('t2', 'fix it'), reply('t2', 'Done.')];
        const loose: ChatItem = { id: 'loose', kind: 'note', createdAt: 1, turnId: null, level: 'info', text: 'restarted' };

        expect(boundedTranscript([loose, ...items], BUDGET)).toEqual({ text: renderTranscript(items), turns: 2, all: true, extent: 'all of it' });
        expect(boundedTranscript([loose], BUDGET)).toEqual({ text: '', turns: 0, all: true, extent: 'all of it' });
    });

    test('a turn too long for the budget keeps its request, its answer and its newest steps, and says how many are gone', () => {
        const result = boundedTranscript([user('t1', 'fix the lexer'), ...tools('t1', 300), reply('t1', 'It reads tabs now.')], BUDGET);
        const shown = [...result.text.matchAll(/t1-step-\d+/g)].map(([name]) => name);

        expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(BUDGET);
        expect(result.text).toStartWith('## User\n\nfix the lexer\n\n');
        expect(result.text).toEndWith('## Assistant\n\nIt reads tabs now.');
        expect(shown.length).toBeGreaterThan(5);
        expect(shown).toEqual(Array.from({ length: shown.length }, (_, index) => `t1-step-${300 - shown.length + index}`));
        expect(result.text).toContain(`> ${300 - shown.length} steps of this turn left out here.`);
        expect(result).toMatchObject({ turns: 1, all: false, extent: 'its only turn, shortened' });
    });

    test('the first request goes along when its turn no longer fits, with the number of turns between', () => {
        const middle = Array.from({ length: 20 }, (_, index) => [user(`m${index}`, `question ${index}`), ...tools(`m${index}`, 2)]).flat();
        const result = boundedTranscript([user('t1', 'build a parser'), ...tools('t1', 3), ...middle], BUDGET);

        expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(BUDGET);
        expect(result.text).toStartWith('## User\n\nbuild a parser\n\n');
        expect(result.text).not.toContain('t1-step');
        expect(result.text).toContain(`> The rest of that turn and the ${20 - result.turns} turns after it left out here.`);
        expect(result.text).toContain('question 19');
        expect(result.extent).toStartWith(`its first request and the last ${result.turns} of its 21 turns`);
    });

    test('a short last turn leaves the rest of the budget to the work before it', () => {
        const result = boundedTranscript([user('t1', 'fix the lexer'), ...tools('t1', 300), reply('t1', 'Fixed.'), user('t2', 'commit it')], BUDGET);

        expect(result.text).toContain('t1-step-299');
        expect(result.text).toContain('Fixed.');
        expect(result.text).toEndWith('commit it');
        expect(result).toMatchObject({ turns: 2, extent: 'its 2 turns, 1 of those shortened' });
    });

    test('a long step before the end is shortened, and the steps before it still go along', () => {
        const plan = `The plan.\n${'p'.repeat(25_000)}\nStart with the lexer.`;
        const result = boundedTranscript([user('t1', 'make a plan'), ...tools('t1', 50), reply('t1', plan), reply('t1', 'Done.')], BUDGET);

        expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(BUDGET);
        expect(result.text).toContain('The plan.');
        expect(result.text).toContain('Start with the lexer.');
        expect(result.text).toContain('t1-step-49');
        expect(result.text).toEndWith('Done.');
    });

    test('keeps every message a person sent into the turn, where it stood, next to a pasted log', () => {
        const log = `see this log\n${'l'.repeat(60_000)}\nand line 3 of it`;

        const result = boundedTranscript(
            [
                user('t1', 'fix the lexer'),
                ...tools('t1', 50),
                user('t1', 'never push to main'),
                ...tools('t1', 40),
                user('t1', log),
                ...tools('t1', 40),
                reply('t1', 'Fixed.')
            ],
            BUDGET
        );

        const places = ['fix the lexer', '> 50 steps', 'never push to main', '> 40 steps', 'see this log', 'and line 3 of it', 't1-step-39', 'Fixed.'];
        const found = places.map((part) => result.text.indexOf(part));

        expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(BUDGET);
        expect(found).not.toContain(-1);
        expect(found).toEqual(found.toSorted((one, other) => one - other));
    });

    test('many long messages into one turn stay within the budget, the newest first', () => {
        const steers = Array.from({ length: 60 }, (_, index) => [user('t1', `steer-${index} ${'s'.repeat(2000)}`), tool('t1', `after-${index}`)]).flat();
        const result = boundedTranscript([user('t1', 'fix the lexer'), ...steers, reply('t1', 'Fixed.')], BUDGET);

        expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(BUDGET);
        expect(result.text).toContain('fix the lexer');
        expect(result.text).toContain('steer-59');
        expect(result.text).not.toContain('steer-0 ');
    });

    test('turns before a shortened one still go along when it leaves room', () => {
        const result = boundedTranscript(
            [
                user('t1', 'fix the lexer'),
                reply('t1', 'It reads tabs now.'),
                user('t2', `why?\n${'l'.repeat(60_000)}`),
                reply('t2', 'A stale cache.'),
                user('t3', 'commit it')
            ],
            BUDGET
        );

        expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(BUDGET);
        expect(result.text).toContain('It reads tabs now.');
        expect(result.text).toContain('A stale cache.');
        expect(result).toMatchObject({ turns: 3, extent: 'its 3 turns, 1 of those shortened' });
    });

    test('what the host told the agent stays out, an earlier handoff among it', () => {
        const told: ChatItem = { id: 'told', kind: 'note', createdAt: 1, turnId: 't1', level: 'info', text: 'an earlier handoff', said: true };
        const items = [user('t1', 'hello'), reply('t1', 'Hi.')];

        expect(boundedTranscript([told, ...items], BUDGET).text).toBe(renderTranscript(items));
    });

    test('a pasted log in the request and an endless answer leave room for the work, with whole characters at the cuts', () => {
        const log = `why does this fail?\n${'é'.repeat(40_000)}\nlook at line 3`;
        const result = boundedTranscript([user('t1', log), ...tools('t1', 50), reply('t1', `Because${'€'.repeat(40_000)}so it is.`)], BUDGET);

        expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(BUDGET);
        expect(result.text).toContain('why does this fail?');
        expect(result.text).toContain('look at line 3');
        expect(result.text).toContain('t1-step-49');
        expect(result.text).toContain('Because');
        expect(result.text).toEndWith('so it is.');
        expect(result.text).toMatch(/\[\d+ bytes left out here\]/);
        expect(result.text).not.toContain('\uFFFD');
    });

    test.each([1, 2, 5, 30])('%i turns of any size stay within the budget and end on the newest', (count) => {
        for (const steps of [0, 1, 4, 40]) {
            const items = Array.from({ length: count }, (_, index) => [
                user(`t${index}`, `ask ${index} ${'x'.repeat((index * 997) % 5000)}`),
                ...tools(`t${index}`, steps),
                reply(`t${index}`, `answer ${index}`)
            ]).flat();
            const { text } = boundedTranscript(items, BUDGET);

            expect(Buffer.byteLength(text)).toBeLessThanOrEqual(BUDGET);
            expect(text).toStartWith('## User\n\nask 0');
            expect(text).toEndWith(`answer ${count - 1}`);
        }
    });

    test('a thread no person opened has no request to keep', () => {
        const result = boundedTranscript([...tools('t1', 20), ...tools('t2', 20)], BUDGET);

        expect(result.text).toContain('t2-step-19');
        expect(result.extent).toBe('the last of its 2 turns, shortened');
    });
});
