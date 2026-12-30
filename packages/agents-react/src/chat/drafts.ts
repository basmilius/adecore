import type { ChatAttachmentUpload, ChatQueuedMessage, ChatQuote } from '@adecore/agent-contracts';
import { create } from 'zustand';
import { persistedJson } from '../persisted-json';
import { chatStorageAdapter, chatStorageKey, chatStorageLegacyKeys, createChatStore } from '../storage';
import { checkAttachmentLimits, uploadBytes } from './attachments';
import { createComposerRegistry } from './composer-registry';
import { shownChips } from './draft-chips';
import {
    carriageReturns,
    fromWire,
    restoredImageRefs,
    rewritten,
    storedImageRefs,
    toWire,
    validImageRefs,
    withLineFeeds,
    type ImageRef,
    type StoredImageRef
} from './image-refs';
import type { ChipRange, ReferenceToken, TextRange } from './mentions';
import {
    joinBodies,
    movedQuotes,
    quotedBody,
    quotesAsDraft,
    quotesAsMarkdown,
    trimmedAsRead,
    validDraftQuotes,
    type DraftBody,
    type DraftQuote
} from './quote';

function storageKey(): string {
    return chatStorageKey('drafts');
}

export interface ChatDraft {
    text: string;
    mentions: string[];
    skills: string[];
    /* Chats of the project picked with `#`, by id; apart from `references`, since every machine takes a chat. */
    chats: string[];
    attachments: ChatAttachmentUpload[];
    /* Views and nodes of the project picked with `#`, by id. */
    references: string[];
    /* The name each pick was spelled with in the text, by id, so a chip outlives a rename; a pick without one takes the name it has now. */
    referenceNames?: Record<string, string>;
    /*
     * Where the text names an attached file: ranges over the placeholder of its kind (`placeholderOf`),
     * each with the key of its upload (`uploadKey`). They belong to this text and these uploads, so
     * whatever writes another text leaves them out; none means every file is loose. They never leave
     * the composer (`toWire`). The field keeps the name it was stored under when only a picture had one.
     */
    imageRefs?: ImageRef[];
    /*
     * The quotes in the text: ranges over the words of each and over the lines that answer it. They
     * belong to this text as `imageRefs` does, and whoever does not know them reads their words as text.
     */
    quotes?: DraftQuote[];
}

export const EMPTY_DRAFT: ChatDraft = { text: '', mentions: [], skills: [], chats: [], attachments: [], references: [] };

/* A draft as JSON, in storage or on its way to another device. Older records only had text; the rest is filled in on read. */
export interface PackedDraft {
    text: string;
    mentions?: string[];
    skills?: string[];
    chats?: string[];
    attachments?: ChatAttachmentUpload[];
    references?: string[];
    referenceNames?: Record<string, string>;
    // Only beside the files they point into; a record without files holds the wire's labels in its text.
    imageRefs?: StoredImageRef[];
    quotes?: ChatQuote[];
}

const storage = persistedJson<Record<string, PackedDraft>>(
    storageKey,
    (raw) => (raw ? (JSON.parse(raw) as Record<string, PackedDraft>) : {}),
    {},
    () => chatStorageLegacyKeys('drafts')
);

/*
 * A draft as the composer holds it: line feeds alone, and its ranges where the editor draws them.
 * Text can reach a draft from anywhere (storage, an offer, a message that came back), and the editor
 * reads every line end as a line feed, so a draft that kept another would name its files beside
 * their pills. The draft itself when there is nothing to change.
 */
export function draftWithLineFeeds(draft: ChatDraft): ChatDraft {
    if (!draft.text.includes('\r')) {
        return draft;
    }

    const { text, refs } = withLineFeeds(draft.text, draft.imageRefs ?? []);

    return {
        ...draft,
        text,
        ...(draft.imageRefs === undefined ? {} : { imageRefs: [...refs] }),
        ...movedQuotes(draft.quotes, (place) => place - carriageReturns(draft.text, place))
    };
}

