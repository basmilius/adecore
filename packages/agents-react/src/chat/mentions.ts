/*
 * What a file dragged out of an app's own list of files carries: the paths as a JSON array, relative
 * to the folder, so a path with a space stays whole. The composer takes it next to the image files it
 * already accepts.
 */
export const MENTION_DRAG_TYPE = 'application/x-adecore-mention';
export const LEGACY_MENTION_DRAG_TYPE = 'application/x-ruimte-mention';
const MENTION_DRAG_TYPES = [MENTION_DRAG_TYPE, LEGACY_MENTION_DRAG_TYPE] as const;

export function carriesMentions(types: readonly string[]): boolean {
    return MENTION_DRAG_TYPES.some((type) => types.includes(type));
}

/* A drag from a build before the JSON array spelled the paths space separated, which is still read. */
function pathList(text: string): string[] {
    try {
        const parsed: unknown = JSON.parse(text);

        if (Array.isArray(parsed)) {
            return parsed.filter((path): path is string => typeof path === 'string' && path !== '');
        }
    } catch {
        // Not JSON, so the older form.
    }

    return text.trim() === '' ? [] : text.trim().split(/\s+/);
}

export function droppedMentions(data: Pick<DataTransfer, 'getData'>): string[] {
    return pathList(data.getData(MENTION_DRAG_TYPE) || data.getData(LEGACY_MENTION_DRAG_TYPE));
}

export function writeMentionDrag(data: Pick<DataTransfer, 'setData'>, paths: readonly string[], legacy = true): void {
    const text = JSON.stringify(paths);
    data.setData(MENTION_DRAG_TYPE, text);

    if (legacy) {
        data.setData(LEGACY_MENTION_DRAG_TYPE, text);
    }
}

/* Beside the plain text of a copy from a thread or a composer: the chips in it, so a paste makes them chips again. */
export const CHIPS_CLIPBOARD_TYPE = 'application/x-adecore-chips';

export interface ClipboardChips {
    text: string;
    mentions: string[];
    skills: string[];
    references: ReferenceToken[];
}

/* The chips among `segments`, without doubles, for the copy of `text`. */
export function clipboardChipsOf(text: string, segments: readonly ChipSegment[]): ClipboardChips {
    const chips: ClipboardChips = { text, mentions: [], skills: [], references: [] };

    for (const segment of segments) {
        if (segment.kind === 'mention' && !chips.mentions.includes(segment.path)) {
            chips.mentions.push(segment.path);
        } else if (segment.kind === 'skill' && !chips.skills.includes(segment.name)) {
            chips.skills.push(segment.name);
        } else if (segment.kind === 'reference' && !chips.references.some((token) => token.id === segment.id)) {
            chips.references.push({ id: segment.id, name: segment.name });
        }
    }

    return chips;
}

export function hasClipboardChips(chips: ClipboardChips): boolean {
    return chips.mentions.length > 0 || chips.skills.length > 0 || chips.references.length > 0;
}

export function writeClipboardChips(data: Pick<DataTransfer, 'setData'>, chips: ClipboardChips): void {
    data.setData('text/plain', chips.text);
    data.setData(CHIPS_CLIPBOARD_TYPE, JSON.stringify(chips));
}

function lines(text: string): string {
    return text.replace(/\r\n/g, '\n');
}

