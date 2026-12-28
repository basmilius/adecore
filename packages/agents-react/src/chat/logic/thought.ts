import { stripMarkdown } from './timeline-copy';

// A line that is nothing but bold, the way a model titles a stretch of its reasoning.
const HEADING_LINE = /^[ \t]*\*\*([^*\n]+?)\*\*[ \t]*$/;
const LIST_MARKER = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm;
// A sentence ends on a stop with white space after it, so `a.ts` and `1.5` stay whole.
const SENTENCE_END = /[.!?]["'”’)\]]*(?=\s)/;
const PARAGRAPH_END = /\n[ \t]*\n/;

function flattenThought(text: string): string {
    return stripMarkdown(text.replace(LIST_MARKER, '')).replace(/\s+/g, ' ').trim();
}

function headingOf(line: string): string | null {
    return HEADING_LINE.exec(line)?.[1] ?? null;
}

/* Whether a cut leaves a mark open, which would show in the title and break the rest. */
function cutsMark(text: string): boolean {
    return ['**', '`'].some((mark) => text.split(mark).length % 2 === 0);
}

/*
 * A finished thought as the line it folds to and what opening that line adds: the heading it opens
 * with or its first sentence, and the rest as Markdown. A thought of one sentence has nothing more to open.
 */
export function splitThought(text: string): { title: string; body: string } {
    const words = text.trim();
    const line = words.split('\n', 1)[0]!;
    const heading = headingOf(line);

    if (heading !== null) {
        return { title: flattenThought(heading), body: words.slice(line.length).trim() };
    }

    const sentence = SENTENCE_END.exec(words);
    const paragraph = PARAGRAPH_END.exec(words);
    const end = Math.min(sentence === null ? words.length : sentence.index + sentence[0].length, paragraph?.index ?? words.length);
    const lead = words.slice(0, end);

    return { title: flattenThought(lead).replaceAll('**', ''), body: cutsMark(lead) ? words : words.slice(end).trim() };
}

/*
 * What the model is thinking about now, in a line: the heading of the last stretch it titled, which
 * is the one it is on, or the first sentence of a thought that titles nothing.
 */
export function thoughtLine(text: string): string {
    const headings = text
        .split('\n')
        .map(headingOf)
        .filter((heading): heading is string => heading !== null);

    const last = headings.at(-1);

    if (last !== undefined) {
        return flattenThought(last);
    }

    const flat = flattenThought(text);
    const end = SENTENCE_END.exec(flat);

    return end === null ? flat : flat.slice(0, end.index + end[0].length);
}
