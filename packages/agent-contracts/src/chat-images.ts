// A person can name a file they attached at its place in the sentence. On the wire that place is a
// readable label in the text: `[Image #N]` for a picture, where N counts the images among the
// message's attachments in their order, and `[File #N]` for any other file, where N counts the
// attachments that are no image. No field carries the link, so a machine or client that does not
// know a label still reads a plain sentence and the files as before.

// What a label names: a picture, or any attachment that is none.
export type ChatAttachmentKind = 'image' | 'file';

export interface ChatImageTokenRange {
    // UTF-16 offsets into the text, `to` exclusive.
    from: number;
    to: number;
    // 1-based, among the attachments of the message that are of the label's kind.
    n: number;
}

export interface ChatAttachmentTokenRange extends ChatImageTokenRange {
    kind: ChatAttachmentKind;
}

// Generous enough for any message the limits allow, small enough that a stray long number stays text.
const TOKEN = /\[(Image|File) #([1-9][0-9]{0,2})\]/g;
const FENCE = /(`{3,}|~{3,})/y;
const FENCE_END = /^[ \t]*(`{3,}|~{3,})[ \t]*\r?$/;
const LIST_MARKER = /(?:[-+*]|[0-9]{1,9}[.)])(?=[ \t]|\r?$)/y;
const HEADING = /#{1,6}(?:[ \t]|\r?$)/y;
// What a quoted line holds after its markers: text a next line can carry on, or a heading or fence that no line carries on.
const QUOTED_TEXT = /[> \t]*(?!#{1,6}(?:[ \t]|\r?$)|`{3,}|~{3,})[^> \t\r]/y;
// What makes the brackets before it a link: a destination without spaces or between angle brackets, and a title in quotes.
const LINK_TAIL = /\(\s*(?:<[^<>\n]*>|[^\s()<][^\s()]*(?:\([^\s()]*\)[^\s()]*)*)?(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/y;

export function imageToken(n: number): string {
    return `[Image #${n}]`;
}

export function fileToken(n: number): string {
    return `[File #${n}]`;
}

// What a client draws as a picture and counts for the label: HEIC and SVG count too, even where a
// provider cannot take them as an image block.
export function isChatImage({ mime }: { mime: string }): boolean {
    return mime.trim().toLowerCase().startsWith('image/');
}

// The images of a message in the order the label counts them.
export function numberedImages<T extends { mime: string }>(attachments: readonly T[]): T[] {
    return attachments.filter(isChatImage);
}

// The attachments that are no image, in the order the file label counts them. Every type counts,
// also one the client has no icon for and one without a known type.
export function numberedFiles<T extends { mime: string }>(attachments: readonly T[]): T[] {
    return attachments.filter((attachment) => !isChatImage(attachment));
}

// Every whole label that names one of `imageCount` images and stands where a reader draws text.
// Anything else, a number too high or a label inside a code block, stays text.
export function imageTokenRanges(text: string, imageCount: number): ChatImageTokenRange[] {
    return attachmentTokenRanges(text, { images: imageCount, files: 0 }).map(({ from, to, n }) => ({ from, to, n }));
}

/*
 * The labels of both kinds in reading order, each under the same rule: a whole label whose number
 * names one of the attachments of its kind, at a place where Markdown draws plain text. The two
 * kinds count apart, so `[Image #1]` and `[File #1]` can stand in one message.
 *
 * A label stays text in code, in a quote and in a link. The text is read line by line, as Markdown
 * reads its blocks:
 *
 * - A fence of three or more backticks or tildes opens code, until a line that holds only a fence
 *   of the same character and at least its length. Backticks with another backtick further on
 *   their line open no fence: they are a code span of the paragraph.
 * - A blank line ends a paragraph, a quote and a run of indented code.
 * - A line indented four columns or more past its list item (a tab runs to the next multiple of
 *   four) starts no block. After a blank line, code or a heading it is indented code. Otherwise it
 *   carries on the paragraph or the quote before it.
 * - A list marker (`-`, `+`, `*`, or up to nine digits and `.` or `)`, each followed by a space)
 *   opens an item whose content starts after it. What follows the marker is read as a line of its
 *   own: another marker, a quote, a fence, or code when five or more columns follow the marker.
 * - A line whose first character after its markers is `>` is a quote. The line right after it
 *   carries the quote on unless it is blank or starts a list item, a fence or a heading, as
 *   Markdown draws that line inside the quote too.
 * - Every other line is a paragraph, which runs until a line that is none of its own: within it a
 *   code span pairs two backtick runs of equal length, also across a line end, and `[...]` right
 *   before `(destination)` is a link with everything between its brackets.
 */
export function attachmentTokenRanges(text: string, counts: { images: number; files: number }): ChatAttachmentTokenRange[] {
    const images = counts.images >= 1 && text.includes('[Image #');
    const files = counts.files >= 1 && text.includes('[File #');

    if (!images && !files) {
        return [];
    }

    const ranges: ChatAttachmentTokenRange[] = [];
    // The column at which the content of each open list item starts, innermost last.
    const lists: number[] = [];
    let fence: string | null = null;
    // What the line before leaves to carry on: nothing (the start, a blank line, code, a heading), a quote or a paragraph.
    let before: 'none' | 'quote' | 'text' = 'none';
    let paragraph: number | null = null;
    let offset = 0;

    const endParagraph = (end: number): void => {
        if (paragraph !== null) {
            collect(text, paragraph, end, counts, ranges);
            paragraph = null;
        }
    };

    for (const line of text.split('\n')) {
        const start = offset;
        offset += line.length + 1;

        if (fence !== null) {
            const marker = FENCE_END.exec(line)?.[1];

            if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) {
                fence = null;
            }

            continue;
        }

        let { at, column } = indentation(line, 0, 0);

        if (at === line.length || line[at] === '\r') {
            endParagraph(start);
            before = 'none';
            continue;
        }

        if (before === 'none') {
            while (lists.length > 0 && lists.at(-1)! > column) {
                lists.pop();
            }
        }

        if (column >= (lists.at(-1) ?? 0) + 4) {
            if (before === 'none') {
                endParagraph(start);
            }

            continue;
        }

        let item = false;
        let code = false;

        for (let marker = matchAt(LIST_MARKER, line, at); marker !== null; marker = matchAt(LIST_MARKER, line, at)) {
            while (lists.length > 0 && lists.at(-1)! > column) {
                lists.pop();
            }

            const content = indentation(line, at + marker.length, column + marker.length);
            const width = content.column - column - marker.length;
            const empty = content.at === line.length || line[content.at] === '\r';

            item = true;
            code = !empty && width >= 5;
            lists.push(column + marker.length + (empty || code ? 1 : width));
            ({ at, column } = content);

            if (empty || code) {
                break;
            }
        }

        if (code || at === line.length || line[at] === '\r') {
            endParagraph(start);
            before = 'none';
            continue;
        }

        if (line[at] === '>') {
            endParagraph(start);
            before = matchAt(QUOTED_TEXT, line, at) === null ? 'none' : 'quote';
            continue;
        }

        const opening = matchAt(FENCE, line, at);

        // Backticks further on the line make it a code span of the paragraph, not a fence.
        if (opening !== null && (opening[0] === '~' || !line.includes('`', at + opening.length))) {
            endParagraph(start);
            fence = opening;
            before = 'none';
            continue;
        }

        const heading = matchAt(HEADING, line, at) !== null;

        if (before === 'quote' && !item && !heading) {
            continue;
        }

        if (item || heading || before !== 'text') {
            endParagraph(start);
            paragraph = start;
        }

        if (heading) {
            endParagraph(offset - 1);
        }

        before = heading ? 'none' : 'text';
    }

    endParagraph(text.length);

    return ranges;
}

// The first mention of each item in reading order, then the ones the text never names: the order in
// which a draft hands its attachments to the wire. Pictures and files go through it as one list, so
// within each kind the label's number is the place in that list.
export function mentionOrder<T>(mentioned: readonly T[], all: readonly T[]): T[] {
    const order: T[] = [];

    for (const item of mentioned) {
        if (all.includes(item) && !order.includes(item)) {
            order.push(item);
        }
    }

    for (const item of all) {
        if (!order.includes(item)) {
            order.push(item);
        }
    }

    return order;
}

function matchAt(pattern: RegExp, line: string, at: number): string | null {
    pattern.lastIndex = at;

    return pattern.exec(line)?.[0] ?? null;
}

// Past the spaces and tabs from `at`, which stands at `column`: a tab runs to the next multiple of four.
function indentation(line: string, at: number, column: number): { at: number; column: number } {
    for (; at < line.length; at++) {
        if (line[at] === ' ') {
            column += 1;
        } else if (line[at] === '\t') {
            column += 4 - (column % 4);
        } else {
            break;
        }
    }

    return { at, column };
}

// The labels of one paragraph that stand outside its code spans and links.
function collect(text: string, from: number, to: number, counts: { images: number; files: number }, ranges: ChatAttachmentTokenRange[]): void {
    const paragraph = text.slice(from, to);
    const found: ChatAttachmentTokenRange[] = [];

    for (const match of paragraph.matchAll(TOKEN)) {
        const kind: ChatAttachmentKind = match[1] === 'Image' ? 'image' : 'file';
        const n = Number(match[2]);

        if (n <= (kind === 'image' ? counts.images : counts.files)) {
            found.push({ from: match.index, to: match.index + match[0].length, n, kind });
        }
    }

    if (found.length === 0) {
        return;
    }

    const code = codeSpans(paragraph);
    const hidden = merged([...code, ...links(paragraph, code)]);
    let next = 0;

    // Labels and hidden stretches both run in reading order, so one index walks the stretches once.
    for (const label of found) {
        while (next < hidden.length && hidden[next]![1] <= label.from) {
            next++;
        }

        if (next === hidden.length || hidden[next]![0] >= label.to) {
            ranges.push({ from: from + label.from, to: from + label.to, n: label.n, kind: label.kind });
        }
    }
}

type Span = [from: number, to: number];

function merged(spans: Span[]): Span[] {
    const out: Span[] = [];

    for (const span of spans.sort((a, b) => a[0] - b[0])) {
        const last = out.at(-1);

        if (last !== undefined && span[0] < last[1]) {
            last[1] = Math.max(last[1], span[1]);
        } else {
            out.push([span[0], span[1]]);
        }
    }

    return out;
}

// Code spans of a paragraph, as Markdown pairs backtick runs of equal length, also across a line end. An unpaired run is text.
function codeSpans(paragraph: string): Span[] {
    const runs: Span[] = [];

    for (let at = paragraph.indexOf('`'); at >= 0;) {
        let end = at + 1;

        while (paragraph[end] === '`') {
            end++;
        }

        runs.push([at, end]);
        at = paragraph.indexOf('`', end);
    }

    // The next run of the same length for each run, found in one pass from the end.
    const closer = new Array<number | undefined>(runs.length);
    const seen = new Map<number, number>();

    for (let i = runs.length - 1; i >= 0; i--) {
        const length = runs[i]![1] - runs[i]![0];

        closer[i] = seen.get(length);
        seen.set(length, i);
    }

    const spans: Span[] = [];

    for (let i = 0; i < runs.length;) {
        const close = closer[i];

        if (close === undefined) {
            i++;
            continue;
        }

        spans.push([runs[i]![0], runs[close]![1]]);
        i = close + 1;
    }

    return spans;
}

// The links of a paragraph, from the bracket that opens their text to the end of their destination. Code binds first, and an escaped bracket is text.
function links(paragraph: string, code: readonly Span[]): Span[] {
    if (!paragraph.includes('](')) {
        return [];
    }

    const spans: Span[] = [];
    const open: number[] = [];
    let next = 0;

    for (let at = 0; at < paragraph.length; at++) {
        while (next < code.length && code[next]![1] <= at) {
            next++;
        }

        if (next < code.length && code[next]![0] <= at) {
            at = code[next]![1] - 1;
            continue;
        }

        const character = paragraph[at];

        if (character === '\\') {
            at++;
        } else if (character === '[') {
            open.push(at);
        } else if (character === ']' && open.length > 0) {
            const from = open.pop()!;
            const tail = paragraph[at + 1] === '(' ? matchAt(LINK_TAIL, paragraph, at + 1) : null;

            if (tail !== null) {
                spans.push([from, at + 1 + tail.length]);
            }
        }
    }

    return spans;
}
