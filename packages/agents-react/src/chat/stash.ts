import { ChatQuoteSchema } from '@adecore/agent-contracts';
import { shortcut } from '@adecore/ui';
import { isRecord } from '@adecore/utils/record';
import { persistedJson } from '../persisted-json';
import { chatStorageKey, chatStorageLegacyKeys, createChatStore, onChatStorageConfiguration } from '../storage';
import { uploadBytes } from './attachments';
import { EMPTY_DRAFT, isEmptyDraft, joinDrafts, type ChatDraft } from './drafts';
import { toWire } from './image-refs';
import { quotedBody, validDraftQuotes, type DraftQuote } from './quote';

/* Puts the draft away, or takes the last one back on an empty box. */
export const STASH_SHORTCUT = shortcut('Mod+S');

function storageKey(): string {
    return chatStorageKey('stash');
}

// Past this the list is an archive nobody reads; the oldest entry makes room for a new one.
export const STASH_LIMIT = 20;

/* What was attached when the prompt was put away. The bytes are not kept, only what they were. */
interface StashedAttachment {
    name: string;
    mime: string;
    size: number;
}

export interface StashedPrompt {
    id: string;
    text: string;
    mentions: string[];
    skills: string[];
    /* Chats of the project picked with `@`; an entry from before this field has none. */
    chats: string[];
    attachments: StashedAttachment[];
    /* The quotes in the text, as a draft holds them. */
    quotes?: DraftQuote[];
    /* The chat a prompt with quotes was put away in, the only one where they still lead to their reply. */
    chatId?: string;
    createdAt: number;
    /* Views and nodes of the project picked with `#`; an entry from before this field has none. */
    references: string[];
    /* How the text spells each of `chats` and `references`, by id; an entry from before this field goes by their current names. */
    referenceNames?: Record<string, string>;
}

function strings(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

function namesIn(value: unknown): Pick<StashedPrompt, 'referenceNames'> {
    if (!isRecord(value)) {
        return {};
    }

    return { referenceNames: Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) };
}

function attachments(value: unknown): StashedAttachment[] {
    if (!Array.isArray(value)) {
        return [];
    }

    return value.filter(isRecord).map((entry) => ({
        name: typeof entry.name === 'string' ? entry.name : '',
        mime: typeof entry.mime === 'string' ? entry.mime : '',
        size: typeof entry.size === 'number' ? entry.size : 0
    }));
}

/* The text and quotes of an entry. One from before `quotes` held a single quote apart from its text, which answers it. */
function quotedText(entry: Record<string, unknown> & { text: string }): Pick<StashedPrompt, 'text' | 'quotes' | 'chatId'> {
    const { text, quote, chatId } = entry;

    if (isRecord(quote) && typeof quote.text === 'string' && typeof quote.chatId === 'string' && typeof quote.itemId === 'string') {
        return { ...quotedBody(quote.text, quote.itemId, { text }), chatId: quote.chatId };
    }

    const read = ChatQuoteSchema.array().safeParse(entry.quotes);
    const quotes = read.success ? validDraftQuotes(text, read.data) : [];

    return { text, ...(quotes.length === 0 ? {} : { quotes, ...(typeof chatId === 'string' ? { chatId } : {}) }) };
}

/* Only the fields we know today, so anything an older or a broken write left behind falls away here. */
export function parseStash(raw: string | null): StashedPrompt[] {
    if (raw === null) {
        return [];
    }

    try {
        const stored: unknown = JSON.parse(raw);

        if (!Array.isArray(stored)) {
            return [];
        }

        return stored
            .filter(isRecord)
            .filter((entry): entry is Record<string, unknown> & { text: string } => typeof entry.id === 'string' && typeof entry.text === 'string')
            .map((entry) => ({
                id: entry.id as string,
                ...quotedText(entry),
                mentions: strings(entry.mentions),
                skills: strings(entry.skills),
                chats: strings(entry.chats),
                attachments: attachments(entry.attachments),
                createdAt: typeof entry.createdAt === 'number' ? entry.createdAt : 0,
                references: strings(entry.references),
                ...namesIn(entry.referenceNames)
            }))
            .slice(0, STASH_LIMIT);
    } catch {
        return [];
    }
}

/* Newest first, capped: the entry that has been waiting longest is the one nobody comes back for. */
export function withStashed(prompts: StashedPrompt[], entry: StashedPrompt): StashedPrompt[] {
    return [entry, ...prompts].slice(0, STASH_LIMIT);
}

