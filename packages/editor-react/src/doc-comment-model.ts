/*
 * A documentation comment read the way a person reads it: a description and its tags. The text is
 * Markdown by the time it leaves here. HTML is never passed on; a small, fixed subset is turned into
 * Markdown and every other tag is dropped or left as text.
 */

export interface DocTagEntry {
    /* Canonical: `returns` is `return`, `exception` is `throws`, `arg` and `argument` are `param`. */
    readonly name: string;
    /* The type in the tag, as written, without braces. */
    readonly type: string | null;
    /* The parameter, variable or class the tag is about. */
    readonly subject: string | null;
    /* Markdown. For `example` the code itself. */
    readonly text: string;
}

export interface ParsedDocComment {
    readonly description: string;
    readonly tags: readonly DocTagEntry[];
}

/* The prefix of an address that stands for a name a `{@link}` points at, which the view resolves instead of following. */
export const DOC_LINK_PREFIX = '#doc-link:';

const ALIASES: Readonly<Record<string, string>> = {
    returns: 'return',
    exception: 'throws',
    arg: 'param',
    argument: 'param',
    prop: 'property',
    yields: 'yield',
    link: 'see'
};

const TYPED = new Set(['param', 'property', 'return', 'throws', 'var', 'type', 'yield', 'template', 'this']);

const SUBJECT_FIRST = new Set(['param', 'property', 'var', 'template']);

