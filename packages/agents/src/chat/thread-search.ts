import type { ChatItem } from '@adecore/agent-contracts';
import { escapeRegExp } from '@adecore/utils/text';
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

// One tilde is a tilde, as in the thread: "20~30 s" means about.
const markdown = () => unified().use(remarkParse).use(remarkGfm, { singleTilde: false });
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
export function readText(source: string): string {
    parser ??= markdown();

    return oneSpaced(textOf(parser.parse(source) as MarkdownNode)).trim();
}

// An address, with its scheme or as a domain with a path: a person who searches for one may know it from a link's target.
const ADDRESS = /^(?:[a-z][a-z\d+.-]*:\/\/|(?:[\w-]+\.)+[\w-]+\/)\S*$/i;

// What Markdown takes out of a path or a name that was typed without backticks, such as `__init__`.
const MARKS = /[*_\\]/;

/*
 * The first text that holds the query: the message as it reads, or its source for a query (`typed`) whose
 * characters drawing takes away. Any other hit in the source would be on words nobody sees.
 */
function matchIn(source: string, pattern: RegExp, typed: boolean): RegExpExecArray | null {
    return pattern.exec(readText(source)) ?? (typed ? pattern.exec(oneSpaced(source).trim()) : null);
}

// Where a link goes, from the bracket that closes its text: a target of its own, or the label of one defined elsewhere.
const LINK_TARGET =
    /\]\(\s*(?:<(?:\\.|[^<>\\\n])*>|(?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))*\))*)(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?\s*\)|\]\[(?:\\.|[^\]\\])*\](?!\()/g;

const NO_WORD = /[^\p{L}\p{N}\s]+/gu;

const ENTITY = /&#?\w+;/g;

/* What each entity is drawn as, or itself when Markdown knows none by that name. */
const entities = new Map<string, string>();
const MAX_ENTITIES = 1000;

function drawnEntity(entity: string): string {
    let drawn = entities.get(entity);

    if (drawn === undefined) {
        drawn = readText(entity);

        // Code such as `&name;` looks like one, so the names are without end.
        if (entities.size >= MAX_ENTITIES) {
            entities.clear();
        }

        entities.set(entity, drawn);
    }

    return drawn;
}

/* The words of a query, folded as `mayMatch` folds a message. */
export function searchWords(query: string): string[] {
    return (query.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => word.toUpperCase());
}

/*
 * Parsing costs about a millisecond per kilobyte, so only a message whose source holds every word of
 * the query is parsed. It may let through a message that does not match. It refuses one that does only when
 * Markdown `LINK_TARGET` does not know, such as an address with parentheses three deep, splits a word.
 *
 * Upper case, since that is how a regular expression without regard to case compares: a final sigma
 * matches any other sigma there and does not in lower case.
 */
export function mayMatch(source: string, words: readonly string[]): boolean {
    const raw = source.toUpperCase();
    const missing = words.filter((word) => !raw.includes(word));

    if (missing.length === 0) {
        return true;
    }

    const drawn = source.replace(ENTITY, drawnEntity);
    const joined = drawn.replace(NO_WORD, '').toUpperCase();
    const linked = drawn.includes('](') || drawn.includes('][') ? drawn.replace(LINK_TARGET, '').replace(NO_WORD, '').toUpperCase() : joined;

    return missing.every((word) => joined.includes(word) || linked.includes(word));
}

// Moves a cut forward to the start of the next word, never past `limit`, so a snippet does not open on half a word.
function wordStart(text: string, from: number, limit: number): number {
    if (from === 0 || /\s/.test(text[from - 1]) || /\s/.test(text[from])) {
        return from;
    }

    const space = text.slice(from, limit).search(/\s/);

    return space === -1 ? from : from + space + 1;
}

// Moves a cut back to the end of the previous word, never before `limit`.
function wordEnd(text: string, to: number, limit: number): number {
    if (to === text.length || /\s/.test(text[to - 1]) || /\s/.test(text[to])) {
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
 * text as it reads once drawn. An address and a query with `*`, `_` or a backslash match the source too. Only what a person and the agent said counts: what a subagent said
 * (`parentToolUseId`) is not part of the conversation.
 */
export function searchThreadItems(items: readonly ChatItem[], query: string, { limit }: ThreadSearchOptions): ThreadHit[] {
    if (query === '' || limit <= 0) {
        return [];
    }

    const pattern = new RegExp(escapeRegExp(oneSpaced(query)), 'i');
    const words = searchWords(query);
    const typed = words.length > 0 && (ADDRESS.test(query.trim()) || MARKS.test(query));
    const hits: ThreadHit[] = [];

    for (let i = items.length - 1; i >= 0 && hits.length < limit; i--) {
        const item = items[i];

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

        const found = matchIn(source, pattern, typed);

        if (found === null) {
            continue;
        }

        hits.push({
            itemId: item.id,
            author: item.kind === 'user' ? 'person' : 'agent',
            ...snippetOf(found.input, found.index, found[0].length),
            createdAt: item.createdAt,
            turnId: item.turnId
        });
    }

    return hits;
}