/* What a draft looks like on the shelf; null when there is nothing worth putting there. */
export function stashedFrom(draft: ChatDraft, id: string, now: number, chatId: string): StashedPrompt | null {
    if (isEmptyDraft(draft)) {
        return null;
    }

    // The shelf keeps no file, so a pill has nothing to point at there: it is put away as the label a person can read.
    const { text, quotes, attachments: files } = toWire(draft);

    return {
        id,
        text,
        ...(quotes === undefined ? {} : { quotes: validDraftQuotes(text, quotes), chatId }),
        mentions: [...draft.mentions],
        skills: [...draft.skills],
        chats: [...draft.chats],
        attachments: files.map((attachment) => ({ name: attachment.name, mime: attachment.mime, size: uploadBytes(attachment) })),
        createdAt: now,
        references: [...draft.references],
        ...(draft.referenceNames === undefined ? {} : { referenceNames: { ...draft.referenceNames } })
    };
}

/* The limit of `chats` in a send. */
export const STASH_CHATS_LIMIT = 16;

/*
 * The attached chats a composer may take back: the ones it can still reference, never its own chat, in the
 * order they were picked. `dropped` counts the chats left out because the project no longer has them.
 */
export function restorableChats(stashed: readonly string[], referable: ReadonlySet<string>, chatId: string): { chats: string[]; dropped: number } {
    const others = stashed.filter((id) => id !== chatId);
    const chats = others.filter((id) => referable.has(id));

    return { chats: chats.slice(0, STASH_CHATS_LIMIT), dropped: others.length - chats.length };
}

/*
 * The draft once a stashed prompt came back into it: that prompt in an empty box, and under what was
 * typed in any other. Its quotes lead back to their replies only in the chat it came from.
 */
export function unstashInto(current: ChatDraft, prompt: StashedPrompt, chats: readonly string[], chatId: string): ChatDraft {
    const quotes = prompt.quotes?.map(({ source, ...quote }) => (source === undefined || prompt.chatId !== chatId ? quote : { ...quote, source }));

    // A label in a stashed text names no file of the box, so it brings none and always fits.
    const { draft } = joinDrafts(current, {
        ...EMPTY_DRAFT,
        text: prompt.text,
        mentions: prompt.mentions,
        skills: prompt.skills,
        chats: [...chats],
        references: prompt.references,
        ...(prompt.referenceNames === undefined ? {} : { referenceNames: prompt.referenceNames }),
        ...(quotes === undefined ? {} : { quotes })
    });

    return { ...draft, chats: draft.chats.slice(0, STASH_CHATS_LIMIT) };
}

const storage = persistedJson<StashedPrompt[]>(storageKey, parseStash, [], () => chatStorageLegacyKeys('stash'));

// Prompts put away here that storage had no room for. Only this window knows them, until a later write takes them along.
let refused: StashedPrompt[] = [];

// What storage held when it last answered. A read that fails says nothing about the prompts, so they stay as they were.
let known: StashedPrompt[] = [];

/* The stash as every window left it, with what only this one holds. */
function currentStash(stored: StashedPrompt[]): StashedPrompt[] {
    const own = refused.filter((entry) => !stored.some((other) => other.id === entry.id));

    return own.length === 0 ? stored : [...own, ...stored].sort((left, right) => right.createdAt - left.createdAt).slice(0, STASH_LIMIT);
}

/* Prompts put aside for later can move to another chat, so the shelf is shared across chats. */
export const useStash = createChatStore<{ prompts: StashedPrompt[] }>(
    () => ({ prompts: [] }),
    (store) => {
        known = storage.stored() ?? [];
        store.setState({ prompts: currentStash(known) });
    }
);

/* Where the stash is kept, which an app with more than one window of the same origin listens for. */
export let CHAT_STASH_KEY = storageKey();

onChatStorageConfiguration(() => {
    CHAT_STASH_KEY = storageKey();
});

/* Reads the stash again, once another window of the same origin wrote it. */
export function reloadStash(): void {
    known = storage.stored() ?? known;
    useStash.setState({ prompts: currentStash(known) });
}

/* Changes the stash as storage holds it now, since another window may have put a prompt there that this one never read. */
function change(next: (prompts: StashedPrompt[]) => StashedPrompt[]): void {
    const stored = storage.stored();
    known = stored ?? known;

    const prompts = next(currentStash(known));
    useStash.setState({ prompts });

    // Without an answer there may be prompts nobody here knows of, which a write would take away.
    if (stored !== null && storage.write(prompts)) {
        refused = [];
        known = prompts;

        return;
    }

    refused = prompts.filter((entry) => !known.some((other) => other.id === entry.id));
}

/* Puts a draft on the shelf; false when the composer held nothing to put there. */
export function stashDraft(draft: ChatDraft, chatId: string): boolean {
    const entry = stashedFrom(draft, `stash-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, Date.now(), chatId);

    if (!entry) {
        return false;
    }

    change((prompts) => withStashed(prompts, entry));

    return true;
}

export function forgetStashed(id: string): void {
    change((prompts) => prompts.filter((entry) => entry.id !== id));
}