const TAG_START = /^@([A-Za-z][\w-]*)(?::[\w-]+)?[ \t]*(.*)$/;
const FENCE = /^\s*(```|~~~)/;
const DASH = /^[—–-][ \t]+/;

const DANGEROUS =
    /<(script|style|iframe|object|embed|svg|math|form)\b[\s\S]*?<\/\1\s*>|<\/?(script|style|iframe|object|embed|link|meta|base|svg|math|form|img|video|audio|source|input|button|textarea|select|canvas|frame|frameset)\b[^>]*>/gi;

const SAFE_SCHEME = /^(https?:|mailto:)/i;

/* Where the bracket that opens the text is closed again; -1 when it never is. */
function closingIndex(text: string, open: string, close: string): number {
    let depth = 0;

    for (let i = 0; i < text.length; i++) {
        depth += text[i] === open ? 1 : text[i] === close ? -1 : 0;

        if (depth === 0) {
            return i;
        }
    }

    return -1;
}

/* Reads a type that starts the text: in braces as JSDoc writes it, or as one word with its brackets as PHPDoc does. */
function takeType(text: string, braces: boolean): { type: string | null; rest: string } {
    const trimmed = text.trimStart();

    if (trimmed.startsWith('{')) {
        const end = closingIndex(trimmed, '{', '}');

        return end === -1 ? { type: null, rest: trimmed } : { type: trimmed.slice(1, end).trim(), rest: trimmed.slice(end + 1).trimStart() };
    }

    if (braces || /^[$&.]/.test(trimmed)) {
        return { type: null, rest: trimmed };
    }

    return takeBareType(trimmed);
}

function takeBareType(trimmed: string): { type: string | null; rest: string } {
    let depth = 0;
    let end = 0;

    for (; end < trimmed.length; end++) {
        const character = trimmed[end]!;

        if ('<([{'.includes(character)) {
            depth++;
        } else if ('>)]}'.includes(character)) {
            depth--;
        } else if (/\s/.test(character) && depth <= 0 && !trimmed.slice(0, end).endsWith('):')) {
            // The return type in `callable(int): string` follows a space and is still the same type.
            break;
        }
    }

    return { type: end === 0 ? null : trimmed.slice(0, end), rest: trimmed.slice(end).trimStart() };
}

const NAME = /^(?:\.\.\.|&)?[$\w.\\:-]+/;
const PHP_VARIABLE = /^&?(?:\.\.\.)?\$\w+/;

/* The name a tag's text starts with, with its sigils, or in the `[name=default]` form of JSDoc. */
function takeSubject(text: string, name: RegExp): { subject: string | null; rest: string } {
    if (text.startsWith('[')) {
        const balanced = closingIndex(text, '[', ']');
        const end = balanced === -1 ? text.indexOf(']') : balanced;

        if (end > 1) {
            return { subject: text.slice(1, end), rest: text.slice(end + 1).trimStart() };
        }
    }

    const word = name.exec(text);

    if (word === null) {
        return { subject: null, rest: text };
    }

    return { subject: word[0], rest: text.slice(word[0].length).trimStart() };
}

/* A comment's lines cut where a tag starts at the beginning of a line, outside a fenced block. */
function splitTags(body: string): { description: string; raw: { name: string; text: string }[] } {
    const description: string[] = [];
    const raw: { name: string; text: string }[] = [];
    let fenced = false;

    for (const line of body.split('\n')) {
        if (FENCE.test(line)) {
            fenced = !fenced;
        }

        const start = fenced ? null : TAG_START.exec(line.trimStart());

        if (start !== null) {
            raw.push({ name: start[1]!.toLowerCase(), text: start[2]! });
        } else if (raw.length > 0) {
            raw[raw.length - 1]!.text += `\n${line}`;
        } else {
            description.push(line);
        }
    }

    return { description: description.join('\n').trim(), raw };
}

function entryOf(name: string, text: string, php: boolean): DocTagEntry {
    let rest = text.trim();
    let type: string | null = null;
    let subject: string | null = null;

    if (name === 'template' && php) {
        const word = takeSubject(rest, NAME);
        const bound = /^(?:of|as)\s+/.exec(word.rest);
        const taken = bound === null ? { type: null, rest: word.rest } : takeType(word.rest.slice(bound[0].length), false);

        subject = word.subject;
        type = taken.type;
        rest = taken.rest;
    } else if (TYPED.has(name)) {
        const taken = name === 'return' && /^\$this\b/.test(rest) ? takeBareType(rest) : takeType(rest, !php);
        type = taken.type;
        rest = taken.rest;

        // A type that stands alone is the whole text of a tag that has no subject.
        if (SUBJECT_FIRST.has(name) || (name === 'throws' && type === null)) {
            // PHP writes a variable with its sigil, so any other word there is the start of the text.
            const word = takeSubject(rest, php ? PHP_VARIABLE : NAME);
            subject = word.subject;
            rest = word.rest;
        }
    } else if (name === 'see' && !rest.startsWith('{')) {
        const target = /^\S+/.exec(rest);
        subject = target === null ? null : target[0];
        rest = target === null ? rest : rest.slice(target[0].length).trimStart();
    }

    if (name === 'throws' && type === null && subject !== null) {
        type = subject;
        subject = null;
    }

    return { name, type, subject, text: rest.replace(DASH, '').trim() };
}

const MARKDOWN_CODE = /```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`/;

/* Text outside backtick code, which is the only text HTML and inline tags are read in. */
function outsideCode(markdown: string, convert: (text: string) => string): string {
    return markdown
        .split(new RegExp(`(${MARKDOWN_CODE.source})`))
        .map((part, index) => (index % 2 === 1 ? part : convert(part)))
        .join('');
}

/*
 * Replaces the matches that start outside backtick code. Unlike with `outsideCode`, a match may hold backticks of its own.
 * The first group of `pattern` has to be in every match: without it, what was found is code.
 */
export function replaceOutsideCode(markdown: string, pattern: RegExp, replace: (...groups: (string | undefined)[]) => string): string {
    return markdown.replace(new RegExp(`${MARKDOWN_CODE.source}|${pattern.source}`, pattern.flags), (match: string, ...groups: (string | undefined)[]) =>
        groups[0] === undefined ? match : replace(...groups)
    );
}

const ENTITIES: Readonly<Record<string, string>> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...' };

/* Named entities of the small set docblocks use, and numeric ones; anything else stays as written. */
export function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
        if (code[0] === '#') {
            const point = code[1]!.toLowerCase() === 'x' ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);

            return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
        }

        return ENTITIES[code.toLowerCase()] ?? match;
    });
}

export function dedent(text: string): string {
    const lines = text.replace(/^\n+|\s+$/g, '').split('\n');
    const indents = lines.filter((line) => line.trim() !== '').map((line) => line.length - line.trimStart().length);
    const common = indents.length === 0 ? 0 : Math.min(...indents);

    return lines.map((line) => line.slice(common)).join('\n');
}

function fenced(body: string): string {
    return `\n\n\`\`\`\n${dedent(decodeEntities(stripTags(body)))}\n\`\`\`\n\n`;
}

