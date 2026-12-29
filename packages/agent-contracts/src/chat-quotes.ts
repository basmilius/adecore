import type { ChatQuote } from './chat.ts';

/*
 * How a message reads that quotes: `quotes` says which part of its text is a quote and which part
 * answers it, so no reader looks for a blockquote of its own. The text itself is whole Markdown, for a
 * reader that does not know the field: each quote a blockquote, its answer under it, and any other text
 * that follows a quote apart under `QUOTE_BREAK`.
 */
export const QUOTE_BREAK = '---';

/* A part of a message in reading order; the offsets are into its text and leave out the blank lines around the part. */
export type ChatMessagePart = { kind: 'text'; from: number; to: number } | { kind: 'quote'; quote: ChatQuote; text: string };

/* The quotes that stand in the text: in reading order, inside it and apart. An answer that does not stand under its quote is left out, not the quote. */
export function standingQuotes(text: string, quotes: readonly ChatQuote[]): ChatQuote[] {
    const ordered = quotes.filter((quote) => quote.from < quote.to && quote.to <= text.length).sort((first, second) => first.from - second.from);
    const standing: ChatQuote[] = [];

    for (const quote of ordered) {
        const end = standing.at(-1);

        if (end !== undefined && quote.from < (end.answer?.to ?? end.to)) {
            continue;
        }

        const { answer, ...plain } = quote;
        standing.push(answer !== undefined && answer.from >= quote.to && answer.from <= answer.to && answer.to <= text.length ? quote : plain);
    }

    return standing;
}

/* The words of a quote, without the markers its blockquote puts before each line. */
export function quotedText(text: string, quote: Pick<ChatQuote, 'from' | 'to'>): string {
    return text
        .slice(quote.from, quote.to)
        .split('\n')
        .map((line) => line.replace(/^> ?/, ''))
        .join('\n');
}

/* A message as its quotes and the person's other text around them; one text for a message that quotes nothing. */
export function messageParts(text: string, quotes: readonly ChatQuote[] = []): ChatMessagePart[] {
    const parts: ChatMessagePart[] = [];
    let cursor = 0;

    const addText = (end: number): void => {
        const gap = text.slice(cursor, end);
        // Only the first one is the break: a rule the person wrote themselves comes after it.
        const breaks = parts.length === 0 ? null : /^\s*---[ \t]*(?=\n|$)/.exec(gap);
        const own = breaks === null ? gap : gap.slice(breaks[0].length);

        if (own.trim() !== '') {
            const from = end - own.length + /^(?:[ \t]*\n)*/.exec(own)![0].length;
            parts.push({ kind: 'text', from, to: from + text.slice(from, end).trimEnd().length });
        }
    };

    for (const quote of standingQuotes(text, quotes)) {
        addText(quote.from);
        parts.push({ kind: 'quote', quote, text: quotedText(text, quote) });
        cursor = quote.answer?.to ?? quote.to;
    }

    addText(text.length);

    return parts;
}

/* A message for a place with room for one line: the first answer in one that quotes, or its first question while none is answered. */
export function messageLine(text: string, quotes?: readonly ChatQuote[]): string {
    const quoted = messageParts(text, quotes).filter((part) => part.kind === 'quote');
    const answers = quoted.map(({ quote: { answer } }) => (answer === undefined ? '' : text.slice(answer.from, answer.to).trim()));

    return answers.find((answer) => answer !== '') ?? quoted[0]?.text ?? text;
}