function isStrings(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/* The chips of a paste, or null when it has none or its plain text is no longer the text they were copied with. */
export function readClipboardChips(data: Pick<DataTransfer, 'getData'>): ClipboardChips | null {
    const raw = data.getData(CHIPS_CLIPBOARD_TYPE);

    if (raw === '') {
        return null;
    }

    let parsed: unknown;

    try {
        parsed = JSON.parse(raw);
    } catch {
        return null;
    }

    if (typeof parsed !== 'object' || parsed === null) {
        return null;
    }

    const { text, mentions, skills, references } = parsed as Record<string, unknown>;

    const tokens = Array.isArray(references)
        ? references.filter(
              (token): token is ReferenceToken =>
                  typeof token === 'object' && token !== null && typeof token.id === 'string' && typeof token.name === 'string' && token.name !== ''
          )
        : [];

    if (typeof text !== 'string' || lines(text) !== lines(data.getData('text/plain')) || !isStrings(mentions) || !isStrings(skills)) {
        return null;
    }

    return { text: lines(text), mentions, skills, references: tokens.map(({ id, name }) => ({ id, name })) };
}

export interface MentionQuery {
    start: number;
    query: string;
}

/* A view, node or chat picked with `#`, under the name the text spells it by, which may hold spaces. */
export interface ReferenceToken {
    id: string;
    name: string;
}

export type ChipSegment =
    | { kind: 'text'; text: string }
    | { kind: 'mention'; path: string }
    | { kind: 'skill'; name: string }
    | { kind: 'reference'; id: string; name: string }
    | { kind: 'model'; cli: string; id: string; account?: string }
    | { kind: 'account'; cli: string; id: string };

/*
 * A model or a provider account, spelled in the text as `@model:<cli>/<id>` or `@account:<cli>/<id>`. A model
 * on one account of its CLI is `@model:<cli>:<account>/<id>`; the account goes before the slash, since an id
 * may hold slashes of its own.
 */
export type NamedChipKind = 'model' | 'account';

function isBoundary(char: string | undefined): boolean {
    return char === undefined || /\s/.test(char);
}

/* Where a token may open: after a boundary, and for a skill also after the `*` of bold or italic text. A path may hold a `*` itself. */
export function opensToken(char: string | undefined, sigil: string): boolean {
    return isBoundary(char) || (sigil === '$' && char === '*');
}

const TOKEN_END = /[.,;:!?)\]}"'”’]/;

// A path at the end of a sentence still counts, so "open @a.ts." is a mention of a.ts.
export function isTokenEnd(char: string | undefined): boolean {
    return isBoundary(char) || TOKEN_END.test(char!);
}

// More path behind a dot names another file than the one picked, so "@a.ts.bak" is no mention of a.ts.
const LONGER_PATH = /^\.[\p{L}\p{N}_-]/u;

// A path goes on after a dot or a colon (`a.ts`, `C:`), so only the rest ends a file query.
const PATH_GOES_ON = /[.:]$/;

/*
 * The `<sigil>word` the caret sits in, if any. The sigil has to open a word (start of text or after
 * whitespace) so an email address never opens the picker, and the word may not have been closed
 * with whitespace or the punctuation that ends a token (`#Admin?`) yet.
 */
function findQuery(text: string, caret: number, sigil: string): MentionQuery | null {
    const before = text.slice(0, caret);
    let at = before.lastIndexOf(sigil);

    // A folder of a path may start with the sigil itself (`@app/@modal`).
    while (sigil === '@' && at > 0 && before[at - 1] === '/') {
        at = before.lastIndexOf(sigil, at - 1);
    }

    if (at < 0 || !opensToken(before[at - 1], sigil)) {
        return null;
    }

    const query = before.slice(at + 1);

    if (/\s/.test(query) || !isBoundary(text[caret])) {
        return null;
    }

    if (query !== '' && isTokenEnd(query.at(-1)) && !(sigil === '@' && PATH_GOES_ON.test(query))) {
        return null;
    }

    return { start: at, query };
}

/*
 * The text with every range blanked, at the same length. A picker reads this, so no query reaches over
 * a pill: what stands under one is the picture's, and a sigil before it has nothing to do with it.
 */
export function withoutRanges(text: string, ranges: readonly TextRange[]): string {
    let out = '';
    let cursor = 0;

    for (const range of [...ranges].sort((a, b) => a.from - b.from)) {
        if (range.from < cursor || range.to > text.length) {
            continue;
        }

        out += text.slice(cursor, range.from) + ' '.repeat(range.to - range.from);
        cursor = range.to;
    }

    return out + text.slice(cursor);
}

/* The query, unless its sigil opens a token that is already a chip, which the picker has nothing to add to. */
export function queryOutsideChips(query: MentionQuery | null, chips: readonly ChipRange[]): MentionQuery | null {
    return query !== null && chips.some((chip) => chip.from === query.start) ? null : query;
}

export function findMentionQuery(text: string, caret: number): MentionQuery | null {
    return findQuery(text, caret, '@');
}