function stripTags(html: string): string {
    return html.replace(/<\/?[a-zA-Z][^>]*>/g, '');
}

/* The address of a link when it is one a reader may follow; null for everything else, such as a script address. */
export function safeAddress(address: string): string | null {
    const trimmed = decodeEntities(address.trim());

    return SAFE_SCHEME.test(trimmed) ? trimmed.replace(/\s/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29') : null;
}

const PREFORMATTED = /<(pre)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
const CODE_BLOCK = /<(code)>([^<]*\n[^<]*)<\/\1>/gi;
const CODE_SPAN = /<(code|tt|kbd|samp)\b[^>]*>([^\n]*?)<\/\1\s*>/gi;
const TAG = /<(\/?)(p|br|b|strong|i|em|u|code|tt|kbd|samp|var|a|ul|ol|li|h[1-6]|blockquote|hr|div|span|dl|dt|dd|sup|sub|small|center)\b([^>]*?)(\/?)>/gi;

/*
 * The HTML subset docblocks use, as Markdown: paragraphs and breaks, bold, italic, code, preformatted
 * blocks, links to http, https and mailto, lists, headings and entities. Dangerous elements go with their
 * content, attributes are never copied except a safe `href`, and a tag that is not in the subset is left
 * as the text it was, which the view draws escaped.
 */
export function htmlToMarkdown(source: string): string {
    if (!source.includes('<') && !source.includes('&')) {
        return source;
    }

    const lists: ('ul' | 'ol')[] = [];
    const counters: number[] = [];
    let anchor: string | null = null;

    const preformatted = replaceOutsideCode(source, PREFORMATTED, (_tag, body) => fenced(body!));
    const blocks = replaceOutsideCode(preformatted, CODE_BLOCK, (_tag, body) => fenced(body!));

    // Decoded here, since the passes below leave a code span as it is.
    const spans = outsideCode(blocks, (text) =>
        text.replace(DANGEROUS, '').replace(CODE_SPAN, (_match, _tag: string, body: string) => `\`${decodeEntities(body.replace(TAG, ''))}\``)
    );

    const converted = outsideCode(spans, (text) =>
        text.replace(TAG, (_match, close: string, tag: string, attributes: string) => {
            const closing = close === '/';

            switch (tag.toLowerCase()) {
                case 'p':
                case 'div':
                case 'dl':
                    return '\n\n';
                case 'br':
                    return '\n';
                case 'hr':
                    return '\n\n---\n\n';
                case 'b':
                case 'strong':
                    return '**';
                case 'i':
                case 'em':
                case 'var':
                    return '*';
                case 'code':
                case 'tt':
                case 'kbd':
                case 'samp':
                    return '`';
                case 'a': {
                    if (closing) {
                        const target = anchor;
                        anchor = null;

                        return target === null ? '' : `](${target})`;
                    }

                    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attributes);
                    anchor = href === null ? null : safeAddress(href[1] ?? href[2] ?? href[3] ?? '');

                    return anchor === null ? '' : '[';
                }
                case 'ul':
                case 'ol':
                    if (closing) {
                        lists.pop();
                        counters.pop();
                    } else {
                        lists.push(tag.toLowerCase() as 'ul' | 'ol');
                        counters.push(0);
                    }

                    return '\n';
                case 'li': {
                    if (closing) {
                        return '';
                    }

                    const depth = Math.max(0, lists.length - 1);
                    const marker = lists.at(-1) === 'ol' ? `${(counters[depth] = (counters[depth] ?? 0) + 1)}.` : '-';

                    return `\n${'  '.repeat(depth)}${marker} `;
                }
                case 'blockquote':
                    return closing ? '\n\n' : '\n\n> ';
                case 'dt':
                    return closing ? '**\n\n' : '\n\n**';
                case 'dd':
                    return '\n\n';
                default:
                    if (/^h[1-6]$/i.test(tag)) {
                        return closing ? '\n\n' : `\n\n${'#'.repeat(Number(tag[1]))} `;
                    }

                    return '';
            }
        })
    );

    // Entities last, so `&lt;b&gt;` stays the text it spells and is not read as a tag above.
    return outsideCode(converted, decodeEntities).replace(/\n{3,}/g, '\n\n');
}

