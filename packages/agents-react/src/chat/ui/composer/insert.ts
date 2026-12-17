import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import { Transaction, type EditorState, type StateEffect, type TransactionSpec } from '@codemirror/state';
import { uploadBytes } from '../../attachments';
import { placeholderOf, uploadKey } from '../../image-refs';
import { addImages, changeImages, checkDraftRoom, imagesOf, releaseImport, reserveImport } from './image-field';

function isSpace(text: string): boolean {
    return /^\s/.test(text);
}

/*
 * Text an app puts in the draft, over the selection or at `at`, as if it were typed there. A space
 * keeps it apart from a word it would touch, and one after it at the end of the text lets the person
 * type on.
 */
export function insertAtSelection(state: EditorState, text: string, at?: number): TransactionSpec {
    if (text === '') {
        return {};
    }

    const place = at === undefined ? null : Math.max(0, Math.min(at, state.doc.length));
    const { from, to } = place === null ? state.selection.main : { from: place, to: place };
    const before = state.doc.sliceString(Math.max(0, from - 1), from);
    const after = state.doc.sliceString(to, to + 1);
    const lead = before !== '' && !isSpace(before) && !isSpace(text) ? ' ' : '';
    const trail = (after === '' || !isSpace(after)) && !/\s$/.test(text) ? ' ' : '';
    const insert = `${lead}${text}${trail}`;

    return { changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: 'input' };
}

/* A sigil typed at the caret, so the picker it opens reads what follows it: a word after it is pushed a space away. */
export function insertSigil(state: EditorState, sigil: string): TransactionSpec {
    const { from, to } = state.selection.main;
    const before = state.doc.sliceString(Math.max(0, from - 1), from);
    const after = state.doc.sliceString(to, to + 1);
    const lead = before !== '' && !isSpace(before) ? ' ' : '';
    const trail = after !== '' && !isSpace(after) ? ' ' : '';
    const caret = from + lead.length + sigil.length;

    return { changes: { from, to, insert: `${lead}${sigil}${trail}` }, selection: { anchor: caret }, scrollIntoView: true, userEvent: 'input' };
}

interface TextPlace {
    from: number;
    to: number;
}

/* The placeholders of pills as they go in over a place, a space apart from each other and from the words around them. */
function pillText(state: EditorState, place: TextPlace, placeholders: readonly string[]): { insert: string; starts: number[] } {
    const before = state.doc.sliceString(Math.max(0, place.from - 1), place.from);
    const after = state.doc.sliceString(place.to, place.to + 1);
    const lead = before !== '' && !isSpace(before) ? ' ' : '';
    const trail = after === '' || !isSpace(after) ? ' ' : '';
    const starts: number[] = [];
    let at = lead.length;

    for (const placeholder of placeholders) {
        starts.push(at);
        at += placeholder.length + 1;
    }

    return { insert: `${lead}${placeholders.join(' ')}${trail}`, starts };
}

function clamped(state: EditorState, place: TextPlace | number | null | undefined): TextPlace {
    const within = (pos: number): number => Math.max(0, Math.min(pos, state.doc.length));

    if (place === null || place === undefined) {
        return { from: state.selection.main.from, to: state.selection.main.to };
    }

    return typeof place === 'number' ? { from: within(place), to: within(place) } : { from: within(place.from), to: within(Math.max(place.from, place.to)) };
}

/*
 * Files a person adds to the draft: each gets a pill at the place, in the order given, a picture and
 * any other file alike. One step of the history, so one undo takes the pills and the files together.
 */
export function insertFiles(state: EditorState, uploads: readonly ChatAttachmentUpload[], at?: TextPlace | number | null): TransactionSpec {
    if (uploads.length === 0) {
        return { effects: addImages.of({ uploads, refs: [] }), userEvent: 'input.paste' };
    }

    const place = clamped(state, at);
    const placeholders = uploads.map(placeholderOf);
    const { insert, starts } = pillText(state, place, placeholders);

    const refs = uploads.map((upload, index) => ({
        from: place.from + starts[index]!,
        to: place.from + starts[index]! + placeholders[index]!.length,
        key: uploadKey(upload)
    }));

    return {
        changes: { from: place.from, to: place.to, insert },
        effects: addImages.of({ uploads, refs }),
        selection: { anchor: place.from + insert.length },
        scrollIntoView: true,
        userEvent: 'input.paste'
    };
}