export function isEmptyDraft(draft: ChatDraft): boolean {
    return draft.text.trim() === '' && draft.attachments.length === 0;
}

/*
 * Which chats hold an unsent prompt, for a dot beside them in a list of chats. The drafts themselves
 * stay in storage: a node that is not on screen has no composer, and this is all anyone else needs.
 */
export const useDrafts = createChatStore<{ ids: string[] }>(
    () => ({ ids: [] }),
    (store) => store.setState({ ids: Object.keys(storage.read()) })
);

function trackDraft(chatId: string, held: boolean): void {
    const { ids } = useDrafts.getState();

    if (ids.includes(chatId) === held) {
        return;
    }

    useDrafts.setState({ ids: held ? [...ids, chatId] : ids.filter((id) => id !== chatId) });
}

interface UnstoredDrafts {
    /*
     * The drafts whose files storage did not take, whole, by chat, each with the record it got instead. The
     * next composer of the chat finds the files here for as long as the page lives.
     */
    byChat: Record<string, { draft: ChatDraft; record: string }>;

    /* The chats whose draft storage did not take at all, not even without its files. */
    refused: readonly string[];
}

const useUnstoredDrafts = create<UnstoredDrafts>(() => ({ byChat: {}, refused: [] }));

/* What of a chat's draft ends with the page, the whole of it or its files; null where the app keeps nothing past it anyway. */
export function useUnstoredPart(chatId: string): 'draft' | 'files' | null {
    return useUnstoredDrafts((state) => {
        if (!chatStorageAdapter()) {
            return null;
        }

        return state.refused.includes(chatId) ? 'draft' : state.byChat[chatId] === undefined ? null : 'files';
    });
}

/* Every draft goes to storage in one record, so a write it takes keeps what it refused before as well. */
function writeDrafts(drafts: Record<string, PackedDraft>): boolean {
    const stored = storage.write(drafts);

    if (stored && useUnstoredDrafts.getState().refused.length > 0) {
        useUnstoredDrafts.setState({ refused: [] });
    }

    return stored;
}

function trackRefused(chatId: string): void {
    const { refused } = useUnstoredDrafts.getState();

    if (!refused.includes(chatId)) {
        useUnstoredDrafts.setState({ refused: [...refused, chatId] });
    }
}

function trackUnstored(chatId: string, unstored: { draft: ChatDraft; record: string } | null): void {
    const { [chatId]: known, ...others } = useUnstoredDrafts.getState().byChat;

    if (unstored !== null || known !== undefined) {
        useUnstoredDrafts.setState({ byChat: unstored === null ? others : { ...others, [chatId]: unstored } });
    }
}

/* An unsent prompt per chat node, kept across reloads so a half-written message is never lost. */
export function readDraft(chatId: string): ChatDraft {
    // What was typed a moment ago is the draft, whether or not storage has it yet.
    flushDrafts();

    const draft = storedDraft(chatId);

    // Another window may have written it since, and a composer that opens with that draft changed nothing.
    if (listeners.size > 0) {
        lastKnown.set(chatId, draft);
    }

    return draft;
}

function storedDraft(chatId: string): ChatDraft {
    const record = storage.read()[chatId];

    if (!record) {
        return EMPTY_DRAFT;
    }

    const unstored = useUnstoredDrafts.getState().byChat[chatId];

    // Another window may have written this draft since, and then the one held here is the older of the two.
    if (unstored !== undefined && unstored.record === JSON.stringify(record)) {
        return unstored.draft;
    }

    return unpackDraft(record);
}

/*
 * A draft as JSON, for a host that carries it to another device. The places where the text names a
 * file are kept by the file's place in the list, since `imageRefs` only means something on this page.
 * Without its files the text holds the labels a person can read in their place.
 */
