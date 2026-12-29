import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import type { EditorState, StateEffect, TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { Referable } from '../../../host/references';
import { uploadBytes } from '../../attachments';
import type { ChatDraft } from '../../drafts';
import { placeholderOf, rewritten, tokenOf, uploadKey, type ImageRef } from '../../image-refs';
import {
    chipRanges,
    clipboardChipsOf,
    hasClipboardChips,
    namedReferenceRanges,
    tokenizeChips,
    writeClipboardChips,
    type ClipboardChips,
    type ReferenceToken,
    type TextRange
} from '../../mentions';
import { movedQuotes, quotesAsMarkdown, type DraftQuote } from '../../quote';
import { codeRanges } from './editor';
import { addImages, changeImages, checkDraftRoom, imagesOf, pillsOf } from './image-field';
import { quotesOf, replaceWithPoints } from './quote-field';

/* What a composer knows of the chips a paste may make: the skills there are and what `#` points at. */
export interface PasteChoices {
    skills: readonly string[];
    referables: readonly Referable[];
    /* Ids the draft already points at, which win over another of the same name. */
    referenced: readonly string[];
    /* False for a CLI that does not read `@path`, which gets the text as it is. */
    mentions: boolean;
}

/*
 * The chips a plain paste spells between `from` and `to` of the text it landed in: `$name` for a skill
 * there is, `#Name` by the reply rule. Code spans and code blocks keep what they hold.
 */
export function pastedChipsIn(text: string, from: number, to: number, code: readonly TextRange[], choices: PasteChoices): ClipboardChips {
    const outside = [...code, { from: 0, to: from }, { from: to, to: text.length }];
    const skills = chipRanges(text, [], [...choices.skills], outside);
    const references = namedReferenceRanges(text, choices.referables, choices.referenced, outside);

    return clipboardChipsOf(
        text.slice(from, to),
        [...skills, ...references].map((range) =>
            range.kind === 'skill' ? { kind: 'skill', name: range.value } : { kind: 'reference', id: range.value, name: text.slice(range.from + 1, range.to) }
        )
    );
}

export function mayHoldChips(text: string): boolean {
    return /(^|[\s([{"'“‘])[$#]\p{L}/u.test(text);
}

/* The draft with the chips of a paste added, a chat beside the views and nodes as the picker keeps it. */
export function withPastedChips(draft: ChatDraft, chips: ClipboardChips, choices: PasteChoices): ChatDraft {
    const add = (ids: readonly string[], more: readonly string[]): string[] => [
        ...ids,
        ...more.filter((id, index) => !ids.includes(id) && more.indexOf(id) === index)
    ];

    const isChat = (token: ReferenceToken): boolean => choices.referables.some((item) => item.id === token.id && item.kind === 'chat');

    const chats = chips.references.filter(isChat);
    const references = chips.references.filter((token) => !isChat(token));

    return {
        ...draft,
        mentions: choices.mentions ? add(draft.mentions, chips.mentions) : draft.mentions,
        skills: add(draft.skills, chips.skills),
        chats: add(
            draft.chats,
            chats.map((token) => token.id)
        ),
        references: add(
            draft.references,
            references.map((token) => token.id)
        ),
        referenceNames:
            chips.references.length === 0
                ? draft.referenceNames
                : { ...draft.referenceNames, ...Object.fromEntries(chips.references.map((token) => [token.id, token.name])) }
    };
}

/*
 * Puts a paste in the editor and says which chips it brings: the ones it was copied with, or the ones
 * its plain text spells. Null when there are none, so the editor pastes it as it always does.
 */
export function pasteWithChips(view: EditorView, clip: string, copied: ClipboardChips | null, choices: PasteChoices): ClipboardChips | null {
    if (copied !== null && hasClipboardChips(copied)) {
        view.dispatch(view.state.replaceSelection(copied.text), { scrollIntoView: true, userEvent: 'input.paste' });

        return copied;
    }

    if (!mayHoldChips(clip)) {
        return null;
    }

    const from = view.state.selection.main.from;
    const inserted = view.state.replaceSelection(clip);
    const state = view.state.update(inserted).state;
    const to = state.selection.main.head;
    const found = pastedChipsIn(state.doc.toString(), from, to, codeRanges(state), choices);

    if (!hasClipboardChips(found)) {
        return null;
    }

    view.dispatch(inserted, { scrollIntoView: true, userEvent: 'input.paste' });

    return found;
}

/* Beside the plain text of a copy from a composer: the files its pills name, for a paste into the same draft. */
export const IMAGE_PILLS_CLIPBOARD_TYPE = 'application/x-adecore-image-pills';

/*
 * What a copy from a composer holds beside its plain text: the text as the draft has it, where the labels of its pills
 * stand in it, in its order and each with the key of its upload, and the quotes in it.
 */
export interface ClipboardPills {
    text: string;
    pills: ImageRef[];
    quotes?: DraftQuote[];
    /* The plain text, where that is not `text`: with quotes it is the Markdown a message with them is. */
    plain?: string;
}

let page: string | null = null;

// A token is only good in the page that made it: another window has a memory of its own.
function pageOrigin(): string {
    page ??= `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

    return page;
}

// As many copies as anyone pastes back from; the oldest makes room.
const REMEMBERED = 8;
const remembered = new Map<string, unknown>();
let tokens = 0;

/*
 * What a copy or a drag of pills stands for stays in this page's memory, and the clipboard carries
 * only a token for it. No key of an upload and no range leaves the page that way, and a token from
 * another window finds nothing here.
 */
function remember(value: unknown): string {
    tokens += 1;
    const token = `${pageOrigin()}:${tokens}`;
    remembered.set(token, value);

    for (const oldest of remembered.keys()) {
        if (remembered.size <= REMEMBERED) {
            break;
        }

        remembered.delete(oldest);
    }

    return token;
}

/* What a file dragged out of the strip carries: a token for its key, which only the draft it came from knows. */
export const IMAGE_PILL_DRAG_TYPE = 'application/x-adecore-image-pill';

export function writeImagePillDrag(data: Pick<DataTransfer, 'setData'>, key: string): void {
    data.setData(IMAGE_PILL_DRAG_TYPE, remember(key));
}

/* The key a drag stands for, or null when it carries none or comes from another window. */
export function readImagePillDrag(data: Pick<DataTransfer, 'getData'>): string | null {
    const key = remembered.get(data.getData(IMAGE_PILL_DRAG_TYPE));

    return typeof key === 'string' ? key : null;
}

/*
 * What a selection in the editor copies: its text with every pill as the wire's label, so a paste
 * anywhere reads `[Image #2]` or `[File #1]`, its questions as blockquotes, and beside it the chips, the pills and the
 * quotes it holds. Null for a selection that holds none of them, which the editor copies itself.
 */
export function copiedFromEditor(
    state: EditorState,
    draft: Pick<ChatDraft, 'mentions' | 'skills'>,
    references: readonly ReferenceToken[]
): { chips: ClipboardChips; pills: ClipboardPills } | null {
    const { from, to } = state.selection.main;

    if (from === to) {
        return null;
    }

    const held = pillsOf(state).filter((pill) => pill.from >= from && pill.to <= to);
    const labels = held.map((pill) => tokenOf(pill.kind, pill.n));
    // Placed by where each pill stood, never searched for in the text: a label a person typed reads the same.
    const copy = rewritten(
        state.sliceDoc(from, to),
        held.map((pill) => ({ from: pill.from - from, to: pill.to - from })),
        (index) => labels[index]!
    );

    const { quotes } = movedQuotes(
        quotesOf(state).filter((quote) => from <= quote.from && quote.to < to),
        (place) => copy.at(Math.min(place, to) - from)
    );

    const plain = quotes === undefined ? copy.text : quotesAsMarkdown({ text: copy.text, quotes }, { all: true }).text;
    const chips = clipboardChipsOf(plain, tokenizeChips(plain, draft.mentions, draft.skills, references));

    if (!hasClipboardChips(chips) && held.length === 0 && quotes === undefined) {
        return null;
    }

    const pills = held.map((pill, index) => {
        const start = copy.at(pill.from - from);

        return { from: start, to: start + labels[index]!.length, key: pill.key };
    });

    return { chips, pills: { text: copy.text, pills, ...(quotes === undefined ? {} : { quotes, plain }) } };
}

export function writeClipboardPills(data: Pick<DataTransfer, 'setData'>, pills: ClipboardPills): void {
    data.setData('text/plain', pills.plain ?? pills.text);

    if (pills.pills.length > 0 || pills.quotes !== undefined) {
        data.setData(IMAGE_PILLS_CLIPBOARD_TYPE, remember(pills));
    }
}

/*
 * The pills and quotes of a paste, or null when it has none, they were copied in another window, or its plain
 * text is no longer the text they were copied with. Whether a key still names a picture of this draft
 * is for the draft to say.
 */
export function readClipboardPills(data: Pick<DataTransfer, 'getData'>): ClipboardPills | null {
    const copy = remembered.get(data.getData(IMAGE_PILLS_CLIPBOARD_TYPE)) as ClipboardPills | string | undefined;
    const plain = data.getData('text/plain').replace(/\r\n/g, '\n');

    if (copy === undefined || typeof copy === 'string' || (copy.plain ?? copy.text) !== plain) {
        return null;
    }

    return copy;
}

/*
 * A paste of copied pills into the draft they came from: each label whose file the draft holds, or
 * held until a cut took it, is a pill of that file again, so a copy names it twice and a cut moves
 * it. A label whose file is gone, or no longer fits, stays the text it is, and a quote is one again. Null when
 * the paste is plain text here.
 */
export function pastePills(state: EditorState, clip: ClipboardPills): TransactionSpec | null {
    const { uploads, bin } = imagesOf(state);
    const held = new Map(uploads.map((upload) => [uploadKey(upload), upload]));
    const wanted = bin.filter((upload) => clip.pills.some((pill) => pill.key === uploadKey(upload)));

    // A file a cut took only comes back while the draft has room for it, beside what it holds and what it promised to
    // files still being read; past that its label stays the text it is.
    const fits = checkDraftRoom(
        state,
        wanted.map((upload) => ({ name: upload.name, mime: upload.mime, bytes: uploadBytes(upload), upload }))
    ).accepted;

    const binned = new Map(fits.map((entry) => [uploadKey(entry.upload), entry.upload]));
    const { from, to } = state.selection.main;
    const uploadOf = (pill: ImageRef): ChatAttachmentUpload | undefined => held.get(pill.key) ?? binned.get(pill.key);
    const pills = clip.pills.filter((pill) => uploadOf(pill) !== undefined);

    if (pills.length === 0 && clip.quotes === undefined) {
        return null;
    }

    const placeholders = pills.map((pill) => placeholderOf(uploadOf(pill)!));
    const { text, at } = rewritten(clip.text, pills, (index) => placeholders[index]!);
    const back = [...new Set(pills.map((pill) => pill.key))].filter((key) => !held.has(key));
    const restore = back.map((key, index) => ({ key, index: uploads.length + index }));

    const effects = (start: number): Array<StateEffect<unknown>> => {
        const refs = pills.map((pill, index) => {
            const place = start + at(pill.from);

            return { from: place, to: place + placeholders[index]!.length, key: pill.key };
        });

        return refs.length === 0 ? [] : [changeImages.of({ restore, revive: [], remove: [] }), addImages.of({ uploads: [], refs })];
    };

    if (clip.quotes !== undefined) {
        return replaceWithPoints(state, { text, ...movedQuotes(clip.quotes, at) }, effects);
    }

    return {
        changes: { from, to, insert: text },
        effects: effects(from),
        selection: { anchor: from + text.length },
        scrollIntoView: true,
        userEvent: 'input.paste'
    };
}

/* A copy or a cut of a selection that holds chips or pills, which carries them beside its text. False leaves it to the editor. */
export function copyWithChipsFromEditor(
    event: ClipboardEvent,
    view: EditorView,
    draft: Pick<ChatDraft, 'mentions' | 'skills'>,
    references: readonly ReferenceToken[]
): boolean {
    const copied = event.clipboardData === null ? null : copiedFromEditor(view.state, draft, references);

    if (copied === null || event.clipboardData === null) {
        return false;
    }

    if (hasClipboardChips(copied.chips)) {
        writeClipboardChips(event.clipboardData, copied.chips);
    }

    writeClipboardPills(event.clipboardData, copied.pills);
    event.preventDefault();

    // A draft that cannot be written to still copies; a cut takes nothing out of it.
    if (event.type === 'cut' && !view.state.readOnly) {
        const { from, to } = view.state.selection.main;
        view.dispatch({ changes: { from, to }, scrollIntoView: true, userEvent: 'delete.cut' });
    }

    return true;
}
