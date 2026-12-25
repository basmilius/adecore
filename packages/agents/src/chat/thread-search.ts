import type { ChatItem } from '@adecore/agent-contracts';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { readableAssistantText } from '../readable-text.ts';

/* One message of a thread that holds the query, cut to a line around the match. */
interface ThreadHit {
    itemId: string;
    author: 'person' | 'agent';
    snippet: string;
    /* Where the match sits in `snippet`, in UTF-16 units. */
    matchStart: number;
    matchLength: number;
    createdAt: number;
    turnId: string | null;
}

interface ThreadSearchOptions {
    limit: number;
}

const CONTEXT = 60;

/* Just the part of an mdast node read here. */
interface MarkdownNode {
    type: string;
    value?: string;
    alt?: string | null;
    children?: MarkdownNode[];
}

const markdown = () => unified().use(remarkParse).use(remarkGfm);
let parser: ReturnType<typeof markdown> | undefined;

// Nodes that stand inside a word or a sentence, so nothing separates their text from what is beside them.
const INLINE = new Set(['text', 'inlineCode', 'html', 'emphasis', 'strong', 'delete', 'link', 'linkReference', 'image', 'imageReference']);

// Models write `<br>` in table cells; every other tag is drawn as the characters they typed.
const LINE_BREAK_TAG = /^<\/?br\s*\/?>$/i;

function textOf(node: MarkdownNode): string {
    if (node.type === 'html' && LINE_BREAK_TAG.test(node.value?.trim() ?? '')) {
        return ' ';
    }

    const text = node.children?.map(textOf).join('') ?? node.value ?? node.alt ?? '';

    return INLINE.has(node.type) ? text : ` ${text} `;
}

function oneSpaced(text: string): string {
    return text.replace(/\s+/g, ' ');
}

/* A message as a person reads it: no Markdown marks and no link targets, every run of white space one space. */
function readText(source: string): string {
    parser ??= markdown();

    return oneSpaced(textOf(parser.parse(source) as MarkdownNode)).trim();
}

// What can stand between two letters of one drawn word: emphasis and code marks, a tag, a link's brackets and target.
const BETWEEN_LETTERS = /\]\([^()\s]*\)|\]\[[^\]]*\]|<\/?br\s*\/?>|[[*_~`\\]/gi;

// An entity is drawn as a character its source does not hold.
const ENTITY = /&#?\w+;/;

/*
 * Parsing costs about a millisecond per kilobyte, so only a message whose source holds every word of
 * the query is parsed. It may let through a message that does not match, and must never refuse one that does.
 */
function mayMatch(source: string, words: readonly string[]): boolean {
    if (ENTITY.test(source)) {
        return true;
    }

    const raw = source.toLowerCase();
    const joined = raw.replace(BETWEEN_LETTERS, '');

    return words.every((word) => raw.includes(word) || joined.includes(word));
}

// Moves a cut forward to the start of the next word, never past `limit`, so a snippet does not open on half a word.
function wordStart(text: string, from: number, limit: number): number {
    if (from === 0 || /\s/.test(text[from - 1]!) || /\s/.test(text[from]!)) {
        return from;
    }

    const space = text.slice(from, limit).search(/\s/);

    return space === -1 ? from : from + space + 1;
}

// Moves a cut back to the end of the previous word, never before `limit`.
function wordEnd(text: string, to: number, limit: number): number {
    if (to === text.length || /\s/.test(text[to - 1]!) || /\s/.test(text[to]!)) {
        return to;
    }

    const space = text.slice(limit, to).search(/\s\S*$/);

    return space === -1 ? to : limit + space;
}

function snippetOf(text: string, index: number, length: number): { snippet: string; matchStart: number; matchLength: number } {
    const from = wordStart(text, Math.max(0, index - CONTEXT), index);
    const to = wordEnd(text, Math.min(text.length, index + length + CONTEXT), index + length);
    const before = `${from > 0 ? '…' : ''}${text.slice(from, index)}`;
    const after = `${text.slice(index + length, to)}${to < text.length ? '…' : ''}`;

    return { snippet: `${before}${text.slice(index, index + length)}${after}`, matchStart: before.length, matchLength: length };
}

/*
 * The messages of a thread that hold `query`, newest first, one hit per message, matched against the
 * text as it reads once drawn. Only what a person and the agent said counts: what a subagent said
 * (`parentToolUseId`) is not part of the conversation.
 */
export function searchThreadItems(items: readonly ChatItem[], query: string, { limit }: ThreadSearchOptions): ThreadHit[] {
    if (query === '' || limit <= 0) {
        return [];
    }

    const pattern = new RegExp(oneSpaced(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const hits: ThreadHit[] = [];

    for (let i = items.length - 1; i >= 0 && hits.length < limit; i--) {
        const item = items[i]!;

        if (item.kind !== 'user' && item.kind !== 'assistant') {
            continue;
        }

        if (item.kind === 'assistant' && item.parentToolUseId) {
            continue;
        }

        const source = item.kind === 'assistant' ? readableAssistantText(item) : item.text;

        if (!mayMatch(source, words)) {
            continue;
        }

        const text = readText(source);
        const found = pattern.exec(text);

        if (found === null) {
            continue;
        }

        hits.push({
            itemId: item.id,
            author: item.kind === 'user' ? 'person' : 'agent',
            ...snippetOf(text, found.index, found[0].length),
            createdAt: item.createdAt,
            turnId: item.turnId
        });
    }

    return hits;
}