export function packDraft(draft: ChatDraft, { files = true }: { files?: boolean } = {}): PackedDraft {
    return recordOf(draft, files);
}

/* The draft a `packDraft` came from. What it leaves out is empty. */
export function unpackDraft(record: PackedDraft): ChatDraft {
    const attachments = record.attachments ?? [];
    const imageRefs = restoredImageRefs(record.text, record.imageRefs, attachments);
    const body = upgradedBody(record, imageRefs);

    return {
        mentions: record.mentions ?? [],
        skills: record.skills ?? [],
        chats: record.chats ?? [],
        attachments,
        references: record.references ?? [],
        ...(record.referenceNames === undefined ? {} : { referenceNames: record.referenceNames }),
        ...body
    };
}

/* A draft used to hold one quote apart from its text, with everything typed as its answer. It is read as that point. */
function upgradedBody(record: PackedDraft & { quote?: unknown; quoteSource?: unknown }, imageRefs: ImageRef[]): DraftBody {
    const { text, quote, quoteSource } = record;

    if (typeof quote !== 'string' || quote === '') {
        const quotes = validDraftQuotes(text, record.quotes);

        return { text, ...(imageRefs.length === 0 ? {} : { imageRefs }), ...(quotes.length === 0 ? {} : { quotes }) };
    }

    return quotedBody(quote, typeof quoteSource === 'string' ? quoteSource : null, { text, imageRefs });
}

/*
 * A write parses and stringifies every stored draft, files included, so one per keystroke slows with each
 * draft a person keeps. Typing waits this long for storage at most; a send, a chat change, the composer
 * leaving and the page hiding write at once.
 */
export const DRAFT_WRITE_DELAY_MS = 300;

const pending = new Map<string, ChatDraft>();
let pendingTimer: ReturnType<typeof setTimeout> | null = null;

/*
 * Holds the draft until storage gets it within `DRAFT_WRITE_DELAY_MS`. The next change does not push the
 * timer back, so long typing still reaches storage every delay. The dot beside the chat follows at once,
 * since it costs no storage.
 */
export function writeDraftSoon(chatId: string, draft: ChatDraft): void {
    const changed = noteDraft(chatId, draft);
    pending.set(chatId, draft);
    trackDraft(chatId, !isEmptyDraft(draft));

    if (pendingTimer === null) {
        pendingTimer = setTimeout(flushDrafts, DRAFT_WRITE_DELAY_MS);
    }

    if (changed) {
        tellListeners(chatId, draft);
    }
}

/* Writes the drafts that wait for storage, the latest of each chat. */
export function flushDrafts(): void {
    if (pendingTimer !== null) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
    }

    for (const [chatId, draft] of [...pending]) {
        writeDraft(chatId, draft);
    }
}

export function writeDraft(chatId: string, draft: ChatDraft): void {
    const changed = noteDraft(chatId, draft);

    storeDraft(chatId, draft);

    if (changed) {
        tellListeners(chatId, draft);
    }
}

function storeDraft(chatId: string, draft: ChatDraft): void {
    // A draft that waited is older than this one.
    pending.delete(chatId);

    const drafts = storage.read();
    trackDraft(chatId, !isEmptyDraft(draft));

    if (isEmptyDraft(draft)) {
        trackUnstored(chatId, null);
        delete drafts[chatId];
        writeDrafts(drafts);

        return;
    }

    drafts[chatId] = recordOf(draft, true);

    if (writeDrafts(drafts)) {
        trackUnstored(chatId, null);

        return;
    }

    // A file can outgrow the storage quota; the text is the part worth keeping then.
    const record = recordOf(draft, false);
    drafts[chatId] = record;

    if (!writeDrafts(drafts)) {
        trackRefused(chatId);
    }

    trackUnstored(chatId, draft.attachments.length === 0 ? null : { draft, record: JSON.stringify(record) });
}