/* The `$word` the caret sits in. The name has to start with a letter, so `$20` and `$1e6` stay text. */
export function findSkillQuery(text: string, caret: number): MentionQuery | null {
    const found = findQuery(text, caret, '$');

    return found === null || (found.query !== '' && !/^[A-Za-z][^*]*$/.test(found.query)) ? null : found;
}

/*
 * The `#word` the caret sits in, open from the bare sigil on. The name has to start with a letter, so
 * a `# ` heading and `#123` close it again and stay text. A name with a space is found by its first word.
 */
export function findReferenceQuery(text: string, caret: number): MentionQuery | null {
    const found = findQuery(text, caret, '#');

    return found === null || (found.query !== '' && !/^\p{L}/u.test(found.query)) ? null : found;
}

export function insertToken(text: string, query: MentionQuery, sigil: string, value: string): { text: string; caret: number } {
    const end = query.start + 1 + query.query.length;
    const token = `${sigil}${value} `;

    return { text: `${text.slice(0, query.start)}${token}${text.slice(end)}`, caret: query.start + token.length };
}

export function insertMention(text: string, query: MentionQuery, path: string): { text: string; caret: number } {
    return insertToken(text, query, '@', path);
}

export function insertSkill(text: string, query: MentionQuery, name: string): { text: string; caret: number } {
    return insertToken(text, query, '$', name);
}

export function insertReference(text: string, query: MentionQuery, name: string): { text: string; caret: number } {
    return insertToken(text, query, '#', name);
}

/* What a file search answered, with the query it answered, since the query moves on while the answer is on its way. */
export interface MentionSearch {
    query: string | null;
    files: string[];
}

export const NO_MENTION_SEARCH: MentionSearch = { query: null, files: [] };

/* A row of the `@` list above the files: a model or an account, which become a named chip. */
export interface NamedPick {
    kind: NamedChipKind;
    cli: string;
    id: string;

    /* The account a model runs on, when its CLI has a choice of them. */
    account?: string;
}

type MentionPick = { kind: 'file'; path: string } | NamedPick;

/*
 * What Enter or Tab takes from the `@` list at `index`: `named` first, then the files. Those answer the
 * query typed now, so they are always taken; files still on screen from an older query never are.
 */
export function mentionPick(index: number, search: MentionSearch, query: string, named: readonly NamedPick[] = []): MentionPick | null {
    const count = named.length + search.files.length;
    const at = index < count ? index : 0;

    if (at < named.length) {
        return named[at] ?? null;
    }

    return search.query === query ? { kind: 'file', path: search.files[at - named.length]! } : null;
}

function findToken(text: string, sigil: string, value: string, from: number): number {
    const token = `${sigil}${value}`;
    let index = text.indexOf(token, from);

    while (index >= 0) {
        const after = index + token.length;
        const end = text[after];
        const ends = sigil === '@' ? isTokenEnd(end) && !LONGER_PATH.test(text.slice(after, after + 3)) : isTokenEnd(end) || (sigil === '$' && end === '*');

        if (opensToken(text[index - 1], sigil) && ends) {
            return index;
        }

        index = text.indexOf(token, index + 1);
    }

    return -1;
}

function present(text: string, sigil: string, chosen: string[]): string[] {
    const found: Array<{ index: number; value: string }> = [];

    for (const value of new Set(chosen)) {
        const index = findToken(text, sigil, value, 0);

        if (index >= 0) {
            found.push({ index, value });
        }
    }

    return found.sort((a, b) => a.index - b.index).map((entry) => entry.value);
}

/* The chosen mentions that still sit in the text as a whole `@path` token, in text order and without doubles. */
export function presentMentions(text: string, chosen: string[]): string[] {
    return present(text, '@', chosen);
}

/* The chosen skills that still sit in the text as a whole `$name` token, in text order and without doubles. */
export function presentSkills(text: string, chosen: string[]): string[] {
    return present(text, '$', chosen);
}

/* The ids among `ids` whose `#name` still sits in the text as a whole token, in text order and without doubles. */
export function presentReferences(text: string, ids: readonly string[], tokens: readonly ReferenceToken[]): string[] {
    const wanted = new Set(ids);

    return chipRanges(text, [], [], [], tokens)
        .map((range) => range.value)
        .filter((id, index, found) => wanted.has(id) && found.indexOf(id) === index);
}

