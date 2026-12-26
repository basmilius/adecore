import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import { create } from 'zustand';
import { persistedJson } from '../persisted-json';
import { chatStorageAdapter, chatStorageKey, chatStorageLegacyKeys, createChatStore } from '../storage';
import { checkAttachmentLimits, uploadBytes } from './attachments';
import { createComposerRegistry } from './composer-registry';
import { restoredImageRefs, shiftImageRefs, storedImageRefs, toWire, validImageRefs, withLineFeeds, type ImageRef, type StoredImageRef } from './image-refs';
import { withQuote } from './quote';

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
    /* A piece of an answer that goes above the text as a blockquote; empty for none. */
    quote: string;
    /* The reply the quote was taken from; null when the quote names none. */
    quoteSource: string | null;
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
}

export const EMPTY_DRAFT: ChatDraft = { text: '', mentions: [], skills: [], chats: [], attachments: [], quote: '', quoteSource: null, references: [] };

// Older records only had text; the rest is filled in on read.
type DraftRecord = {
    text: string;
    mentions?: string[];
    skills?: string[];
    chats?: string[];
    attachments?: ChatAttachmentUpload[];
    quote?: string;
    quoteSource?: string;
    references?: string[];
    referenceNames?: Record<string, string>;
    // Only beside the files they point into; a record without files holds the wire's labels in its text.
    imageRefs?: StoredImageRef[];
};

const storage = persistedJson<Record<string, DraftRecord>>(
    storageKey,
    (raw) => (raw ? (JSON.parse(raw) as Record<string, DraftRecord>) : {}),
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

    return { ...draft, text, ...(draft.imageRefs === undefined ? {} : { imageRefs: [...refs] }) };
}