function recordOf(draft: ChatDraft, withFiles: boolean): PackedDraft {
    const imageRefs = withFiles ? storedImageRefs(draft) : [];
    // Without its files a pill has nothing to point at, so the text keeps the label a person can read.
    const { text, quotes = [] } = withFiles ? draft : toWire(draft);

    return {
        text,
        mentions: draft.mentions,
        skills: draft.skills,
        chats: draft.chats,
        ...(withFiles ? { attachments: draft.attachments } : {}),
        ...(imageRefs.length === 0 ? {} : { imageRefs }),
        ...(quotes.length === 0 ? {} : { quotes }),
        references: draft.references,
        ...namesOf(draft)
    };
}

function namesOf(draft: ChatDraft): Pick<PackedDraft, 'referenceNames'> {
    return draft.referenceNames === undefined ? {} : { referenceNames: draft.referenceNames };
}

type DraftListener = (chatId: string, draft: ChatDraft) => void;

const listeners = new Set<DraftListener>();

/* The draft each chat had when it last changed, kept only while somebody listens. */
const lastKnown = new Map<string, ChatDraft>();

/*
 * Tells a host each time a person's draft changes: typed, given a file or a pick, offered to, or
 * emptied by a send. It is called on every keystroke, so whoever sends it on waits a moment first. A
 * draft written as it already was is no change, and neither is one that `setDraft` put there, so two
 * devices that follow each other never echo.
 */
export function listenDrafts(listener: DraftListener): () => void {
    // An entry of its own, so the same function given twice is two listeners.
    const entry: DraftListener = (chatId, draft) => listener(chatId, draft);
    listeners.add(entry);

    return () => {
        listeners.delete(entry);

        if (listeners.size === 0) {
            lastKnown.clear();
        }
    };
}

/* Remembers the draft and says whether it differs from the one before it. Read ahead of the write, while storage still holds that one. */
function noteDraft(chatId: string, draft: ChatDraft): boolean {
    if (listeners.size === 0) {
        return false;
    }

    const before = lastKnown.get(chatId) ?? pending.get(chatId) ?? storedDraft(chatId);
    lastKnown.set(chatId, draft);

    return !sameDraft(before, draft);
}

function tellListeners(chatId: string, draft: ChatDraft): void {
    for (const listener of [...listeners]) {
        // One that fails keeps nobody else from the draft, nor the message that empties the box from going out.
        try {
            // An async function is a listener as well, whatever the type says it returns.
            const answer: unknown = listener(chatId, draft);
            void Promise.resolve(answer).catch(reportListener);
        } catch (error) {
            reportListener(error);
        }
    }
}

function reportListener(error: unknown): void {
    console.error('A listener for drafts failed.', error);
}

function sameList(first: readonly string[], second: readonly string[]): boolean {
    return first.length === second.length && first.every((entry, index) => entry === second[index]);
}

function sameFiles(first: readonly ChatAttachmentUpload[], second: readonly ChatAttachmentUpload[]): boolean {
    return (
        first.length === second.length &&
        first.every((upload, index) => {
            const other = second[index]!;

            return upload === other || (upload.name === other.name && upload.mime === other.mime && upload.data === other.data);
        })
    );
}

function sameNames(first: Readonly<Record<string, string>> = {}, second: Readonly<Record<string, string>> = {}): boolean {
    const ids = Object.keys(first);

    return ids.length === Object.keys(second).length && ids.every((id) => first[id] === second[id]);
}

export function sameQuotes(first: readonly DraftQuote[] = [], second: readonly DraftQuote[] = []): boolean {
    const plain = (quotes: readonly DraftQuote[]): unknown => quotes.map(({ from, to, answer, source }) => [from, to, answer.from, answer.to, source?.itemId]);

    return JSON.stringify(plain(first)) === JSON.stringify(plain(second));
}