/* The characters a segment stands for, sigil included; joined, the segments spell the text they were cut from. */
export function chipText(segment: ChipSegment): string {
    if (segment.kind === 'mention') {
        return `@${segment.path}`;
    }

    if (segment.kind === 'skill') {
        return `$${segment.name}`;
    }

    if (segment.kind === 'reference') {
        return `#${segment.name}`;
    }

    if (segment.kind === 'model') {
        return namedChipToken('model', segment.cli, segment.id, segment.account);
    }

    if (segment.kind === 'account') {
        return namedChipToken('account', segment.cli, segment.id);
    }

    return segment.text;
}

/*
 * The paths in a pasted text that is nothing but `@path` tokens, which is what copying mentions from
 * a list of files puts on the clipboard. Any other text, an email address included, is text; an `@`
 * inside a path only starts a folder or a file.
 */
export function pastedMentions(text: string): string[] {
    const tokens = text.trim().split(/\s+/);

    if (tokens.some((token) => !/^@(?:\/@|[^\s@])+$/.test(token))) {
        return [];
    }

    return [...new Set(tokens.map((token) => token.slice(1)))];
}

export interface TextRange {
    from: number;
    to: number;
}

/* `value` is the path, the skill's name, a reference's id or a named chip's `namedChipValue`; the range spans the name. */
export interface ChipRange extends TextRange {
    kind: 'mention' | 'skill' | 'reference' | NamedChipKind;
    value: string;
}

/* The token without its `@<kind>:`: `<cli>/<id>`, or `<cli>:<account>/<id>` for a model on one account. */
export function namedChipValue(cli: string, id: string, account?: string): string {
    return `${namedChipHead(cli, account)}/${id}`;
}

export interface NamedChipParts {
    cli: string;
    id: string;
    account: string | undefined;
}

/* What a `namedChipValue` holds, or null for one without a CLI. */
export function namedChipParts(value: string): NamedChipParts | null {
    const slash = value.indexOf('/');

    if (slash < 1) {
        return null;
    }

    const head = value.slice(0, slash);
    const colon = head.indexOf(':');

    return {
        cli: colon < 0 ? head : head.slice(0, colon),
        id: value.slice(slash + 1),
        account: colon < 0 ? undefined : head.slice(colon + 1)
    };
}

function namedChipHead(cli: string, account: string | undefined): string {
    return account === undefined ? cli : `${cli}:${account}`;
}

export function namedChipToken(kind: NamedChipKind, cli: string, id: string, account?: string): string {
    return `@${kind}:${namedChipValue(cli, id, account)}`;
}

/* The part of a named chip its CLI's mark stands in for: `@model:claude/`, or `@model:claude:claude_work/`. */
export function namedChipPrefix(kind: NamedChipKind, cli: string, account?: string): string {
    return `@${kind}:${namedChipHead(cli, account)}/`;
}

