import { attachmentTokenRanges, type ChatAttachmentTokenRange } from '@adecore/agent-contracts';
import type { SyntaxNodeRef, Tree } from '@lezer/common';
import { parser, Strikethrough, Table } from '@lezer/markdown';

/* The composer's Markdown grammar: the editor draws its text with it, and a draft's labels are read with it. */
export const composerMarkdown = parser.configure([Strikethrough, Table]);

export interface CodeRange {
    from: number;
    to: number;
    kind: 'inline' | 'fence';
}

/* The code spans and fenced blocks of a text in the composer's grammar, between `from` and `to`. */
export function codeRangesIn(tree: Tree, from = 0, to = tree.length): CodeRange[] {
    const found: CodeRange[] = [];

    tree.iterate({
        from,
        to,
        enter: (node) => {
            if (node.name === 'InlineCode' || node.name === 'FencedCode') {
                found.push({ from: node.from, to: node.to, kind: node.name === 'InlineCode' ? 'inline' : 'fence' });

                return false;
            }

            return undefined;
        }
    });

    return found;
}

/* The lines of a text that Markdown reads as code for their indent, where the composer does draw chips. */
export function indentedCodeIn(text: string): Array<{ from: number; to: number }> {
    const found: Array<{ from: number; to: number }> = [];

    composerMarkdown.parse(text).iterate({
        enter: (node) => {
            if (node.name === 'CodeBlock') {
                found.push({ from: node.from, to: node.to });
            }
        }
    });

    return found;
}

// Where Markdown draws no label as a pill. A link and a picture join these only once their name is known (`isLink`).
const NO_PILL = new Set(['Blockquote', 'InlineCode', 'FencedCode', 'CodeBlock', 'Autolink', 'URL']);

// A name spelled like a label. No line defines one, so whether a label names a file never depends on its number.
const LABEL_NAME = /^(?:image|file) #[1-9][0-9]{0,2}$/;

// How Markdown compares the names of links: without regard to case, every run of white space as one space.
function normalized(name: string): string {
    return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/* The name a definition gives, or null for one spelled like a label, which defines nothing. */
function definedName(text: string, node: SyntaxNodeRef): string | null {
    const label = node.node.getChild('LinkLabel');
    const name = label === null ? '' : normalized(text.slice(label.from + 1, label.to - 1));

    return name === '' || LABEL_NAME.test(name) ? null : name;
}

/*
 * Whether a `Link` or `Image` node is one: always with a destination, and by reference only when the
 * text defines its name. The grammar makes a node of `[name]` whether or not anything defines it.
 */
function isLink(text: string, node: SyntaxNodeRef, defined: ReadonlySet<string>): boolean {
    const marks = node.node.getChildren('LinkMark');

    if (marks.some((mark) => text[mark.from] === '(')) {
        return true;
    }

    const label = node.node.getChild('LinkLabel');
    const [open, close] = marks;

    if (label !== null && label.to - label.from > 2) {
        return defined.has(normalized(text.slice(label.from + 1, label.to - 1)));
    }

    return open !== undefined && close !== undefined && defined.has(normalized(text.slice(open.to, close.from)));
}

// Every label, whatever its number, which is as many as the text can hold.
const ANY_LABEL = { images: Number.MAX_SAFE_INTEGER, files: Number.MAX_SAFE_INTEGER };

/*
 * The text with the brackets of each label as braces, unless a destination or a name follows it.
 * The grammar makes a link of `[Image #1]` whether or not a line defines that name, and then takes
 * `[see [Image #1]](a)` for no link, as a link holds no other. No line defines a name like a label,
 * so Markdown reads it as text, and braces keep the length and the place of everything around it.
 */
function unbracketed(text: string): string {
    let out = '';
    let cursor = 0;

    for (const range of attachmentTokenRanges(text, ANY_LABEL)) {
        if (text[range.to] === '(' || text[range.to] === '[') {
            continue;
        }

        out += `${text.slice(cursor, range.from)}{${text.slice(range.from + 1, range.to - 1)}}`;
        cursor = range.to;
    }

    return out + text.slice(cursor);
}

/*
 * The labels of a text that the composer draws as pills: every label `attachmentTokenRanges` finds
 * that stands outside code, a quote and a link, as the composer's own grammar reads the text.
 */
export function labelPills(text: string, counts: { images: number; files: number }): ChatAttachmentTokenRange[] {
    const ranges = attachmentTokenRanges(text, counts);

    if (ranges.length === 0) {
        return [];
    }

    const tree = composerMarkdown.parse(unbracketed(text));
    const defined = new Set<string>();
    const blocked: Array<{ from: number; to: number }> = [];

    // The names come first: a link may stand before the line that defines it, and one in a quote counts for the whole text.
    tree.iterate({
        enter: (node) => {
            if (node.name !== 'LinkReference') {
                return undefined;
            }

            const name = definedName(text, node);

            if (name !== null) {
                defined.add(name);
            }

            return false;
        }
    });

    tree.iterate({
        enter: (node) => {
            const block =
                NO_PILL.has(node.name) ||
                (node.name === 'LinkReference' && definedName(text, node) !== null) ||
                ((node.name === 'Link' || node.name === 'Image') && isLink(text, node, defined));

            if (block) {
                blocked.push({ from: node.from, to: node.to });

                return false;
            }

            return undefined;
        }
    });

    // Both lists are in reading order and the spans never overlap, so one pass over each will do.
    let next = 0;

    return ranges.filter((range) => {
        while (next < blocked.length && blocked[next]!.to <= range.from) {
            next++;
        }

        return next === blocked.length || blocked[next]!.from >= range.to;
    });
}