function sameDraft(first: ChatDraft, second: ChatDraft): boolean {
    return (
        first === second ||
        (first.text === second.text &&
            sameList(first.mentions, second.mentions) &&
            sameList(first.skills, second.skills) &&
            sameList(first.chats, second.chats) &&
            sameList(first.references, second.references) &&
            sameNames(first.referenceNames, second.referenceNames) &&
            sameFiles(first.attachments, second.attachments) &&
            // By place, since a file read from storage again has another key.
            JSON.stringify(storedImageRefs(first)) === JSON.stringify(storedImageRefs(second)) &&
            sameQuotes(first.quotes, second.quotes))
    );
}

export function union(first: readonly string[], second: readonly string[]): string[] {
    return [...first, ...second.filter((entry) => !first.includes(entry))];
}

function tokensOf(names: Iterable<[string, string]>): ReferenceToken[] {
    return [...names].map(([id, name]) => ({ id, name }));
}

type Names = ReadonlyMap<string, string>;

/* The picks a draft draws as a chip, and where its references stand. A pick a person deleted again has no part in a join. */
interface DrawnPicks {
    mentions: string[];
    skills: string[];
    references: ChipRange[];
}

/* Read as the editor and a send do: of two picks with one name the first is the one drawn. One picked before names were kept goes by the name the other draft has for it. */
function drawnPicks(draft: ChatDraft, other: ChatDraft): DrawnPicks {
    const tokens = [...draft.chats, ...draft.references].flatMap((id) => {
        const name = draft.referenceNames?.[id] ?? other.referenceNames?.[id];

        return name === undefined ? [] : [{ id, name }];
    });

    const chips = shownChips(draft, tokens);
    const isDrawn = (kind: ChipRange['kind']) => (value: string) => chips.some((chip) => chip.kind === kind && chip.value === value);

    return {
        mentions: draft.mentions.filter(isDrawn('mention')),
        skills: draft.skills.filter(isDrawn('skill')),
        references: chips.filter(({ kind }) => kind === 'reference')
    };
}

/* The draft with its references under these names, and where each then stands. One in `asText` keeps its words without the `#` in front. */
function respelled(draft: ChatDraft, references: readonly ChipRange[], names: Names, asText: ReadonlySet<ChipRange>): { body: DraftBody; places: TextRange[] } {
    const { text, at } = rewritten(draft.text, references, (index) => {
        const reference = references[index]!;

        return asText.has(reference) ? draft.text.slice(reference.from + 1, reference.to) : `#${names.get(reference.value)!}`;
    });

    const moved = <Range extends TextRange>(range: Range): Range => ({ ...range, from: at(range.from), to: at(range.to) });

    return { body: { text, imageRefs: draft.imageRefs?.map(moved), ...movedQuotes(draft.quotes, at) }, places: references.map(moved) };
}

/* The numbers that stand behind `#name` in the texts. */
function numbersBehind(name: string, texts: readonly string[]): Set<number> {
    const token = `#${name} `;
    const numbers = new Set<number>();

    for (const text of texts) {
        for (let at = text.indexOf(token); at >= 0; at = text.indexOf(token, at + 1)) {
            const digits = /^\d+/.exec(text.slice(at + token.length, at + token.length + 16));

            if (digits !== null) {
                numbers.add(Number(digits[0]));
            }
        }
    }

    return numbers;
}

// How often a join reads its text, far more than a draft a person wrote takes. What has no name by then becomes text.
const JOIN_READINGS = 12;

/*
 * Two drafts as one, which holds one name per id. Where both texts hold another name for the same
 * thing, the one below takes over that of the one above. Where they hold one name for two things, the
 * one below gets a number, since a name finds what it stands for.
 *
 * What the editor draws as a reference keeps its view, and everything else stays text. So the joined
 * text is read the way the editor will, with the picks of both, and a name that is found anywhere but
 * at its own places gets another number. All numbers that stand in the texts are passed over at once,
 * so a long list of them costs no reading each. A reference no name can save, such as one that now
 * stands in a fence, becomes text for good: a later join would find another view in it.
 */
