import { attachmentTokenRanges, type ChatAttachmentKind } from '@adecore/agent-contracts';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { chipText, linkedReferenceId, namedChipValue, tokenizeChips, tokenizeNamedReferences, type ChipSegment, type ReferenceToken } from '../mentions';
import type { HastElement, HastNode, HastParent } from './hast';
import { remarkChatGfm } from './remark-chat-gfm';
import { remarkHtmlAsText } from './remark-html-as-text';

export interface ChipOptions {
    mentions?: string[];
    skills?: string[];
    references?: readonly ReferenceToken[];
}

/* What `remarkSourceChips` leaves in the data of the file for `rehypeChips`. */
export interface ChipNotes {
    /** Every `#name` is drawn, so one that only Markdown made is none. */
    hasReferences?: boolean;
}

export interface NamedReferenceOptions {
    items: readonly ReferenceToken[];
    /* Ids a person pointed at with `#` in the thread. The last one wins over another of the same name. */
    referenced?: readonly string[];
}

function valueOf(segment: Exclude<ChipSegment, { kind: 'text' }>): string {
    if (segment.kind === 'mention') {
        return segment.path;
    }

    if (segment.kind === 'model') {
        return namedChipValue(segment.cli, segment.id, segment.account);
    }

    if (segment.kind === 'account') {
        return namedChipValue(segment.cli, segment.id);
    }

    return segment.kind === 'skill' ? segment.name : segment.id;
}

// What every named chip starts with, so a text without one skips the walk.
const NAMED_CHIP_HINT = /@(model|account):/;

// Dedicated tag so the renderer maps chips directly without wrapping every ordinary span.
export const CHIP_TAG = 'chat-chip';

// Inline code overrules a chip: `@a.ts` between backticks is code, not a mention.
const SKIPPED = new Set(['code', 'pre', CHIP_TAG]);

// A link already leads somewhere of its own.
const SKIPPED_IN_REPLIES = new Set(['code', 'pre', 'a', CHIP_TAG]);

