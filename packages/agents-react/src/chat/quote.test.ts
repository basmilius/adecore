import { describe, expect, test } from 'bun:test';
import { messageParts, type ChatAttachmentUpload } from '@adecore/agent-contracts';
import { EMPTY_DRAFT, outgoingMessage, sentDraft, type ChatDraft } from './drafts';
import { uploadKey } from './image-refs';
import { joinBodies, pointsBody, quoteOf, withPoints, type DraftBody } from './quote';

describe('the text a selection quotes', () => {
    test('is nothing when only whitespace is selected', () => {
        expect(quoteOf('')).toBeNull();
        expect(quoteOf('  \n\t\n ')).toBeNull();
    });

    test('drops the blank lines around it and the spaces at the end of a line', () => {
        expect(quoteOf('\n\nThe cache is per machine.  \n\n')).toBe('The cache is per machine.');
        expect(quoteOf('first  \r\nsecond')).toBe('first\nsecond');
    });

    test('keeps one blank line between paragraphs, and the indent of a line', () => {
        expect(quoteOf('One.\n\n\n\nTwo.\n    code')).toBe('One.\n\nTwo.\n    code');
    });
});

/* A draft written as `?question` lines, each with its answer on the lines under it up to a `.` line that leaves it. */
function draftOf(...lines: string[]): ChatDraft {
    let body: DraftBody = { text: '' };

    for (const line of lines) {
        const point = line.startsWith('?') ? pointsBody([line.slice(1)], 'reply-1') : null;

        if (point === null) {
            const last = body.quotes?.at(-1);
            const free = line.startsWith('.');
            const text = free ? `${body.text}${body.text === '' ? '' : '\n'}${line.slice(1)}` : `${body.text}${line}`;

            body =
                free || last === undefined
                    ? { ...body, text }
                    : { ...body, text, quotes: [...body.quotes!.slice(0, -1), { ...last, answer: { ...last.answer, to: text.length } }] };
        } else {
            body = joinBodies(body, point);
        }
    }

    return { ...EMPTY_DRAFT, ...body };
}

function quotesOf(draft: ChatDraft): Array<[string, string]> {
    return (draft.quotes ?? []).map((quote) => [draft.text.slice(quote.from, quote.to), draft.text.slice(quote.answer.from, quote.answer.to)]);
}

describe('a draft with points as it leaves', () => {
    test('is a blockquote, a blank line and the answer per point, with other text apart', () => {
        const { text, quotes } = outgoingMessage(draftOf('.First.', '?One?', 'Yes.\nReally.', '?Two?', 'No.', '.Thanks.'));

        expect(text).toBe('First.\n\n> One?\n\nYes.\nReally.\n\n> Two?\n\nNo.\n\n---\n\nThanks.');
        expect(quotes?.map((quote) => text.slice(quote.from, quote.to))).toEqual(['> One?', '> Two?']);
        expect(quotes?.map((quote) => text.slice(quote.answer!.from, quote.answer!.to))).toEqual(['Yes.\nReally.', 'No.']);
        expect(quotes?.[0]?.source).toEqual({ kind: 'reply', itemId: 'reply-1' });
    });

    test('leaves out a point without an answer, also where text stands on both sides of it', () => {
        expect(outgoingMessage(draftOf('?One?', 'Yes.', '?Two?', '?Three?', 'No.')).text).toBe('> One?\n\nYes.\n\n> Three?\n\nNo.');
        expect(outgoingMessage(draftOf('.Before.', '?One?', '.After.')).text).toBe('Before.\n\nAfter.');
    });

    test('keeps the points when there is nothing else', () => {
        const { text, quotes } = outgoingMessage(draftOf('?One?', '?Two?', '  '));

        expect(text).toBe('> One?\n\n> Two?');
        expect(quotes?.every((quote) => quote.answer === undefined)).toBe(true);
    });

    test('names a file in an answer by its label and keeps the ranges over the text it leaves as', () => {
        const [first, second]: ChatAttachmentUpload[] = [
            { name: 'a.png', mime: 'image/png', data: 'AAAA' },
            { name: 'b.png', mime: 'image/png', data: 'AAAA' }
        ];
        const draft = draftOf('?One?', 'see [image]', '?Two?', '[Image #1] typed');
        const { text, quotes, attachments } = outgoingMessage({
            ...draft,
            attachments: [first!, second!],
            imageRefs: [{ from: 9, to: 16, key: uploadKey(second!) }]
        });

        expect(text).toBe('> One?\n\nsee [Image #1]\n\n> Two?\n\n\\[Image #1] typed');
        expect(attachments).toEqual([second!, first!]);
        expect(quotes?.map((quote) => text.slice(quote.answer!.from, quote.answer!.to))).toEqual(['see [Image #1]', '\\[Image #1] typed']);
    });
});

describe('a message with quotes as a draft again', () => {
    test('is the draft it was, text and pills included', () => {
        const shot = { name: 'a.png', mime: 'image/png', data: 'AAAA' };
        const written = draftOf('.First.', '?One?', 'see [image]', '?Two\nlines?', 'No.\n\nReally.', '.Thanks.');
        const draft = { ...written, attachments: [shot], imageRefs: [{ from: 16, to: 23, key: uploadKey(shot) }] };
        const sent = outgoingMessage(draft);

        expect(sentDraft(sent, sent.attachments)).toEqual(draft);
    });

    test('reads the line ends of another machine as its own', () => {
        const text = '> One?\r\n\r\nYes.\r\nReally.\r\n\r\n> Two?';
        const quotes = [
            { from: 0, to: 6, answer: { from: 10, to: 23 } },
            { from: 27, to: 33 }
        ];
        const draft = sentDraft({ text, quotes }, []);

        expect(quotesOf(draft)).toEqual([
            ['One?', 'Yes.\nReally.'],
            ['Two?', '']
        ]);
    });

    test('takes a blockquote and a rule the message does not list for text', () => {
        expect(sentDraft({ text: '> Mine\n\nA\n\n---\n\nB' }, [])).toMatchObject({ text: '> Mine\n\nA\n\n---\n\nB' });
    });
});

describe('points added to a draft', () => {
    const points = pointsBody(['A?', 'B?'], null);

    function placed(body: DraftBody, caret: number): string {
        const next = withPoints(body, points, caret);

        for (const [question] of quotesOf({ ...EMPTY_DRAFT, ...next })) {
            expect(['One?', 'A?', 'B?']).toContain(question);
        }

        return next.text;
    }

    test('go under the line or the answer the caret is in, or on an empty line', () => {
        expect(placed({ text: '' }, 0)).toBe('A?\n\nB?\n');
        expect(placed({ text: 'first\nlast' }, 2)).toBe('first\nA?\n\nB?\n\nlast');
        expect(placed({ text: 'first\n\nlast' }, 6)).toBe('first\nA?\n\nB?\n\nlast');
        expect(placed(draftOf('?One?', 'a\nb', '.last'), 6)).toBe('One?\na\nb\nA?\n\nB?\n\nlast');
    });
});

test('a message is read part by part, the question without its markers', () => {
    const { text, quotes } = outgoingMessage(draftOf('?Two\nlines?', 'No.', '.Thanks.'));

    expect(messageParts(text, quotes).map((part) => (part.kind === 'quote' ? part.text : text.slice(part.from, part.to)))).toEqual(['Two\nlines?', 'Thanks.']);
});