function joinedAlike(above: ChatDraft, below: ChatDraft): { body: DraftBody; mentions: string[]; skills: string[]; names: Names } {
    const first = drawnPicks(above, below);
    const second = drawnPicks(below, above);
    const { references: inAbove } = first;
    const { references: inBelow } = second;
    const references = [...inAbove, ...inBelow];
    const wanted = new Map<string, string>();

    const want = (id: string, name: string): void => {
        if (!wanted.has(id)) {
            wanted.set(id, name);
        }
    };

    inAbove.forEach(({ value, from, to }) => want(value, above.text.slice(from + 1, to)));
    inBelow.forEach(({ value, from, to }) => want(value, below.text.slice(from + 1, to)));

    const picks = {
        mentions: union(first.mentions, second.mentions),
        skills: union(first.skills, second.skills),
        attachments: [...above.attachments, ...below.attachments]
    };

    const names = new Map<string, string>();
    const taken = new Set<string>();
    const numbers = new Map<string, number>();
    const asText = new Set<ChipRange>();

    const nameAll = (ids: Iterable<string>, texts: readonly string[]): void => {
        const standing = new Map<string, Set<number>>();

        for (const id of ids) {
            const name = wanted.get(id)!;
            let number = (numbers.get(id) ?? 0) + 1;
            let given = number === 1 ? name : `${name} ${number}`;

            if (number > 1 || taken.has(given)) {
                // A file or a skill may hold the name with a number too, and would take its place.
                const passed = standing.get(name) ?? numbersBehind(name, [...texts, ...picks.mentions, ...picks.skills]);
                standing.set(name, passed);
                number = Math.max(number, 2);

                while (passed.has(number) || taken.has(`${name} ${number}`)) {
                    number += 1;
                }

                // The next one of this name starts behind it.
                passed.add(number);
                given = `${name} ${number}`;
            }

            taken.delete(names.get(id) ?? '');
            taken.add(given);
            numbers.set(id, number);
            names.set(id, given);
        }
    };

    const written = (): { body: DraftBody; places: TextRange[] } => {
        const top = respelled(above, inAbove, names, asText);
        const bottom = respelled(below, inBelow, names, asText);
        const body = joinBodies(top.body, bottom.body);
        const offset = body.text.length - bottom.body.text.length;

        return { body, places: [...top.places, ...bottom.places.map(({ from, to }) => ({ from: from + offset, to: to + offset }))] };
    };

    nameAll(wanted.keys(), [above.text, below.text]);

    for (let left = JOIN_READINGS; references.length > asText.size; left--) {
        // The words of the ones that became text may hold a name again, and there is no reading left to find out.
        if (left === 0) {
            references.forEach((reference) => asText.add(reference));

            break;
        }

        const { body, places } = written();
        const shown = shownChips({ ...picks, ...body }, tokensOf(names));
        const own = new Map(references.flatMap((reference, index) => (asText.has(reference) ? [] : [[places[index]!.from, reference.value]])));
        const again = new Set(shown.filter((chip) => chip.kind === 'reference' && own.get(chip.from) !== chip.value).map((chip) => chip.value));
        const lost: ChipRange[] = [];
        let next = 0;

        for (const [index, reference] of references.entries()) {
            const { from, to } = places[index]!;

            while (next < shown.length && shown[next]!.to <= from) {
                next++;
            }

            const cover = shown[next];

            if (asText.has(reference) || (cover?.kind === 'reference' && cover.from < to)) {
                continue;
            }

            // Nothing drawn here is code or a pill, and a file that ends in the name takes any number behind it as well.
            if (cover === undefined || cover.from >= to || cover.to <= from + 1 + wanted.get(reference.value)!.length) {
                lost.push(reference);
            } else {
                again.add(reference.value);
            }
        }

        if (again.size === 0 && lost.length === 0) {
            break;
        }

        if (left === 2) {
            lost.push(...references.filter(({ value }) => again.has(value)));
            again.clear();
        }

        lost.forEach((reference) => asText.add(reference));

        const standing = new Set(references.filter((reference) => !asText.has(reference)).map(({ value }) => value));
        [...names.keys()].filter((id) => !standing.has(id)).forEach((id) => names.delete(id));

        nameAll(
            [...again].filter((id) => standing.has(id)),
            [body.text]
        );
    }

    return { body: written().body, mentions: picks.mentions, skills: picks.skills, names: references.length > asText.size ? names : new Map() };
}

