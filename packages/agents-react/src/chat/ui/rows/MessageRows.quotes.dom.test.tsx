import { afterEach, expect, test } from 'bun:test';
import type { ChatQuote, ChatUserItem } from '@adecore/agent-contracts';
import { act } from 'react';
import { registerItemJumper } from '../../timeline-scroll';
import { message, mountRows, unmountRows } from './user-row.fixture.test';

afterEach(unmountRows);

const TEXT = '> One\n\nyes\n\n> Run `this`\n\n---\n\nAnd more.';
const SOURCE = { kind: 'reply', itemId: 'reply' } as const;

const QUOTES: ChatQuote[] = [
    { from: 0, to: 5, answer: { from: 7, to: 10 }, source: SOURCE },
    { from: 12, to: 24 }
];

function quoted(quotes: ChatQuote[] | undefined, text = TEXT): ChatUserItem {
    return { ...message(text, []), quotes };
}

test('a message with quotes shows each question above its answer, and the rule between them nowhere', async () => {
    const row = await mountRows([quoted(QUOTES)]);
    const words = row.textContent!;

    expect(words).toContain('Run this');
    expect(words).not.toContain('>');
    expect(words).not.toContain('---');
    expect(row.querySelector('hr, blockquote')).toBeNull();
    expect(['One', 'yes', 'Run this', 'And more.'].map((part) => words.indexOf(part))).toEqual(
        ['One', 'yes', 'Run this', 'And more.'].map((part) => words.indexOf(part)).sort((first, second) => first - second)
    );
});

test('a click on a question goes to the reply it came from, and one without a source is no button', async () => {
    const jumps: string[] = [];
    const row = await mountRows([quoted(QUOTES)]);
    const stop = registerItemJumper('user-row/chat', (itemId) => jumps.push(itemId));
    const questions = [...row.querySelectorAll('button')].filter((button) => /One|Run/.test(button.textContent ?? ''));

    expect(questions.map((button) => button.textContent)).toEqual(['One']);
    await act(async () => questions[0]!.click());
    expect(jumps).toEqual(['reply']);
    stop();
});

test('a blockquote a person wrote without quotes stays the Markdown it is', async () => {
    const row = await mountRows([quoted(undefined)]);
    expect(row.querySelectorAll('blockquote')).toHaveLength(2);
});

test('a quote that lies past the text costs the message nothing', async () => {
    const row = await mountRows([quoted([{ from: 90, to: 99 }], 'Just text')]);
    expect(row.textContent).toContain('Just text');
});

function answered(answers: readonly string[]): ChatUserItem {
    const quotes: ChatQuote[] = [];
    let text = '';

    for (const answer of answers) {
        const from = text === '' ? 0 : text.length + 2;
        text += `${text === '' ? '' : '\n\n'}> One\n\n${answer}`;
        quotes.push({ from, to: from + 5, answer: { from: from + 7, to: from + 7 + answer.length }, source: SOURCE });
    }

    return quoted(quotes, text);
}

test('short answers to many questions stay unfolded, and a long answer folds', async () => {
    const short = await mountRows([answered(['yes', 'no', 'later', 'yes', 'no'])]);
    expect(short.textContent).not.toContain('Show all');
    await unmountRows();

    const long = await mountRows([answered(['yes', Array.from({ length: 9 }, () => 'more').join('\n')])]);
    expect(long.textContent).toContain('Show all');
});