export function isEmptyDraft(draft: ChatDraft): boolean {
    return draft.text.trim() === '' && draft.attachments.length === 0 && draft.quote === '';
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
function writeDrafts(drafts: Record<string, DraftRecord>): boolean {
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

    const record = storage.read()[chatId];

    if (!record) {
        return EMPTY_DRAFT;
    }

    const unstored = useUnstoredDrafts.getState().byChat[chatId];

    // Another window may have written this draft since, and then the one held here is the older of the two.
    if (unstored !== undefined && unstored.record === JSON.stringify(record)) {
        return unstored.draft;
    }

    const attachments = record.attachments ?? [];
    const imageRefs = restoredImageRefs(record.text, record.imageRefs, attachments);

    return {
        text: record.text,
        mentions: record.mentions ?? [],
        skills: record.skills ?? [],
        chats: record.chats ?? [],
        attachments,
        quote: record.quote ?? '',
        quoteSource: record.quoteSource ?? null,
        references: record.references ?? [],
        ...(record.referenceNames === undefined ? {} : { referenceNames: record.referenceNames }),
        ...(imageRefs.length === 0 ? {} : { imageRefs })
    };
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
    pending.set(chatId, draft);
    trackDraft(chatId, !isEmptyDraft(draft));

    if (pendingTimer === null) {
        pendingTimer = setTimeout(flushDrafts, DRAFT_WRITE_DELAY_MS);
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

function recordOf(draft: ChatDraft, withFiles: boolean): DraftRecord {
    const imageRefs = withFiles ? storedImageRefs(draft) : [];

    return {
        // Without its files a pill has nothing to point at, so the text keeps the label a person can read.
        text: withFiles ? draft.text : toWire(draft).text,
        mentions: draft.mentions,
        skills: draft.skills,
        chats: draft.chats,
        ...(withFiles ? { attachments: draft.attachments } : {}),
        ...(imageRefs.length === 0 ? {} : { imageRefs }),
        quote: draft.quote,
        ...(draft.quoteSource === null ? {} : { quoteSource: draft.quoteSource }),
        references: draft.references,
        ...namesOf(draft)
    };
}

function namesOf(draft: ChatDraft): Pick<DraftRecord, 'referenceNames'> {
    return draft.referenceNames === undefined ? {} : { referenceNames: draft.referenceNames };
}

/* Text handed to a draft from outside the composer goes under what was already typed, never over it. */
export function joinDraftText(current: string, added: string): string {
    return current.trim() === '' ? added : `${current.replace(/\s+$/, '')}\n\n${added}`;
}

export function union(first: readonly string[], second: readonly string[]): string[] {
    return [...first, ...second.filter((entry) => !first.includes(entry))];
}

/* The room in a draft that is spoken for by files still being read into it: they are not in it yet, and nothing else may take their place. */
export interface ReservedRoom {
    count: number;
    bytes: number;
}

const NO_ROOM_RESERVED: ReservedRoom = { count: 0, bytes: 0 };

/*
 * A queued message taken back to edit goes above what was typed since, with its files beside the
 * draft's. A quote it was sent with is part of its text; the draft keeps the one it holds. Both sides
 * keep the pictures their text names: the ranges of what was typed move down with it, and since a
 * number is only the place of a first mention, two messages that each name an "image 1" read 1 and 2
 * once joined.
 *
 * All of it or none: when a file does not fit within the limits, the draft comes back as it was with
 * the files that stood in the way. Half a message would lose those files and leave a placeholder in
 * the text that names nothing, so whoever asked keeps the whole message until it fits.
 */
export function takeBackIntoDraft(
    current: ChatDraft,
    taken: Omit<ChatDraft, 'quote' | 'quoteSource'>,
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

    const alone = current.text.trim() === '';
    const text = alone ? taken.text : joinDraftText(taken.text, current.text);
    const attachments = [...taken.attachments, ...current.attachments];
    // A box that was emptied keeps its names, and a newer one would no longer be in the text that comes back.
    const names = { ...taken.referenceNames, ...(alone ? {} : current.referenceNames) };

    const imageRefs = validImageRefs(
        text,
        [...(taken.imageRefs ?? []), ...(alone ? [] : shiftImageRefs(current.imageRefs ?? [], text.length - current.text.length))],
        attachments
    );

    return {
        draft: {
            text,
            mentions: union(taken.mentions, current.mentions),
            skills: union(taken.skills, current.skills),
            chats: union(taken.chats, current.chats),
            attachments,
            quote: current.quote,
            quoteSource: current.quoteSource,
            references: union(taken.references, current.references),
            ...(Object.keys(names).length === 0 ? {} : { referenceNames: names }),
            ...(imageRefs.length === 0 ? {} : { imageRefs })
        },
        rejected: []
    };
}

// The blank lines a text opens with, which say nothing; the indentation of the first line that holds something is not among them.
const BLANK_LINES_BEFORE = /^(?:[ \t]*\r?\n)+/;

/*
 * A text with a label in it, as it leaves. Indentation on its first line stays where it means
 * something: four columns are code, where a label is text and names nothing, and a list marker
 * counts the lines under it from where it stands. That is how the draft was read when its files were
 * numbered and put in order, so cut off, a label would name another file, or one where it named
 * none, to everyone who reads the message. Anything less, the blank lines before it and the white
 * space after it change nothing a reader sees.
 */
function trimmedAsRead(text: string): string {
    const body = text.replace(BLANK_LINES_BEFORE, '').trimEnd();
    let column = 0;
    let at = 0;

    for (; at < body.length; at++) {
        if (body[at] === ' ') {
            column += 1;
        } else if (body[at] === '\t') {
            column += 4 - (column % 4);
        } else {
            break;
        }
    }

    return column >= 4 || /[-+*0-9]/.test(body.charAt(at)) ? body : body.trimStart();
}

// A whole label, as a person or a pill wrote it. Half of one (`[Image #`, `[File #N]`) is plain text and leaves trimmed.
const LABEL = /\[(?:Image|File) #[1-9][0-9]{0,2}\]/;

/*
 * The text of a draft as it leaves: pills as the wire's labels, without the white space around it,
 * under its quote. The one text both the length limit counts and the send hands over, so the two
 * never disagree.
 *
 * A text that holds a label keeps the indentation its reading rests on (`trimmedAsRead`), whoever
 * wrote that label. A message taken back from the queue holds the labels it had in code as plain
 * characters, with no pill on them: they were code because of that indentation, and they must be
 * code again when the message is sent a second time. A text without a label leaves trimmed, byte for
 * byte as it always did.
 */
export function outgoingText(draft: ChatDraft): string {
    const { text } = toWire(draft);

    return withQuote(draft.quote, LABEL.test(text) ? trimmedAsRead(text) : text.trim());
}

/*
 * A message that comes back to the box (one the host did not take, or one taken out of the queue)
 * goes back as the draft it was, pills and files included, above what was typed since. Its quote is
 * the draft's quote again, unless another one was picked meanwhile: then it stays with its text as
 * the blockquote it was sent as. When its files do not fit beside the ones added since, nothing is
 * joined and they come back rejected: the caller keeps the whole message apart rather than lose them.
 */
export function giveBackUnsent(
    current: ChatDraft,
    unsent: ChatDraft,
    reserved: ReservedRoom = NO_ROOM_RESERVED
): { draft: ChatDraft; rejected: Array<{ name: string; reason: string }> } {
    const ownQuote = current.quote === '';
    const text = ownQuote ? unsent.text : withQuote(unsent.quote, unsent.text);

    const merged = takeBackIntoDraft(
        current,
        {
            ...unsent,
            text,
            ...(unsent.imageRefs === undefined ? {} : { imageRefs: shiftImageRefs(unsent.imageRefs, text.length - unsent.text.length) })
        },
        reserved
    );

    if (merged.rejected.length > 0) {
        return merged;
    }

    // Into an empty box it is the draft it was, with nothing to join.
    if (isEmptyDraft(current)) {
        return { draft: unsent, rejected: [] };
    }

    return ownQuote ? { draft: { ...merged.draft, quote: unsent.quote, quoteSource: unsent.quoteSource }, rejected: merged.rejected } : merged;
}

type DraftTaker = (text: string) => void;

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
    // Appended, so the ranges of what was there still stand; a label in the offered text names nothing here.
    writeDraft(chatId, { ...current, text: joinDraftText(current.text, text) });
}