// What every label of an attachment starts with, so a text node without one is passed over.
const LABEL_HINT = /\[(?:Image|File) #/;

interface MarkdownNode {
    type: string;
    value?: string;
    children?: MarkdownNode[];
    position?: { start: { offset?: number }; end: { offset?: number } };
    data?: { hName: string; hProperties: Record<string, string> };
    /* The name of a link by reference or of the line that defines it, as Markdown compares names. */
    identifier?: string;
}

// A name spelled like a label. No line defines one, so whether a label names a file never depends on its number.
const LABEL_NAME = /^(?:image|file) #[1-9][0-9]{0,2}$/i;
const BY_NAME = new Set(['linkReference', 'imageReference', 'definition']);

// Where a label is never a pill.
const NO_PILL = new Set(['blockquote', 'link', 'linkReference', 'image', 'imageReference', 'code', 'inlineCode', 'definition', 'html']);

/* A label a message draws as a pill: its kind and its number among the attachments of that kind. */
export interface MessagePill {
    kind: ChatAttachmentKind;
    n: number;
}

/*
 * Cuts every label that names a file of the message out of its text node as a chip, and returns
 * them in reading order. The tree decides: a label that Markdown put in a quote, code or a link
 * stays text.
 */
function markPills(tree: MarkdownNode, source: string, counts: { images: number; files: number }): MessagePill[] {
    const ranges = new Map(attachmentTokenRanges(source, counts).map((range) => [range.from, range]));
    const pills: MessagePill[] = [];

    const splitImages = (node: MarkdownNode): MarkdownNode[] => {
        // Markdown made a link, or nothing at all, of a name spelled like a label. No name like that is
        // defined, so these are plain characters, drawn as written with the label in them a pill.
        if (BY_NAME.has(node.type) && LABEL_NAME.test(node.identifier ?? '') && node.position?.start.offset !== undefined) {
            const written = splitImages({
                type: 'text',
                value: source.slice(node.position.start.offset, node.position.end.offset),
                position: node.position
            });

            return node.type === 'definition' ? [{ type: 'paragraph', children: written }] : written;
        }

        if (NO_PILL.has(node.type)) {
            return [node];
        }

        if (node.children !== undefined) {
            node.children = node.children.flatMap(splitImages);
        }

        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        const text = node.value;

        if (node.type !== 'text' || start === undefined || end === undefined || text === undefined || !LABEL_HINT.test(text)) {
            return [node];
        }

        // Entities and escapes can shorten the text before a label. Match the literal labels
        // in order, leaving the node alone if decoding introduced another one.
        const labels = /\[(?:Image|File) #\d+\]/g;
        const written = [...source.slice(start, end).matchAll(labels)];
        const shown = [...text.matchAll(labels)];

        if (written.length !== shown.length) {
            return [node];
        }

        const parts: MarkdownNode[] = [];
        let cursor = 0;

        for (const [index, match] of shown.entries()) {
            const original = written[index]!;
            const range = ranges.get(start + original.index);

            if (range === undefined || original[0] !== match[0]) {
                continue;
            }

            if (cursor < match.index) {
                parts.push({ type: 'text', value: text.slice(cursor, match.index) });
            }

            parts.push({
                type: 'text',
                value: match[0],
                data: { hName: CHIP_TAG, hProperties: { dataChip: range.kind, dataValue: String(range.n) } }
            });
            pills.push({ kind: range.kind, n: range.n });
            cursor = match.index + match[0].length;
        }

        if (cursor < text.length) {
            parts.push({ type: 'text', value: text.slice(cursor) });
        }

        return parts;
    };

    if (ranges.size > 0) {
        splitImages(tree);
    }

    return pills;
}

/*
 * Before remark-breaks drops source offsets. Every label that names a file of the message becomes
 * a chip: a picture as `data-chip="image"`, any other file as `data-chip="file"`.
 */
export function remarkImageChips({ imageCount, fileCount = 0 }: { imageCount: number; fileCount?: number }) {
    return (tree: MarkdownNode, file: { value: unknown }) => {
        markPills(tree, String(file.value), { images: imageCount, files: fileCount });
    };
}

/*
 * The labels a sent message draws as pills, in reading order, read as `MessageMarkdown` reads it.
 * A row asks before it draws the text, to number the attachments the text names.
 */
export function messagePills(text: string, counts: { images: number; files: number }): MessagePill[] {
    if (attachmentTokenRanges(text, counts).length === 0) {
        return [];
    }

    const tree = unified().use(remarkParse).use(remarkChatGfm).parse(text) as MarkdownNode;
    remarkHtmlAsText()(tree);

    return markPills(tree, text, counts);
}

/* A chip as an element: the renderer reads `data-chip` and `data-value` (a reference's id), the text keeps the sigil. */
function chipElement(segment: Exclude<ChipSegment, { kind: 'text' }>): HastElement {
    return {
        type: 'element',
        tagName: CHIP_TAG,
        properties: { dataChip: segment.kind, dataValue: valueOf(segment) },
        children: [{ type: 'text', value: chipText(segment) }]
    };
}

function textOf(node: HastParent | HastNode): string {
    if ('children' in node) {
        return node.children.map(textOf).join('');
    }

    return node.type === 'text' ? node.value : '';
}

function split(parent: HastParent, tokenize: (text: string) => ChipSegment[], skipped: ReadonlySet<string>): void {
    parent.children = parent.children.flatMap((child): HastNode[] => {
        if (child.type === 'text') {
            return tokenize(child.value).map((segment) => (segment.kind === 'text' ? { type: 'text', value: segment.text } : chipElement(segment)));
        }

        if (child.type === 'element' && !skipped.has(child.tagName)) {
            split(child, tokenize, skipped);
        }

        return [child];
    });
}

/* The `@path`, `$name` and `#name` tokens a person picked in the composer, and every model and account it spells, cut out of the text as chips. */
export function rehypeChips({ mentions = [], skills = [], references = [] }: ChipOptions = {}) {
    return (tree: HastParent, file: { data: object }) => {
        const names = (file.data as ChipNotes).hasReferences ? [] : references;

        if (mentions.length === 0 && skills.length === 0 && names.length === 0 && !NAMED_CHIP_HINT.test(textOf(tree))) {
            return;
        }

        split(tree, (text) => tokenizeChips(text, mentions, skills, names), SKIPPED);
    };
}

/*
 * Every `[Name](#id)` of a known id becomes a chip. One whose id is gone keeps its words alone, since
 * the link leads nowhere.
 */
function linkReferences(parent: HastParent, items: readonly ReferenceToken[]): void {
    parent.children = parent.children.flatMap((child): HastNode[] => {
        if (child.type !== 'element' || child.tagName === 'code' || child.tagName === 'pre') {
            return [child];
        }

        const { href, dataFootnoteRef, dataFootnoteBackref } = child.properties;
        const footnote = dataFootnoteRef !== undefined || dataFootnoteBackref !== undefined;
        const id = child.tagName === 'a' && !footnote && typeof href === 'string' ? linkedReferenceId(href) : null;

        if (id === null) {
            linkReferences(child, items);

            return [child];
        }

        const item = items.find((candidate) => candidate.id === id);

        return item === undefined ? child.children : [chipElement({ kind: 'reference', id, name: item.name })];
    });
}

/* The `[Name](#id)` and the `#Name` a reply writes for a view, node or chat, cut out of the text as chips. */
export function rehypeNamedReferences({ items, referenced = [] }: NamedReferenceOptions) {
    return (tree: HastParent) => {
        linkReferences(tree, items);

        if (items.length === 0) {
            return;
        }

        split(tree, (text) => (text.includes('#') ? tokenizeNamedReferences(text, items, referenced) : [{ kind: 'text', text }]), SKIPPED_IN_REPLIES);
    };
}