/* The room in a draft that is spoken for by files still being read into it: they are not in it yet, and nothing else may take their place. */
export interface ReservedRoom {
    count: number;
    bytes: number;
}

const NO_ROOM_RESERVED: ReservedRoom = { count: 0, bytes: 0 };

/*
 * A queued message taken back to edit goes above what was typed since, with its files beside the
 * draft's. Both sides keep their quotes and the pictures their text names: the ranges of what was
 * typed move down with it, and since a
 * number is only the place of a first mention, two messages that each name an "image 1" read 1 and 2
 * once joined.
 *
 * All of it or none: when a file does not fit within the limits, the draft comes back as it was with
 * the files that stood in the way. Half a message would lose those files and leave a placeholder in
 * the text that names nothing, so whoever asked keeps the whole message until it fits.
 */
export function takeBackIntoDraft(
    current: ChatDraft,
    taken: ChatDraft,
    reserved: ReservedRoom = NO_ROOM_RESERVED
): { draft: ChatDraft; rejected: Array<{ name: string; reason: string }> } {
    const checked = checkAttachmentLimits(
        current.attachments.length + reserved.count,
        taken.attachments.map((upload) => ({ name: upload.name, mime: upload.mime, bytes: uploadBytes(upload), upload })),
        current.attachments.reduce((bytes, upload) => bytes + uploadBytes(upload), 0) + reserved.bytes
    );

    if (checked.rejected.length > 0) {
        return { draft: current, rejected: checked.rejected };
    }

    const { body, mentions, skills, names } = joinedAlike(taken, current);
    const attachments = [...taken.attachments, ...current.attachments];
    const { text, imageRefs: refs = [], quotes = [] } = body;
    // One without a name in either draft goes by the name it has now, which only the host knows.
    const isKept = (id: string): boolean => names.has(id) || (taken.referenceNames?.[id] ?? current.referenceNames?.[id]) === undefined;
    const imageRefs = validImageRefs(text, refs, attachments);

    return {
        draft: {
            text,
            mentions,
            skills,
            chats: union(taken.chats, current.chats).filter(isKept),
            attachments,
            references: union(taken.references, current.references).filter(isKept),
            ...(names.size === 0 ? {} : { referenceNames: Object.fromEntries(names) }),
            ...(imageRefs.length === 0 ? {} : { imageRefs }),
            ...(quotes.length === 0 ? {} : { quotes })
        },
        rejected: []
    };
}

/*
 * A draft as it leaves: pills as the wire's labels, with the files they name first, and each quote as
 * a blockquote with its answer under it and its place beside the text. The one text both the length
 * limit counts and the send hands over, so the two never disagree.
 */
export function outgoingMessage(draft: ChatDraft): Pick<ChatDraft, 'text' | 'attachments'> & { quotes?: ChatQuote[] } {
    if (draft.quotes !== undefined && draft.quotes.length > 0) {
        return toWire({ ...quotesAsMarkdown(draft), attachments: draft.attachments });
    }

    const wire = toWire(draft);

    return { ...wire, text: trimmedAsRead(wire.text) };
}