// The id runs to whitespace or a backtick; a slash belongs to it (`openrouter/anthropic/claude`). The account is spelled as `ProviderAccountIdSchema` spells it.
const NAMED_CHIP = /@(model|account):([a-z0-9][a-z0-9-]*)(?::([a-z][a-z0-9_-]{0,63}))?\/([^\s`]+)/g;

// Punctuation after the id ends the sentence, except a `]` that closes a `[` in the id (`claude-opus-5-5[1m]`).
function trimmedId(id: string): string {
    let end = id.length;

    while (end > 0 && TOKEN_END.test(id[end - 1]!) && !(id[end - 1] === ']' && id.lastIndexOf('[', end - 1) >= 0)) {
        end -= 1;
    }

    return id.slice(0, end);
}

/* Whether a range overlaps one of these, asked for many ranges at the cost of one sort. */
function overlapping(ranges: readonly TextRange[]): (from: number, to: number) => boolean {
    const apart: TextRange[] = [];

    for (const { from, to } of [...ranges].sort((a, b) => a.from - b.from)) {
        const last = apart.at(-1);

        if (last !== undefined && from <= last.to) {
            last.to = Math.max(last.to, to);
        } else {
            apart.push({ from, to });
        }
    }

    return (from, to) => {
        let low = 0;
        let high = apart.length;

        // The first one that ends behind `from` is the only one that can decide it.
        while (low < high) {
            const middle = (low + high) >> 1;

            if (apart[middle]!.to > from) {
                high = middle;
            } else {
                low = middle + 1;
            }
        }

        return low < apart.length && apart[low]!.from < to;
    };
}

/*
 * Where the text spells a model or an account, found by the pattern alone, so these chips need no list
 * in a draft or on an item. The token opens a word or follows an opening bracket or quote; one that
 * overlaps an excluded range (a code span, say) is text.
 */
export function namedChipRanges(text: string, excluded: readonly TextRange[] = []): ChipRange[] {
    const ranges: ChipRange[] = [];
    const isExcluded = overlapping(excluded);

    for (const found of text.matchAll(NAMED_CHIP)) {
        const from = found.index;
        const kind = found[1] as NamedChipKind;
        const account = found[3];
        const id = trimmedId(found[4]!);
        const to = from + found[0].length - (found[4]!.length - id.length);

        // An account runs on no other account.
        if (id === '' || (kind === 'account' && account !== undefined)) {
            continue;
        }

        if ((from > 0 && !REFERENCE_OPENER.test(text[from - 1]!)) || isExcluded(from, to)) {
            continue;
        }

        ranges.push({ from, to, kind, value: namedChipValue(found[2]!, id, account) });
    }

    return ranges;
}

/* The picked chips and the named ones together, in text order; where two overlap, the one that starts first stays. */
export function withNamedChips(text: string, picked: readonly ChipRange[], excluded: readonly TextRange[] = []): ChipRange[] {
    const named = namedChipRanges(text, excluded);

    if (named.length === 0) {
        return [...picked];
    }

    const merged: ChipRange[] = [];

    for (const range of [...picked, ...named].sort((a, b) => a.from - b.from || b.to - a.to)) {
        const last = merged.at(-1);

        if (last === undefined || range.from >= last.to) {
            merged.push(range);
        }
    }

    return merged;
}

/*
 * Where the chosen mentions, skills and references sit in the text, in text order; longer values win
 * when one prefixes another. A token that overlaps an excluded range (a code span, say) is text.
 */
export function chipRanges(
    text: string,
    mentions: string[],
    skills: string[] = [],
    excluded: readonly TextRange[] = [],
    references: readonly ReferenceToken[] = []
): ChipRange[] {
    const tokens = [
        ...[...new Set(mentions)].map((value) => ({ sigil: '@', kind: 'mention' as const, spelled: value, value })),
        ...[...new Set(skills)].map((value) => ({ sigil: '$', kind: 'skill' as const, spelled: value, value })),
        ...references.filter((token) => token.name !== '').map((token) => ({ sigil: '#', kind: 'reference' as const, spelled: token.name, value: token.id }))
    ].sort((a, b) => b.spelled.length - a.spelled.length);

    const isExcluded = overlapping(excluded);

    const nextOf = ({ sigil, spelled }: (typeof tokens)[number], from: number): number => {
        let index = findToken(text, sigil, spelled, from);

        while (index >= 0 && isExcluded(index, index + spelled.length + 1)) {
            index = findToken(text, sigil, spelled, index + 1);
        }

        return index < 0 ? Infinity : index;
    };

    // Each token keeps the place found for it until the cursor is past that, so the text is read once for each.
    const nextPlaces = tokens.map((token) => nextOf(token, 0));

    const ranges: ChipRange[] = [];
    let cursor = 0;

    while (cursor < text.length) {
        let best: ChipRange | null = null;

        for (const [position, token] of tokens.entries()) {
            if (nextPlaces[position]! < cursor) {
                nextPlaces[position] = nextOf(token, cursor);
            }

            const from = nextPlaces[position]!;

            if (from < (best?.from ?? Infinity)) {
                best = { from, to: from + token.spelled.length + 1, kind: token.kind, value: token.value };
            }
        }

        if (best === null) {
            break;
        }

        ranges.push(best);
        cursor = best.to;
    }

    return ranges;
}

function segmentOf(text: string, range: ChipRange): ChipSegment {
    if (range.kind === 'mention') {
        return { kind: 'mention', path: range.value };
    }

    if (range.kind === 'skill') {
        return { kind: 'skill', name: range.value };
    }

    if (range.kind === 'model' || range.kind === 'account') {
        const { cli, id, account } = namedChipParts(range.value)!;

        return range.kind === 'model' && account !== undefined ? { kind: 'model', cli, id, account } : { kind: range.kind, cli, id };
    }

    return { kind: 'reference', id: range.value, name: text.slice(range.from + 1, range.to) };
}

/* Splits the text so a renderer can draw the mentions, skills, references, models and accounts as chips. */
export function tokenizeChips(text: string, mentions: string[], skills: string[] = [], references: readonly ReferenceToken[] = []): ChipSegment[] {
    return segmentsOf(text, withNamedChips(text, chipRanges(text, mentions, skills, [], references)));
}

// What a `#` may follow in a text nobody typed through the picker: a space, or an opening bracket or quote.
const REFERENCE_OPENER = /[\s([{"'“‘]/;

/*
 * Where a text written without the picker, such as a reply, spells `#Name` for a view, node or chat
 * by exactly its name. The longest name wins, so a name with a space is found whole. A name more
 * than one of them carries stays text, unless `referenced` holds one of those; the last one there wins.
 */
export function namedReferenceRanges(
    text: string,
    items: readonly ReferenceToken[],
    referenced: readonly string[] = [],
    excluded: readonly TextRange[] = []
): ChipRange[] {
    const byName = new Map<string, string[]>();

    for (const item of items) {
        if (item.name !== '') {
            byName.set(item.name, [...(byName.get(item.name) ?? []), item.id]);
        }
    }

    const names = [...byName.keys()].sort((a, b) => b.length - a.length);
    const ranges: ChipRange[] = [];
    let index = text.indexOf('#');

    while (index >= 0) {
        const from = index;

        const name =
            from > 0 && !REFERENCE_OPENER.test(text[from - 1]!)
                ? undefined
                : names.find((candidate) => text.startsWith(candidate, from + 1) && isTokenEnd(text[from + 1 + candidate.length]));

        const to = name === undefined ? from + 1 : from + 1 + name.length;
        const ids = name === undefined ? [] : byName.get(name)!;
        const id = referenced.findLast((candidate) => ids.includes(candidate)) ?? (ids.length === 1 ? ids[0] : undefined);

        if (id !== undefined && !excluded.some((range) => from < range.to && to > range.from)) {
            ranges.push({ from, to, kind: 'reference', value: id });
        }

        index = text.indexOf('#', to);
    }

    return ranges;
}

/*
 * The id a link of a reply points at, as in `[Name](#id)`: the form that says which one is meant when
 * several carry the name. Null for a link to anywhere else.
 */
export function linkedReferenceId(href: string): string | null {
    if (!href.startsWith('#') || href.length === 1) {
        return null;
    }

    try {
        return decodeURIComponent(href.slice(1));
    } catch {
        return null;
    }
}

const REFERENCE_LINK = /\[[^\]\n]+\]\((#[^\s()]+)\)/g;

/*
 * The text with every `[Name](#id)` of a known id spelled `#Name`, under the name it has now, as a
 * composer reads it. `ids` holds those ids in text order.
 */
export function spellReferenceLinks(text: string, items: readonly ReferenceToken[]): { text: string; ids: string[] } {
    const ids: string[] = [];

    const spelled = text.replace(REFERENCE_LINK, (link, href: string) => {
        const item = items.find((candidate) => candidate.id === linkedReferenceId(href));

        if (item === undefined || item.name === '') {
            return link;
        }

        ids.push(item.id);

        return `#${item.name}`;
    });

    return { text: spelled, ids };
}

/* `namedReferenceRanges` as segments, for a renderer. */
export function tokenizeNamedReferences(text: string, items: readonly ReferenceToken[], referenced: readonly string[] = []): ChipSegment[] {
    return segmentsOf(text, namedReferenceRanges(text, items, referenced));
}

function segmentsOf(text: string, ranges: readonly ChipRange[]): ChipSegment[] {
    const segments: ChipSegment[] = [];
    let cursor = 0;

    for (const range of ranges) {
        if (range.from > cursor) {
            segments.push({ kind: 'text', text: text.slice(cursor, range.from) });
        }

        segments.push(segmentOf(text, range));
        cursor = range.to;
    }

    if (cursor < text.length) {
        segments.push({ kind: 'text', text: text.slice(cursor) });
    }

    return segments;
}
