import { messageParts, QUOTE_BREAK, standingQuotes, type ChatQuote } from '@adecore/agent-contracts';
import type { ImageRef } from './image-refs';
import { withoutRanges } from './mentions';

/*
 * How a draft holds a quote: its words as they read, on lines of their own, and its answer from the
 * next line on. Both are marked ranges over the text, never a pattern the text is searched for. The
 * message that goes out holds the same quotes as Markdown (`quotesAsMarkdown`, `quotesAsDraft`).
 */
export interface DraftQuote extends ChatQuote {
    answer: { from: number; to: number };
}

/* The part of a draft that ranges are counted over. */
export interface DraftBody {
    text: string;
    imageRefs?: ImageRef[];
    quotes?: DraftQuote[];
}

/*
 * The text a selection in an answer quotes: its lines without trailing spaces or the blank lines
 * around them, and at most one blank line in a row. A selection of only whitespace quotes nothing.
 */
export function quoteOf(selected: string): string | null {
    const text = selected
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.replace(/\s+$/, ''))
        .join('\n')
        .replace(/^\n+|\n+$/g, '')
        .replace(/\n{3,}/g, '\n\n');

    return text.trim() === '' ? null : text;
}

/* The words of a question, with its code spans apart from the rest. */
export function questionWords(question: string): Array<{ text: string; code: boolean }> {
    return question
        .split(/(`[^`\n]+`)/)
        .map((part, index) => (index % 2 === 0 ? { text: part, code: false } : { text: part.slice(1, -1), code: true }))
        .filter(({ text }) => text !== '');
}

/* Quotes once the text under them changed; absent when there are none, as a draft and a message keep them. */
export function movedQuotes<Quote extends ChatQuote>(quotes: readonly Quote[] | undefined, at: (place: number) => number): { quotes?: Quote[] } {
    if (quotes === undefined || quotes.length === 0) {
        return {};
    }

    return {
        quotes: quotes.map((quote) => ({
            ...quote,
            from: at(quote.from),
            to: at(quote.to),
            ...(quote.answer === undefined ? {} : { answer: { from: at(quote.answer.from), to: at(quote.answer.to) } })
        }))
    };
}

/* The quotes that stand in a draft's text the way a draft holds them. The words of any other stay as text. */
export function validDraftQuotes(text: string, quotes: readonly ChatQuote[] = []): DraftQuote[] {
    const endsLine = (place: number): boolean => place === text.length || text[place] === '\n';

    return standingQuotes(text, quotes).filter(
        (quote): quote is DraftQuote =>
            quote.answer?.from === quote.to + 1 && text[quote.to] === '\n' && (quote.from === 0 || text[quote.from - 1] === '\n') && endsLine(quote.answer.to)
    );
}

export function isAnswered(text: string, quote: DraftQuote): boolean {
    return text.slice(quote.answer.from, quote.answer.to).trim() !== '';
}

/* Puts one body under another. White space at the end of the first goes, but never the empty line that waits for an answer. */
export function joinBodies(above: DraftBody, below: DraftBody): DraftBody {
    if (above.text.trim() === '') {
        return below;
    }

    if (below.text.trim() === '') {
        return above;
    }

    const last = above.quotes?.at(-1);
    const end = Math.max(above.text.trimEnd().length, last?.answer.from ?? 0);
    const apart = (last !== undefined && last.answer.to >= end) || below.quotes?.[0]?.from === 0;
    const head = above.text.slice(0, end) + (apart ? '\n' : '\n\n');
    const imageRefs = [
        ...(above.imageRefs ?? []),
        ...(below.imageRefs ?? []).map((ref) => ({ ...ref, from: ref.from + head.length, to: ref.to + head.length }))
    ];

    const quotes = [
        ...(movedQuotes(above.quotes, (place) => Math.min(place, end)).quotes ?? []),
        ...(movedQuotes(below.quotes, (place) => place + head.length).quotes ?? [])
    ];

    return {
        text: head + below.text,
        ...(imageRefs.length === 0 ? {} : { imageRefs }),
        ...(quotes.length === 0 ? {} : { quotes })
    };
}

/* What a selection adds to a draft: each point as a question with an empty line for its answer. */
export function pointsBody(points: readonly string[], itemId: string | null): DraftBody {
    const quotes: DraftQuote[] = [];
    let text = '';

    for (const point of points) {
        const from = text === '' ? 0 : text.length + 1;
        const to = from + point.length;
        text += `${text === '' ? '' : '\n'}${point}\n`;
        quotes.push({ from, to, answer: { from: to + 1, to: to + 1 }, ...(itemId === null ? {} : { source: { kind: 'reply', itemId } }) });
    }

    return { text, quotes };
}

/* One quote above a body that answers it in full, which is how a draft held a quote before `quotes`. */
export function quotedBody(quote: string, itemId: string | null, body: DraftBody): DraftBody {
    const question = pointsBody([quote], itemId);
    const by = question.text.length;
    const text = question.text + body.text;

    return {
        text,
        ...(body.imageRefs === undefined ? {} : { imageRefs: body.imageRefs.map((ref) => ({ ...ref, from: ref.from + by, to: ref.to + by })) }),
        quotes: question.quotes!.map((entry) => ({ ...entry, answer: { from: by, to: text.length } }))
    };
}

/* Where points go in a draft: under the answer or the line the caret is in, or on that line when it is empty. */
export function pointsPlace(text: string, quotes: readonly DraftQuote[], caret: number): { from: number; to: number; before: string } {
    const around = quotes.find((quote) => quote.from <= caret && caret <= quote.answer.to);

    if (around !== undefined) {
        return { from: around.answer.to, to: around.answer.to, before: '\n' };
    }

    const from = text.lastIndexOf('\n', caret - 1) + 1;
    const end = text.indexOf('\n', caret);
    const to = end < 0 ? text.length : end;

    return text.slice(from, to).trim() === '' ? { from, to, before: '' } : { from: to, to, before: '\n' };
}

/* Adds points at the caret, for a draft that has no editor on screen to do it in. */
export function withPoints(body: DraftBody, points: DraftBody, caret: number): DraftBody {
    const { from, to, before } = pointsPlace(body.text, body.quotes ?? [], caret);
    const start = from + before.length;
    const by = start + points.text.length - to;
    const moved = (place: number): number => (place >= to && place > from ? place + by : place);
    const quotes = (body.quotes ?? []).map((quote) => (quote.answer.to <= from ? quote : movedQuotes([quote], moved).quotes![0]!));

    return {
        text: body.text.slice(0, from) + before + points.text + body.text.slice(to),
        ...(body.imageRefs === undefined ? {} : { imageRefs: body.imageRefs.map((ref) => ({ ...ref, from: moved(ref.from), to: moved(ref.to) })) }),
        quotes: [...quotes, ...(movedQuotes(points.quotes, (place) => place + start).quotes ?? [])].sort((first, second) => first.from - second.from)
    };
}

// The blank lines a text opens with, which say nothing; the indentation of the first line that holds something is not among them.
const BLANK_LINES_BEFORE = /^(?:[ \t]*\r?\n)+/;

// A whole label, as a person or a pill wrote it. Half of one (`[Image #`, `[File #N]`) is plain text and leaves trimmed.
const LABEL = /\[(?:Image|File) #[1-9][0-9]{0,2}\]/;

/*
 * A text as it leaves, without the white space around it. One with a label in it keeps the
 * indentation of its first line where that means something: four columns are code, where a label is
 * text and names nothing, and a list marker counts the lines under it from where it stands. That is
 * how the draft was read when its files were numbered and put in order, so cut off, a label would
 * name another file, or one where it named none, to everyone who reads the message.
 */
export function trimmedAsRead(text: string, labeled = LABEL.test(text)): string {
    if (!labeled) {
        return text.trim();
    }

    const body = text.replace(BLANK_LINES_BEFORE, '').trimEnd();
    let column = 0;
    let at = 0;

    for (; at < body.length; at++) {
        if (body[at] === ' ') {
            column += 1;
        } else if (body[at] === '\t') {
            column += 4 - (column % 4);
        } else {
            break;
        }
    }

    return column >= 4 || /[-+*0-9]/.test(body.charAt(at)) ? body : body.trimStart();
}

/*
 * A draft with quotes as the Markdown everyone reads: a blockquote, a blank line, the answer, and a
 * rule before other text that follows a quote, or it would read as part of the answer. A question
 * without an answer is left out, unless the draft holds nothing else. `all` keeps every question, for
 * a copy.
 */
export function quotesAsMarkdown(
    { text, imageRefs = [], quotes = [] }: DraftBody,
    { all = false }: { all?: boolean } = {}
): Required<Omit<DraftBody, 'quotes'>> & { quotes: ChatQuote[] } {
    const keepsAll = all || withoutRanges(text, quotes).trim() === '';
    const refs: ImageRef[] = [];
    const placed: ChatQuote[] = [];
    let out = '';
    let cursor = 0;
    let afterQuote = false;

    /* Writes a part of the draft, its files along; where it stands, or null when it holds nothing. */
    const write = (from: number, to: number, before: string): { from: number; to: number } | null => {
        const inside = imageRefs.filter((ref) => ref.from >= from && ref.to <= to);
        const slice = text.slice(from, to);
        const own = trimmedAsRead(slice, inside.length > 0 || LABEL.test(slice));

        if (own === '') {
            return null;
        }

        out += out === '' ? '' : before;
        const by = out.length - (from + slice.trimEnd().length - own.length);
        refs.push(...inside.map((ref) => ({ ...ref, from: ref.from + by, to: ref.to + by })));
        out += own;

        return { from: out.length - own.length, to: out.length };
    };

    const writeText = (to: number): void => {
        if (write(cursor, to, afterQuote ? `\n\n${QUOTE_BREAK}\n\n` : '\n\n') !== null) {
            afterQuote = false;
        }
    };

    for (const quote of quotes) {
        writeText(quote.from);
        cursor = quote.answer.to;

        if (!keepsAll && !isAnswered(text, quote)) {
            continue;
        }

        out += out === '' ? '' : '\n\n';
        const from = out.length;

        out += text
            .slice(quote.from, quote.to)
            .split('\n')
            .map((line) => (line === '' ? '>' : `> ${line}`))
            .join('\n');

        const to = out.length;
        const answer = write(quote.answer.from, quote.answer.to, '\n\n');
        afterQuote = true;
        placed.push({ from, to, ...(answer === null ? {} : { answer }), ...(quote.source === undefined ? {} : { source: quote.source }) });
    }

    writeText(text.length);

    return { text: out, imageRefs: refs, quotes: placed };
}

/* The way back: the Markdown of a message with quotes as a draft holds it. */
export function quotesAsDraft({ text, imageRefs, quotes }: { text: string; imageRefs?: ImageRef[]; quotes?: ChatQuote[] }): DraftBody {
    if (quotes === undefined || quotes.length === 0) {
        return { text, ...(imageRefs === undefined ? {} : { imageRefs }) };
    }

    const refs: ImageRef[] = [];
    const placed: DraftQuote[] = [];
    let out = '';

    const write = (from: number, to: number): { from: number; to: number } => {
        const by = out.length - from;
        refs.push(...(imageRefs ?? []).filter((ref) => ref.from >= from && ref.to <= to).map((ref) => ({ ...ref, from: ref.from + by, to: ref.to + by })));
        out += text.slice(from, to);

        return { from: from + by, to: to + by };
    };

    for (const part of messageParts(text, quotes)) {
        out += out === '' ? '' : '\n';

        if (part.kind === 'text') {
            write(part.from, part.to);
            continue;
        }

        const from = out.length;
        out += `${part.text}\n`;
        const { source, answer = { from: 0, to: 0 } } = part.quote;
        placed.push({ from, to: from + part.text.length, answer: write(answer.from, answer.to), ...(source === undefined ? {} : { source }) });
    }

    return { text: out, ...(refs.length === 0 ? {} : { imageRefs: refs }), ...(placed.length === 0 ? {} : { quotes: placed }) };
}