/*
 * Names a file the draft already holds once more, at the place: another pill of the same file under
 * the same number. Null for a key the draft holds no file under.
 */
export function mentionImage(state: EditorState, key: string, at?: TextPlace | number | null): TransactionSpec | null {
    const upload = imagesOf(state).uploads.find((entry) => uploadKey(entry) === key);

    if (upload === undefined) {
        return null;
    }

    const place = clamped(state, at);
    const placeholder = placeholderOf(upload);
    const { insert, starts } = pillText(state, place, [placeholder]);
    const from = place.from + starts[0]!;

    return {
        changes: { from: place.from, to: place.to, insert },
        effects: addImages.of({ uploads: [], refs: [{ from, to: from + placeholder.length, key }] }),
        selection: { anchor: place.from + insert.length },
        scrollIntoView: true,
        userEvent: 'input'
    };
}

/*
 * Takes a file out of the draft with every pill that names it, as one step of the history: an undo
 * brings back the file and each pill where it stood. A space that kept a pill apart from the next word
 * goes with it. Null for a key the draft holds no file under.
 */
export function removeFile(state: EditorState, key: string): TransactionSpec | null {
    const { uploads, refs } = imagesOf(state);

    if (!uploads.some((upload) => uploadKey(upload) === key)) {
        return null;
    }

    const changes = refs
        .filter((ref) => ref.key === key)
        .map((ref) => {
            const before = state.doc.sliceString(Math.max(0, ref.from - 1), ref.from);
            const after = state.doc.sliceString(ref.to, ref.to + 1);

            return { from: ref.from, to: after === ' ' && (before === '' || isSpace(before)) ? ref.to + 1 : ref.to };
        });

    return { changes, effects: changeImages.of({ restore: [], revive: [], remove: [key] }), userEvent: 'delete.attachment' };
}

/*
 * Holds the place where files that are still being read will go, and the room they will take: how
 * many there are and their size. It is no text and no step of the history.
 */
export function reservePlace(
    state: EditorState,
    id: string,
    at?: TextPlace | number | null,
    room: { count: number; bytes: number } = { count: 0, bytes: 0 }
): TransactionSpec {
    return { effects: reserveImport.of({ id, ...clamped(state, at), ...room }), annotations: Transaction.addToHistory.of(false) };
}

export function releasePlace(id: string | null): TransactionSpec {
    return { effects: releaseImport.of(id), annotations: Transaction.addToHistory.of(false) };
}

/* The place held last, which is the one an undo lets go of while its files are still being read. */
export function lastPlaceHeld(state: EditorState): string | null {
    return imagesOf(state).pending.at(-1)?.id ?? null;
}

/*
 * Why files that were read cannot take the place held for them: the draft has no room for them after
 * all. A paste or an undo can bring a file back while they were read, and the room promised to the
 * place is then all that is left. Null when they fit, or when the place itself is gone.
 */
export function refusedAtPlaceHeld(state: EditorState, id: string, uploads: readonly ChatAttachmentUpload[]): { name: string; reason: string } | null {
    if (!imagesOf(state).pending.some((entry) => entry.id === id)) {
        return null;
    }

    const incoming = uploads.map((upload) => ({ name: upload.name, mime: upload.mime, bytes: uploadBytes(upload) }));

    return checkDraftRoom(state, incoming, id).rejected[0] ?? null;
}

/*
 * Puts the files that were read in at the place held for them, over what was selected there. Null when
 * the place is gone: it was let go of, the text around it was deleted, or the draft was replaced, and
 * files that come in late for it are dropped. Null as well when the draft has no room for all of them
 * (`refusedAtPlaceHeld`): none goes in then, and the draft stays as it is.
 */
export function insertAtPlaceHeld(state: EditorState, id: string, uploads: readonly ChatAttachmentUpload[]): TransactionSpec | null {
    const held = imagesOf(state).pending.find((entry) => entry.id === id);

    if (held === undefined || refusedAtPlaceHeld(state, id, uploads) !== null) {
        return null;
    }

    const { selection, scrollIntoView, ...spec } = insertFiles(state, uploads, held);
    const effects = [spec.effects as StateEffect<unknown>, releaseImport.of(id)];
    const caret = state.selection.main;

    // A person who typed on or moved away while the files were read keeps their caret where CodeMirror maps it.
    if (caret.from < held.from || caret.to > held.to) {
        return { ...spec, effects };
    }

    return { ...spec, effects, selection, scrollIntoView };
}
