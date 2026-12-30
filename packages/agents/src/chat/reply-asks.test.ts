import { describe, expect, test } from 'bun:test';
import type { ChatItem } from '@adecore/agent-contracts';
import { compileUiBlock } from '@adecore/intelligent-ui';
import { textAsks, turnAsks } from './reply-asks.ts';

describe('a reply that ends with a question', () => {
    test.each([
        'Shall I keep the color as well?',
        'The icon stays now.\n\nShall I keep the **color as well?**',
        'Which one do you mean ("left" or "right"?)',
        'Zal ik *3a* verder uitwerken?  \n',
        '- Keep both, or only the first?',
        'どちらにしますか？'
    ])('%j asks', (text) => {
        expect(textAsks(text)).toBe(true);
    });

    test.each([
        '',
        'Done. All tests pass.',
        'Why did it fail? The list was read before it was there.',
        'Which one do you want?\n\nLet me know and I will go on.',
        '## What changed?',
        '> Shall I keep it?',
        '| Ready? |',
        'Run this:\n\n```sh\ngrep -c "?" file\n```'
    ])('%j does not', (text) => {
        expect(textAsks(text)).toBe(false);
    });
});

describe('a turn that ends with a question', () => {
    const reply = (text: string, patch: object = {}): ChatItem =>
        ({ id: `reply-${text}`, kind: 'assistant', createdAt: 1, turnId: 'turn', text, streaming: false, ...patch }) as ChatItem;

    const call = { id: 'call', kind: 'tool', createdAt: 1, turnId: 'turn', name: 'Bash', input: {}, state: 'done' } as unknown as ChatItem;
    const note = { id: 'note', kind: 'note', createdAt: 1, turnId: 'turn', level: 'info', text: 'Saved' } as ChatItem;

    test('is one whose last reply asks, whatever the host wrote after it', () => {
        expect(turnAsks([call, reply('Shall I?'), note], 'turn')).toBe(true);
    });

    test('is none when work came after the question, or it was a subagent that asked', () => {
        expect(turnAsks([reply('Shall I?'), call], 'turn')).toBe(false);
        expect(turnAsks([reply('Done.'), reply('Shall I?', { parentToolUseId: 'agent' })], 'turn')).toBe(false);
        expect(turnAsks([reply('Shall I?')], 'another')).toBe(false);
    });

    test('is one that offers a choice in a UI block, until the person made it', () => {
        const block = compileUiBlock('<Choices><Choice>Left</Choice><Choice>Right</Choice></Choices>', { id: 'block', final: true });
        const offered = reply('Two ways to go.', { ui: [block] });
        expect(block.nodes.map((node) => node.type)).toEqual(['Choices']);
        expect(turnAsks([offered], 'turn')).toBe(true);
        expect(turnAsks([{ ...offered, uiAnswers: { block: {} } } as unknown as ChatItem], 'turn')).toBe(false);
    });
});
