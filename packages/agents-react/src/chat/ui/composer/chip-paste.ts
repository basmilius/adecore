import type { EditorState, TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { Referable } from '../../../host/references';
import { checkAttachmentLimits, uploadBytes } from '../../attachments';
import type { ChatDraft } from '../../drafts';
import { placeholderOf, tokenOf, uploadKey, type ImageRef } from '../../image-refs';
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
import { withPillLabels } from '../chip-clipboard';
import { codeRanges } from './editor';
import { addImages, changeImages, imagesOf, pillsOf } from './image-field';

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

/* Where the labels of the copied pills stand in the copied text, each with the key of its upload. */
export interface ClipboardPills {
    text: string;
    pills: ImageRef[];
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
 * anywhere reads `[Image #2]` or `[File #1]`, and beside it the chips and the pills it holds. Null for a selection
 * that holds neither, which the editor copies itself.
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

    const raw = state.sliceDoc(from, to);
    const held = pillsOf(state).filter((pill) => pill.from >= from && pill.to <= to);
    const text = withPillLabels(
        raw,
        held.map((pill) => ({ from: pill.from - from, to: pill.to - from, n: pill.n, kind: pill.kind }))
    );

    const chips = clipboardChipsOf(text, tokenizeChips(text, draft.mentions, draft.skills, references));

    if (!hasClipboardChips(chips) && held.length === 0) {
        return null;
    }

    const pills: ImageRef[] = [];
    let grown = 0;

    // Each label stands where its pill stood, moved by how much the labels before it are longer than the placeholders they replaced.
    // Never searched for in the text: a label a person typed reads the same.
    for (const pill of held) {
        const length = tokenOf(pill.kind, pill.n).length;
        const at = pill.from - from + grown;

        pills.push({ from: at, to: at + length, key: pill.key });
        grown += length - (pill.to - pill.from);
    }

    return { chips, pills: { text, pills } };
}

export function writeClipboardPills(data: Pick<DataTransfer, 'setData'>, pills: ClipboardPills): void {
    data.setData('text/plain', pills.text);

    if (pills.pills.length > 0) {
        data.setData(IMAGE_PILLS_CLIPBOARD_TYPE, remember(pills));
    }
}

/*
 * The pills of a paste, or null when it has none, they were copied in another window, or its plain
 * text is no longer the text they were copied with. Whether a key still names a picture of this draft
 * is for the draft to say.
 */
export function readClipboardPills(data: Pick<DataTransfer, 'getData'>): ClipboardPills | null {
    const copy = remembered.get(data.getData(IMAGE_PILLS_CLIPBOARD_TYPE)) as ClipboardPills | string | undefined;
    const plain = data.getData('text/plain').replace(/\r\n/g, '\n');

    if (copy === undefined || typeof copy === 'string' || copy.text.replace(/\r\n/g, '\n') !== plain) {
        return null;
    }

    return { text: plain, pills: [...copy.pills].sort((a, b) => a.from - b.from) };
}

/*
 * A paste of copied pills into the draft they came from: each label whose file the draft holds, or
 * held until a cut took it, is a pill of that file again, so a copy names it twice and a cut moves
 * it. A label whose file is gone, or no longer fits, stays the text it is. Null when no label is a pill here.
 */
export function pastePills(state: EditorState, clip: ClipboardPills): TransactionSpec | null {
    const { uploads, bin } = imagesOf(state);
    const held = new Map(uploads.map((upload) => [uploadKey(upload), upload]));
    const wanted = bin.filter((upload) => clip.pills.some((pill) => pill.key === uploadKey(upload)));

    // A file a cut took only comes back while the draft has room for it; past that its label stays the text it is.
    const fits = checkAttachmentLimits(
        uploads.length,
        wanted.map((upload) => ({ name: upload.name, mime: upload.mime, bytes: uploadBytes(upload), upload })),
        uploads.reduce((bytes, upload) => bytes + uploadBytes(upload), 0)
    ).accepted;

    const binned = new Map(fits.map((entry) => [uploadKey(entry.upload), entry.upload]));
    const { from, to } = state.selection.main;
    const refs: ImageRef[] = [];
    const restore: Array<{ key: string; index: number }> = [];
    let text = '';
    let cursor = 0;

    for (const pill of clip.pills) {
        const upload = held.get(pill.key) ?? binned.get(pill.key);

        if (pill.from < cursor || upload === undefined) {
            continue;
        }

        const placeholder = placeholderOf(upload);

        if (!held.has(pill.key) && !restore.some((entry) => entry.key === pill.key)) {
            restore.push({ key: pill.key, index: uploads.length + restore.length });
        }

        text += clip.text.slice(cursor, pill.from);
        refs.push({ from: from + text.length, to: from + text.length + placeholder.length, key: pill.key });
        text += placeholder;
        cursor = pill.to;
    }

    if (refs.length === 0) {
        return null;
    }

    text += clip.text.slice(cursor);

    return {
        changes: { from, to, insert: text },
        effects: [changeImages.of({ restore, revive: [], remove: [] }), addImages.of({ uploads: [], refs })],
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
