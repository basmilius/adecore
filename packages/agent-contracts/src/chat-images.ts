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
const FENCE_END = /(`{3,}|~{3,})[ \t]*\r?$/y;
const LIST_MARKER = /(?:[-+*]|[0-9]{1,9}[.)])(?=[ \t]|\r?$)/y;
const HEADING = /#{1,6}(?:[ \t]|\r?$)/y;
// Three or more `*`, `-` or `_` on a line of their own: a break, which ends whatever stood before it.
const BREAK = /(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})\r?$/y;
// A line of `=` or of `-` alone right under a paragraph makes that paragraph a heading.
const UNDERLINE = /(?:=+|-+)[ \t]*\r?$/y;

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
 *   of the same character and at least its length, indented less than four columns past the list
 *   item the fence stands in. Inside a list item the code also ends at a line that is not blank and
 *   starts before the item's content. Backticks with another backtick further on their line open no
 *   fence: they are a code span of the paragraph.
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
 * - A line that opens a paragraph with `[name]: destination`, and an optional title in quotes or
 *   parentheses after it, defines `name` and is no text itself. The destination may stand alone on
 *   the next line. Several may follow each other, and one in a quote counts for the whole text.
 *   Names are compared without regard to case, with every run of white space as one space. A name
 *   spelled like a label (`Image #2`) defines nothing and its line is text: whether a label names a
 *   file may not depend on its number, which changes with the order the files are named in.
 * - Every other line is a paragraph, which runs until a blank line or a line that starts something
 *   else: a quote, a fence, a heading, a break of three or more `*`, `-` or `_`, a line of `=` or
 *   `-` alone (which makes the paragraph a heading), or a list item. Inside a paragraph a list
 *   marker opens an item only with something after it, and a numbered one only at 1.
 * - Within a paragraph a code span pairs two backtick runs of equal length, also across a line
 *   end. `[...]` right before `(destination)` is a link with everything between its brackets, and
 *   so is `[...]` right before `[name]` when that name is defined. A destination holds no white
 *   space and its parentheses in pairs, or stands between `<` and `>` on one line; a title in
 *   quotes or parentheses may follow it after white space.
 */
export function attachmentTokenRanges(text: string, counts: { images: number; files: number }): ChatAttachmentTokenRange[] {
    const images = counts.images >= 1 && text.includes('[Image #');
    const files = counts.files >= 1 && text.includes('[File #');

    if (!images && !files) {
        return [];
    }

    // The names come first: a link may stand before the line that defines it.
    const { paragraphs, defined } = blocks(text);
    const ranges: ChatAttachmentTokenRange[] = [];

    for (const [from, to] of paragraphs) {
        collect(text, from, to, counts, defined, ranges);
    }

    return ranges;
}

// The paragraphs of a text, each from its first character to the end of its last line, and the names its lines define for links.
function blocks(text: string): { paragraphs: Span[]; defined: Set<string> } {
    const paragraphs: Span[] = [];
    const defined = new Set<string>();
    const definitions = text.includes(']:');
    const lines = text.split('\n');
    // The column at which the content of each open list item starts, innermost last.
    const lists: number[] = [];
    let fence: string | null = null;
    // Where the content of the list item starts that the open fence stands in, zero outside a list.
    let fenceBase = 0;
    // What the line before leaves to carry on: nothing (the start, a blank line, code, a heading), a quote or a paragraph.
    let before: 'none' | 'quote' | 'text' = 'none';
    // The line before was a quoted line that defines a name, which the next quoted line may do too.
    let quotedDefinition = false;
    // The line before held a list marker and nothing after it: a blank line now ends that item, where it would leave any other open.
    let emptyItem = false;
    let paragraph: number | null = null;
    let offset = 0;

    const endParagraph = (end: number): void => {
        if (paragraph !== null && end > paragraph) {
            paragraphs.push([paragraph, end]);
        }

        paragraph = null;
    };

    // A block that starts before the content of an open list item is outside that item.
    const leaveLists = (column: number): void => {
        while (lists.length > 0 && lists.at(-1)! > column) {
            lists.pop();
        }
    };

    for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!;
        const start = offset;
        offset += line.length + 1;

        let { at, column } = indentation(line, 0, 0);
        const blank = at === line.length || line[at] === '\r';
        const wasQuotedDefinition = quotedDefinition;
        const wasEmptyItem = emptyItem;
        quotedDefinition = false;
        emptyItem = false;

        if (fence !== null) {
            if (blank || column >= fenceBase) {
                const marker = column < fenceBase + 4 ? matchAt(FENCE_END, line, at)?.trimEnd() : undefined;

                if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length) {
                    fence = null;
                }

                continue;
            }

            // The list item the fence stood in ended with this line, and its code with it.
            fence = null;
        }

        if (blank) {
            if (wasEmptyItem) {
                lists.pop();
            }

            endParagraph(start);
            before = 'none';
            continue;
        }

        if (before === 'none') {
            leaveLists(column);
        }

        // Right after a line that defined a name the paragraph has no text yet, so this line may define one too.
        const afterDefinition = before === 'text' && paragraph === start;

        const define = (from: number): boolean => {
            const definition = definitions ? definitionAt(line, from, lines[index + 1], lists.at(-1) ?? 0) : null;

            if (definition === null) {
                return false;
            }

            endParagraph(start);
            defined.add(definition.name);

            if (definition.lines === 2) {
                index++;
                offset += lines[index]!.length + 1;
            }

            // What follows carries on a paragraph that starts after the definition.
            paragraph = offset;
            before = 'text';

            return true;
        };

        if (column >= (lists.at(-1) ?? 0) + 4) {
            if (before === 'none') {
                endParagraph(start);
            } else if (afterDefinition) {
                define(at);
            }

            continue;
        }

        // The paragraph above this line is a heading, or the line is a break: either way nothing carries on past it.
        const underline = before === 'text' && !afterDefinition && column >= (lists.at(-1) ?? 0) && matchAt(UNDERLINE, line, at) !== null;

        if (underline || matchAt(BREAK, line, at) !== null) {
            endParagraph(start);

            if (!underline) {
                leaveLists(column);
            }

            before = 'none';
            continue;
        }

        let item = false;
        let code = false;

        for (let marker = matchAt(LIST_MARKER, line, at); marker !== null; marker = matchAt(LIST_MARKER, line, at)) {
            // Within a paragraph an item must hold something, and a numbered one must start at 1: anything else is the paragraph's own text.
            if (!item && before === 'text' && column >= (lists.at(-1) ?? 0) && !interrupts(line, at, marker)) {
                break;
            }

            leaveLists(column);

            const content = indentation(line, at + marker.length, column + marker.length);
            const width = content.column - column - marker.length;
            const empty = content.at === line.length || line[content.at] === '\r';

            item = true;
            code = !empty && width >= 5;
            lists.push(column + marker.length + (empty || code ? 1 : width));
            ({ at, column } = content);

            if (empty || code) {
                emptyItem = empty;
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
            leaveLists(column);

            if (definitions && (before !== 'quote' || wasQuotedDefinition)) {
                const definition = definitionAt(line, quoted(line, at), unquoted(lines[index + 1]), 0);

                if (definition !== null) {
                    defined.add(definition.name);
                    quotedDefinition = true;
                }
            }

            before = quoteCarries(line, at) ? 'quote' : 'none';
            continue;
        }

        const opening = matchAt(FENCE, line, at);

        // Backticks further on the line make it a code span of the paragraph, not a fence.
        if (opening !== null && (opening[0] === '~' || !line.includes('`', at + opening.length))) {
            endParagraph(start);
            leaveLists(column);
            fence = opening;
            fenceBase = lists.at(-1) ?? 0;
            before = 'none';
            continue;
        }

        const heading = matchAt(HEADING, line, at) !== null;

        if (heading) {
            leaveLists(column);
        }

        if (before === 'quote' && !item && !heading) {
            continue;
        }

        const opens = item || heading || before !== 'text' || afterDefinition;

        if (opens && !heading && define(at)) {
            continue;
        }

        if (opens) {
            endParagraph(start);
            paragraph = start;
        }

        if (heading) {
            endParagraph(offset - 1);
        }

        before = heading ? 'none' : 'text';
    }

    endParagraph(text.length);

    return { paragraphs, defined };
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
function collect(
    text: string,
    from: number,
    to: number,
    counts: { images: number; files: number },
    defined: ReadonlySet<string>,
    ranges: ChatAttachmentTokenRange[]
): void {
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
    const hidden = merged([...code, ...links(paragraph, code, defined)]);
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

// A name spelled like a label, as Markdown compares names.
const LABEL_NAME = /^(?:IMAGE|FILE) #[1-9][0-9]{0,2}$/;

// A name as two links must spell it to mean the same one: case and the kind of white space do not count.
function linkName(written: string): string {
    return written
        .replace(/[ \t\r\n]+/g, ' ')
        .trim()
        .toLowerCase()
        .toUpperCase();
}

// What a backslash can take the meaning from: the punctuation of ASCII. Before anything else it is a backslash and no more.
const ESCAPABLE = /[!-/:-@[-`{-~]/;

// Whether the backslash at `at` escapes the character after it, which is then no bracket, parenthesis or quote that ends anything.
function escapes(text: string, at: number): boolean {
    return text[at] === '\\' && at + 1 < text.length && ESCAPABLE.test(text[at + 1]!);
}

// The end of `[name]` that opens at `at`, or -1: a name holds no bracket that is not escaped, some text and at most 999 characters.
function nameEnd(text: string, at: number): number {
    if (text[at] !== '[') {
        return -1;
    }

    const limit = Math.min(text.length, at + 1001);

    for (let i = at + 1; i < limit; i++) {
        const character = text[i];

        if (escapes(text, i)) {
            i++;
        } else if (character === '[') {
            return -1;
        } else if (character === ']') {
            return text.slice(at + 1, i).trim() === '' ? -1 : i + 1;
        }
    }

    return -1;
}

// The end of a link's destination that starts at `at`, or -1: between angle brackets on one line, or up to white space with its parentheses in pairs.
function destinationEnd(text: string, at: number): number {
    if (text[at] === '<') {
        for (let i = at + 1; i < text.length; i++) {
            const character = text[i];

            if (escapes(text, i)) {
                i++;
            } else if (character === '>') {
                return i + 1;
            } else if (character === '<' || character === '\n' || character === '\r') {
                return -1;
            }
        }

        return -1;
    }

    let depth = 0;
    let i = at;

    for (; i < text.length; i++) {
        const character = text[i];

        if (character === ' ' || character === '\t' || character === '\n' || character === '\r') {
            break;
        }

        if (escapes(text, i)) {
            i++;
        } else if (character === '(') {
            depth++;

            // As deep as Markdown goes; past it no parser calls this a destination.
            if (depth > 32) {
                return -1;
            }
        } else if (character === ')') {
            if (depth === 0) {
                break;
            }

            depth--;
        }
    }

    return depth === 0 && i > at ? Math.min(i, text.length) : -1;
}

function pastWhiteSpace(text: string, at: number): number {
    while (text[at] === ' ' || text[at] === '\t' || text[at] === '\n' || text[at] === '\r') {
        at++;
    }

    return at;
}

/*
 * The end of `(destination "title")` that opens at `at`, or -1 for parentheses that make no link of
 * the brackets before them. Read in one walk: the white space, the destination and the title are each
 * passed once, so a long run of any of them without the closing parenthesis costs its length and no
 * more, however the three could be divided.
 */
function destinationClose(text: string, at: number): number {
    let i = pastWhiteSpace(text, at + 1);

    if (text[i] === ')') {
        return i + 1;
    }

    const destination = destinationEnd(text, i);

    if (destination < 0) {
        return -1;
    }

    i = pastWhiteSpace(text, destination);

    if (text[i] === ')') {
        return i + 1;
    }

    // A title stands apart from the destination.
    const title = i > destination ? titleEnd(text, i) : -1;

    if (title < 0) {
        return -1;
    }

    i = pastWhiteSpace(text, title);

    return text[i] === ')' ? i + 1 : -1;
}

// The end of a link's title that opens at `at`, or -1: between two quotes of one kind or between parentheses, up to the end of the text it is handed.
function titleEnd(line: string, at: number): number {
    const open = line[at];
    const close = open === '(' ? ')' : open;

    if (open !== '"' && open !== "'" && open !== '(') {
        return -1;
    }

    for (let i = at + 1; i < line.length; i++) {
        const character = line[i];

        if (escapes(line, i)) {
            i++;
        } else if (character === close) {
            return i + 1;
        } else if (character === '(' && open === '(') {
            return -1;
        }
    }

    return -1;
}

// Past the `>` of a quoted line and the list markers behind them, where what the line holds starts.
function quoted(line: string, at: number): number {
    for (;;) {
        while (line[at] === '>' || line[at] === ' ' || line[at] === '\t') {
            at++;
        }

        const marker = matchAt(LIST_MARKER, line, at);

        if (marker === null) {
            return at;
        }

        at += marker.length;
    }
}

// Whether the line after a quoted one can carry the quote on: only a paragraph does, not a heading, a fence, code or a `>` alone.
function quoteCarries(line: string, at: number): boolean {
    let from = at;

    for (;;) {
        const content = indentation(line, from + 1, 0);

        if (line[content.at] === '>' && content.column < 5) {
            from = content.at;
            continue;
        }

        const fence = matchAt(FENCE, line, content.at);

        return (
            content.at < line.length &&
            line[content.at] !== '\r' &&
            // One space belongs to the `>`; four more make code.
            content.column < 5 &&
            matchAt(HEADING, line, content.at) === null &&
            (fence === null || (fence[0] === '`' && line.includes('`', content.at + fence.length)))
        );
    }
}

// The line after a quoted one as the quote reads it: without its own `>` when it has one, and as it stands when it carries the quote on without.
function unquoted(line: string | undefined): string | undefined {
    if (line === undefined) {
        return undefined;
    }

    const { at, column } = indentation(line, 0, 0);

    return line[at] === '>' && column < 4 ? line.slice(quoted(line, at)) : line;
}

// Whether a list marker may open an item in the middle of a paragraph: one that holds something, and a number only when it is 1.
function interrupts(line: string, at: number, marker: string): boolean {
    const content = indentation(line, at + marker.length, 0).at;

    return content < line.length && line[content] !== '\r' && (marker.length === 1 || marker === '1.' || marker === '1)');
}

/*
 * Where the text of a line starts that carries on the paragraph before it, or -1 for a line that is
 * blank or starts a block of its own. `base` is where the content of the open list item starts: a
 * line four columns or more past it starts nothing, whatever it holds.
 */
function carriesOn(line: string, base: number): number {
    const { at, column } = indentation(line, 0, 0);

    if (at === line.length || line[at] === '\r') {
        return -1;
    }

    if (column >= base + 4) {
        return at;
    }

    const fence = matchAt(FENCE, line, at);
    const marker = matchAt(LIST_MARKER, line, at);

    return line[at] === '>' ||
        (fence !== null && (fence[0] === '~' || !line.includes('`', at + fence.length))) ||
        matchAt(HEADING, line, at) !== null ||
        matchAt(BREAK, line, at) !== null ||
        matchAt(UNDERLINE, line, at) !== null ||
        (marker !== null && interrupts(line, at, marker))
        ? -1
        : at;
}

function blankFrom(line: string, at: number): boolean {
    const end = indentation(line, at, 0).at;

    return end === line.length || line[end] === '\r';
}

/*
 * The name a line defines for links when it opens a paragraph with `[name]: destination` at `at`,
 * and how many lines that takes: the destination may stand alone on the line after it, when that
 * line carries the paragraph on. Null for a line that defines none, which is text.
 */
function definitionAt(line: string, at: number, next: string | undefined, base: number): { name: string; lines: 1 | 2 } | null {
    const colon = nameEnd(line, at);

    if (colon < 0 || line[colon] !== ':') {
        return null;
    }

    const name = linkName(line.slice(at + 1, colon - 1));

    // A label must mean the same whatever its number, and a number changes when another file is named first.
    if (LABEL_NAME.test(name)) {
        return null;
    }

    let rest = line;
    let from = indentation(line, colon + 1, 0).at;
    let taken: 1 | 2 = 1;

    if (from === line.length || line[from] === '\r') {
        from = next === undefined ? -1 : carriesOn(next, base);

        if (next === undefined || from < 0) {
            return null;
        }

        rest = next;
        taken = 2;
    }

    const destination = destinationEnd(rest, from);

    if (destination < 0) {
        return null;
    }

    if (blankFrom(rest, destination)) {
        return { name, lines: taken };
    }

    const title = indentation(rest, destination, 0).at;
    const end = title > destination ? titleEnd(rest, title) : -1;

    return end >= 0 && blankFrom(rest, end) ? { name, lines: taken } : null;
}

/*
 * The links of a paragraph, from the bracket that opens their text to the end of what makes them a
 * link: a destination in parentheses, or a name the text defines. Code binds first, and an escaped
 * bracket is text.
 */
function links(paragraph: string, code: readonly Span[], defined: ReadonlySet<string>): Span[] {
    if (!paragraph.includes(defined.size === 0 ? '](' : ']')) {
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

        if (escapes(paragraph, at)) {
            at++;
        } else if (character === '[') {
            open.push(at);
        } else if (character === ']' && open.length > 0) {
            const from = open.pop()!;
            const end = paragraph[at + 1] === '(' ? destinationClose(paragraph, at + 1) : -1;

            if (end >= 0) {
                spans.push([from, end]);
                continue;
            }

            const named = defined.size === 0 ? -1 : nameEnd(paragraph, at + 1);

            if (named >= 0 && defined.has(linkName(paragraph.slice(at + 2, named - 1)))) {
                spans.push([from, named]);
            }
        }
    }

    return spans;
}