/*
 * Inline `{@link Name}`, `{@link Name label}`, `{@link Name|label}`, the `linkcode` and `linkplain` forms, `{@see Name}`
 * and `{@code text}`. A name becomes a link the view resolves; an address becomes a link to it.
 */
export function inlineTagsToMarkdown(markdown: string): string {
    return outsideCode(markdown, (text) =>
        text
            .replace(/\{@(?:link|linkcode|linkplain|see)\s+([^}\s|]+)(?:\s*[|\s]\s*([^}]+?))?\s*\}/g, (_match, target: string, label: string | undefined) => {
                const address = /^https?:\/\//i.test(target) ? safeAddress(target) : `${DOC_LINK_PREFIX}${encodeURIComponent(target)}`;
                const shown = label ?? target;

                return address === null ? `\`${shown}\`` : `[${label === undefined ? `\`${shown}\`` : shown}](${address})`;
            })
            .replace(/\{@code\s+([^}]*)\}/g, (_match, code: string) => `\`${code.trim()}\``)
            .replace(/\{@inheritDoc\}/g, '')
    );
}

/* An example's lines without the caption, and without the indentation they share; the text after the tag on its own line is not indented like the rest. */
function exampleOf(text: string): string {
    const code = text.replace(/^\s*<caption>[\s\S]*?<\/caption>[ \t]*\n?/i, '');
    const [head = '', ...tail] = code.split('\n');

    return head.trim() === '' ? dedent(code) : [head.trim(), dedent(tail.join('\n'))].join('\n').trim();
}

function proseOf(text: string): string {
    return inlineTagsToMarkdown(htmlToMarkdown(text)).trim();
}

/* Reads the body of a documentation comment, as `findDocComments` returns it. `php` lets a type stand without braces. */
export function parseDocComment(body: string, options: { php?: boolean } = {}): ParsedDocComment {
    const php = options.php === true;
    const { description, raw } = splitTags(body);

    const tags = raw.map(({ name, text }) => {
        const bare = name.replace(/^(?:psalm|phpstan)-/, '');
        const canonical = ALIASES[bare] ?? bare;
        const entry = entryOf(canonical, text, php);

        // An example is code: it keeps its lines and gets no prose treatment, only its caption removed.
        if (canonical === 'example') {
            return { ...entry, text: exampleOf(text) };
        }

        return { ...entry, text: proseOf(entry.text) };
    });

    return { description: proseOf(description), tags };
}

/* Tags in the order a reader looks for them; every other tag follows in the order it was written. */
const ORDER = ['deprecated', 'template', 'param', 'property', 'type', 'var', 'return', 'yield', 'throws', 'see', 'example', 'since', 'version', 'author'];

/* The tags with a label of their own in the words. */
export const LABELED_TAGS: ReadonlySet<string> = new Set(ORDER);

export interface DocTagSection {
    readonly name: string;
    readonly tags: readonly DocTagEntry[];
}

/* The tags gathered by name, so a list of parameters is one section, in reading order. */
export function sectionsOf(tags: readonly DocTagEntry[]): DocTagSection[] {
    const byName = new Map<string, DocTagEntry[]>();

    for (const tag of tags) {
        byName.set(tag.name, [...(byName.get(tag.name) ?? []), tag]);
    }

    const rank = (name: string): number => {
        const index = ORDER.indexOf(name);

        return index === -1 ? ORDER.length : index;
    };

    return [...byName].map(([name, entries]) => ({ name, tags: entries })).sort((left, right) => rank(left.name) - rank(right.name));
}