/* A message as a draft again; its labels become pills of its own files, and its quotes the lines they were typed as. */
export function sentDraft(
    message: Pick<ChatQueuedMessage, 'text' | 'quotes' | 'mentions' | 'skills' | 'chats' | 'references' | 'referenceNames'>,
    uploads: ChatAttachmentUpload[]
): ChatDraft {
    return {
        ...quotesAsDraft(fromWire(message.text, uploads, message.quotes)),
        mentions: message.mentions ?? [],
        skills: message.skills ?? [],
        chats: message.chats ?? [],
        attachments: uploads,
        references: message.references ?? [],
        ...(message.referenceNames === undefined ? {} : { referenceNames: message.referenceNames })
    };
}

/*
 * A message that comes back to the box (one the host did not take, or one taken out of the queue)
 * goes back as the draft it was, pills, quotes and files included, above what was typed since. When
 * its files do not fit beside the ones added since, nothing is joined and they come back rejected:
 * the caller keeps the whole message apart rather than lose them.
 */
export function giveBackUnsent(
    current: ChatDraft,
    unsent: ChatDraft,
    reserved: ReservedRoom = NO_ROOM_RESERVED
): { draft: ChatDraft; rejected: Array<{ name: string; reason: string }> } {
    const merged = takeBackIntoDraft(current, unsent, reserved);

    // Into an empty box it is the draft it was, with nothing to join.
    return merged.rejected.length === 0 && isEmptyDraft(current) ? { draft: unsent, rejected: [] } : merged;
}

/*
 * Two drafts of one chat as one, the first above the second, for a person who keeps both. The files
 * of the first have to fit beside those of the second: when they do not, the second comes back as it
 * was with the files that stood in the way.
 */
export function joinDrafts(above: ChatDraft, below: ChatDraft): { draft: ChatDraft; rejected: Array<{ name: string; reason: string }> } {
    return giveBackUnsent(below, above);
}

const replacers = createComposerRegistry<(draft: ChatDraft) => void>();

export function takeDraftReplacements(chatId: string, take: (draft: ChatDraft) => void): () => void {
    return replacers.register(chatId, take);
}

/*
 * Puts another draft in a chat in place of the one it holds, such as one typed on another device. A
 * mounted composer shows it at once; one with a queued message open keeps that message and shows the
 * draft after it. A file still being read is left out, and a send that waits for one is called off.
 */
export function setDraft(chatId: string, draft: ChatDraft): void {
    const read = draftWithLineFeeds(draft);
    // The editor leaves out a place that names no file or quote, which would come back as a change nobody made.
    const next = {
        ...read,
        ...(read.imageRefs === undefined ? {} : { imageRefs: validImageRefs(read.text, read.imageRefs, read.attachments) }),
        ...(read.quotes === undefined ? {} : { quotes: validDraftQuotes(read.text, read.quotes) })
    };

    if (listeners.size > 0) {
        lastKnown.set(chatId, next);
    }

    storeDraft(chatId, next);
    replacers.latest(chatId)?.(next);
}

type DraftTaker = (text: string) => void;

/* Text handed to a draft from outside the composer goes under what was already typed, never over it. */
export function withText(draft: ChatDraft, added: string): ChatDraft {
    return { ...draft, ...joinBodies(draft, { text: added }) };
}

/* A composer that is not mounted reads what was offered from storage when it is. */
const takers = createComposerRegistry<DraftTaker>();

export function takeDraftOffers(chatId: string, take: DraftTaker): () => void {
    return takers.register(chatId, take);
}

/*
 * Puts text in a chat's prompt without sending it: the person reads it and presses Enter. A mounted
 * composer owns its draft and writes it back to storage itself, so it has to be the one to take it.
 */
export function offerDraft(chatId: string, text: string): void {
    const take = takers.latest(chatId);

    if (take) {
        take(text);

        return;
    }

    const current = readDraft(chatId);
    // A label in the offered text names nothing here.
    writeDraft(chatId, withText(current, text));
}
