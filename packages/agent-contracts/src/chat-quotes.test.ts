import { describe, expect, test } from 'bun:test';
import { messageLine, messageParts, standingQuotes } from './chat-quotes.ts';
import { ChatUserItemSchema, type ChatQuote } from './chat.ts';

const TEXT = 'First this.\n\n> Which name?\n> Or none?\n\nThe short one.\n\n---\n\nThanks.';
const QUOTE: ChatQuote = { from: 13, to: 37, answer: { from: 39, to: 53 } };

function shown(text: string, quotes: readonly ChatQuote[]) {
    return messageParts(text, quotes).map((part) => {
        if (part.kind === 'text') {
            return text.slice(part.from, part.to);
        }

        return { quote: part.text, answer: part.quote.answer && text.slice(part.quote.answer.from, part.quote.answer.to) };
    });
}

describe('messageParts', () => {
    test('reads the quotes and the text around them without the Markdown that keeps them apart', () => {
        expect(shown(TEXT, [QUOTE])).toEqual(['First this.', { quote: 'Which name?\nOr none?', answer: 'The short one.' }, 'Thanks.']);
    });

    test('takes no blockquote or rule for a quote that the message does not list', () => {
        expect(shown('> Mine\n\nA\n\n---\n\nB', [])).toEqual(['> Mine\n\nA\n\n---\n\nB']);
    });

    test('keeps a rule the person wrote after the break', () => {
        expect(shown('> Q\n\n---\n\n---\n\nB', [{ from: 0, to: 3 }])).toEqual([{ quote: 'Q', answer: undefined }, '---\n\nB']);
    });

    test('keeps the indent the text opens with', () => {
        expect(shown('\n    code', [])).toEqual(['    code']);
    });
});

describe('messageLine', () => {
    const text = '> One\n\n> Two\n\nyes';

    test('is the first answer, or the first question while none is answered', () => {
        const answered = { from: 7, to: 12, answer: { from: 14, to: 17 } };

        expect(messageLine(text, [{ from: 0, to: 5 }, answered])).toBe('yes');
        expect(messageLine(text, [{ from: 0, to: 5, answer: { from: 5, to: 6 } }])).toBe('One');
    });

    test('is the message itself without quotes', () => {
        expect(messageLine(text)).toBe(text);
    });
});

describe('standingQuotes', () => {
    test('drops a quote outside the text or over another one, and orders the rest', () => {
        const last = { from: 57, to: 60 };

        expect(standingQuotes(TEXT, [last, { from: 20, to: 41 }, { from: 60, to: 900 }, { from: 4, to: 4 }, QUOTE])).toEqual([QUOTE, last]);
    });

    test('drops an answer that does not stand under its quote, not the quote', () => {
        expect(standingQuotes(TEXT, [{ from: 13, to: 37, answer: { from: 0, to: 5 } }])).toEqual([{ from: 13, to: 37 }]);
    });
});

test('a source of a kind this version does not know leaves the message readable', () => {
    const item = { id: 'user-1', kind: 'user', createdAt: 1, turnId: null, text: '> Q', quotes: [{ from: 0, to: 3, source: { kind: 'file', path: 'a.md' } }] };

    expect(ChatUserItemSchema.parse(item).quotes).toEqual([{ from: 0, to: 3 }]);
});
