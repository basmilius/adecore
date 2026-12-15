import { CHAT_ATTACHMENTS_MAX_BYTES, CHAT_ATTACHMENTS_MAX_COUNT, type ChatAttachmentUpload } from '@adecore/agent-contracts';
import { invertedEffects } from '@codemirror/commands';
import {
    Annotation,
    EditorSelection,
    EditorState,
    MapMode,
    StateEffect,
    StateField,
    type ChangeDesc,
    type Extension,
    type Text,
    type Transaction
} from '@codemirror/state';
import { uploadBytes } from '../../attachments';
import { draftPills, IMAGE_PLACEHOLDER, uploadKey, validImageRefs, type DraftPill, type ImageRef } from '../../image-refs';

/* Marks a transaction that brings the editor in line with a value set from outside, so it is not reported back. */
export const externalChange = Annotation.define<boolean>();

/* A place held in the text for files that are still being read. It is no text and no step of the history. */
export interface PendingImport {
    id: string;
    from: number;
    to: number;
}

/*
 * The files of a draft and the places its text names a picture at. The editor is where they live: a
 * range moves with every change of the text, and a picture a person takes out leaves in the same step
 * of the history as the text that named it, so one undo brings both back.
 */
export interface ImageDraftState {
    uploads: readonly ChatAttachmentUpload[];
    /* In reading order, each over the placeholder. */
    refs: readonly ImageRef[];
    /* The uploads a person took out, which an undo finds here by key. No more than a draft may hold, the oldest goes first. */
    bin: readonly ChatAttachmentUpload[];
    pending: readonly PendingImport[];
}

const EMPTY: ImageDraftState = { uploads: [], refs: [], bin: [], pending: [] };

function mapRef(ref: ImageRef, changes: ChangeDesc): ImageRef | null {
    const from = changes.mapPos(ref.from, 1);
    const to = changes.mapPos(ref.to, -1);

    if (to - from !== IMAGE_PLACEHOLDER.length) {
        return null;
    }

    return from === ref.from ? ref : { ...ref, from, to };
}

function mapRefList(refs: readonly ImageRef[], changes: ChangeDesc): ImageRef[] {
    return refs.flatMap((ref) => mapRef(ref, changes) ?? []);
}

/*
 * The state as it comes in from the draft: all of its files, and its ranges when the draft set them
 * itself. `refs` is null when only the files changed, so the ranges the editor holds stay. `fresh`
 * says the draft was replaced rather than added to, which lets go of everything an undo held.
 */
export const setImages = StateEffect.define<{ uploads: readonly ChatAttachmentUpload[]; refs: readonly ImageRef[] | null; fresh: boolean }>();

/* A person's own addition: files, and the ranges that name them, in the document as the transaction leaves it. */
export const addImages = StateEffect.define<{ uploads: readonly ChatAttachmentUpload[]; refs: readonly ImageRef[] }>({
    map: (value, changes) => ({ uploads: value.uploads, refs: mapRefList(value.refs, changes) })
});

/*
 * A change by key, which is what the history keeps: it holds no file, only the key an upload in the
 * bin answers to, and no position. The history maps what it stores through later changes as if it
 * stood in the document of today, while an undo applies it to the document of then, so a position in
 * here would end up beside its text. `restore` puts uploads back where they stood and `remove` takes
 * uploads out with every range that names them. `revive` names, in reading order, what each
 * placeholder the transaction's own changes touch was: the key of its picture, or null for typed text.
 */
export const changeImages = StateEffect.define<{
    restore: ReadonlyArray<{ key: string; index: number }>;
    revive: ReadonlyArray<string | null>;
    remove: readonly string[];
}>();

export const reserveImport = StateEffect.define<PendingImport>({
    map: (value, changes) => mapPending(value, changes) ?? undefined
});

/* Lets go of the place held under an id, or of every place for null. */
export const releaseImport = StateEffect.define<string | null>();

function mapPending(pending: PendingImport, changes: ChangeDesc): PendingImport | null {
    const from = changes.mapPos(pending.from, -1, MapMode.TrackDel);
    const to = pending.to === pending.from ? from : changes.mapPos(pending.to, -1, MapMode.TrackDel);

    // Text deleted around the place took the place with it.
    if (from === null || to === null) {
        return null;
    }

    return from === pending.from && to === pending.to ? pending : { ...pending, from, to: Math.max(from, to) };
}

function mapRefs(refs: readonly ImageRef[], changes: ChangeDesc, doc: Text): readonly ImageRef[] {
    let changed = false;
    const mapped: ImageRef[] = [];

    for (const ref of refs) {
        const next = mapRef(ref, changes);

        if (next === null || doc.sliceString(next.from, next.to) !== IMAGE_PLACEHOLDER) {
            changed = true;

            continue;
        }

        changed ||= next !== ref;
        mapped.push(next);
    }

    return changed ? mapped : refs;
}

/*
 * Where the placeholders stand that a change touches, in reading order: in the document it started on
 * (`old`) or the one it leaves (`new`). A change and its undo touch the same ones, each on its own
 * side, which is how an undo finds the ranges to make again without a position kept anywhere.
 */
function touchedPlaceholders(doc: Text, changes: ChangeDesc, side: 'old' | 'new'): number[] {
    const found = new Set<number>();
    const reach = IMAGE_PLACEHOLDER.length - 1;

    changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        const from = side === 'old' ? fromA : fromB;
        const to = side === 'old' ? toA : toB;
        const start = Math.max(0, from - reach);
        const text = doc.sliceString(start, Math.min(doc.length, to + reach));

        for (let at = text.indexOf(IMAGE_PLACEHOLDER); at >= 0; at = text.indexOf(IMAGE_PLACEHOLDER, at + 1)) {
            const pos = start + at;

            // Inside the change or cut by it; one that only borders it is untouched.
            if (pos < Math.max(to, from + 1) && pos + IMAGE_PLACEHOLDER.length > from && !(from === to && pos === from)) {
                found.add(pos);
            }
        }
    });

    return [...found].sort((a, b) => a - b);
}

/*
 * A selection dragged to another place in the text is one change that deletes and inserts. The pills
 * in it are the placeholders it inserted, in the order it took them out.
 */
function movedRefs(before: readonly ImageRef[], after: readonly ImageRef[], tr: Transaction): readonly ImageRef[] {
    const lost = before.filter((ref) => mapRef(ref, tr.changes) === null);

    if (lost.length === 0) {
        return after;
    }

    const landed: number[] = [];

    tr.changes.iterChanges((_fromA, _toA, fromB, _toB, inserted) => {
        const text = inserted.toString();

        for (let at = text.indexOf(IMAGE_PLACEHOLDER); at >= 0; at = text.indexOf(IMAGE_PLACEHOLDER, at + IMAGE_PLACEHOLDER.length)) {
            landed.push(fromB + at);
        }
    });

    if (landed.length !== lost.length) {
        return after;
    }

    return [...after, ...landed.map((from, index) => ({ from, to: from + IMAGE_PLACEHOLDER.length, key: lost[index]!.key }))].sort((a, b) => a.from - b.from);
}

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
    return a.length === b.length && a.every((item, index) => item === b[index]);
}

function sameRefs(a: readonly ImageRef[], b: readonly ImageRef[]): boolean {
    return a.length === b.length && a.every((ref, index) => ref.from === b[index]!.from && ref.to === b[index]!.to && ref.key === b[index]!.key);
}

/* The ranges among `refs` that stand in `doc` on `uploads`; the list itself when all of them do, so a draft that hands it back is recognized. */
function standing(refs: readonly ImageRef[], doc: Text, uploads: readonly ChatAttachmentUpload[]): readonly ImageRef[] {
    const valid = validImageRefs(doc.toString(), refs, uploads);

    return sameRefs(valid, refs) ? refs : valid;
}

function binned(
    bin: readonly ChatAttachmentUpload[],
    before: readonly ChatAttachmentUpload[],
    after: readonly ChatAttachmentUpload[]
): readonly ChatAttachmentUpload[] {
    const out = before.filter((upload) => !after.includes(upload));
    const back = bin.some((upload) => after.includes(upload));

    if (out.length === 0 && !back) {
        return bin;
    }

    const next = [...bin.filter((upload) => !after.includes(upload) && !out.includes(upload)), ...out];
    let bytes = next.reduce((sum, upload) => sum + uploadBytes(upload), 0);

    while (next.length > CHAT_ATTACHMENTS_MAX_COUNT || (next.length > 0 && bytes > CHAT_ATTACHMENTS_MAX_BYTES)) {
        bytes -= uploadBytes(next.shift()!);
    }

    return next;
}

function mentioned(refs: readonly ImageRef[]): Set<string> {
    return new Set(refs.map((ref) => ref.key));
}

/* The state a transaction leaves, from the one it started on. Pure, so the filter and the history can ask before the editor does. */
function nextImages(value: ImageDraftState, tr: Transaction): ImageDraftState {
    const doc = tr.newDoc;
    const fromHistory = tr.isUserEvent('undo') || tr.isUserEvent('redo');
    let { uploads, refs, pending } = value;
    let bin: readonly ChatAttachmentUpload[] | null = value.bin;

    if (tr.docChanged) {
        refs = mapRefs(refs, tr.changes, doc);

        if (!fromHistory && tr.isUserEvent('move')) {
            refs = movedRefs(value.refs, refs, tr);
        }

        if (pending.length > 0) {
            const mapped = pending.flatMap((entry) => mapPending(entry, tr.changes) ?? []);
            pending = sameItems(mapped, pending) ? pending : mapped;
        }
    }

    for (const effect of tr.effects) {
        if (effect.is(setImages)) {
            const next = effect.value.uploads.filter((upload, index, all) => all.indexOf(upload) === index);
            uploads = sameItems(next, effect.value.uploads) ? effect.value.uploads : next;
            const kept = effect.value.refs ?? refs.filter((ref) => uploads.some((upload) => uploadKey(upload) === ref.key));
            refs = standing(effect.value.refs === null && kept.length === refs.length ? refs : kept, doc, uploads);

            if (effect.value.fresh) {
                bin = null;
                pending = [];
            }
        } else if (effect.is(addImages)) {
            const added = effect.value.uploads.filter((upload) => !uploads.includes(upload));
            uploads = added.length === 0 ? uploads : [...uploads, ...added];
            refs = effect.value.refs.length === 0 ? refs : standing([...refs, ...effect.value.refs], doc, uploads);
        } else if (effect.is(changeImages)) {
            const { restore, revive, remove } = effect.value;
            const next = uploads.filter((upload) => !remove.includes(uploadKey(upload)));

            for (const { key, index } of restore) {
                const upload = (bin ?? []).find((entry) => uploadKey(entry) === key);

                // An upload the bin let go of stays gone, and the ranges that named it come back as the text they cover.
                if (upload !== undefined && !next.includes(upload)) {
                    next.splice(Math.min(index, next.length), 0, upload);
                }
            }

            uploads = sameItems(next, uploads) ? uploads : next;
            const places = revive.length === 0 ? [] : touchedPlaceholders(doc, tr.changes, 'new');

            // Text that changed in between no longer lines up with what was taken out; it stays text then.
            const revived =
                places.length !== revive.length
                    ? []
                    : places.flatMap((from, index) => (revive[index] === null ? [] : [{ from, to: from + IMAGE_PLACEHOLDER.length, key: revive[index]! }]));

            if (remove.length > 0 || revived.length > 0) {
                refs = standing([...refs.filter((ref) => !remove.includes(ref.key)), ...revived], doc, uploads);
            }
        } else if (effect.is(reserveImport)) {
            pending = [...pending.filter((entry) => entry.id !== effect.value.id), effect.value];
        } else if (effect.is(releaseImport)) {
            pending = effect.value === null ? [] : pending.filter((entry) => entry.id !== effect.value);
        }
    }

    // A person's own edit that takes away the last mention of a picture takes the picture with it. A picture nothing named stays through any edit.
    if (!fromHistory && tr.annotation(externalChange) !== true && refs !== value.refs) {
        const before = mentioned(value.refs);
        const after = mentioned(refs);
        const kept = uploads.filter((upload) => !before.has(uploadKey(upload)) || after.has(uploadKey(upload)));

        uploads = kept.length === uploads.length ? uploads : kept;
    }

    bin = bin === null ? [] : binned(bin, value.uploads, uploads);

    if (uploads === value.uploads && refs === value.refs && bin === value.bin && pending === value.pending) {
        return value;
    }

    return { uploads, refs: sameRefs(refs, value.refs) ? value.refs : refs, bin: sameItems(bin, value.bin) ? value.bin : bin, pending };
}

const imageDraft = StateField.define<ImageDraftState>({
    create: () => EMPTY,
    update: nextImages
});

/*
 * What the history stores beside the text of a step: the uploads it took out, the ranges it unmade
 * and the uploads it added. A range it added needs nothing: it goes with its text.
 */
const undoable = invertedEffects.of((tr) => {
    const start = tr.startState.field(imageDraft, false);

    if (start === undefined) {
        return [];
    }

    // Not `tr.state`: the history asks while that state is still being made.
    const end = nextImages(start, tr);

    if (end.uploads === start.uploads && end.refs === start.refs) {
        return [];
    }

    const remove = end.uploads.filter((upload) => !start.uploads.includes(upload)).map(uploadKey);
    const restore = start.uploads.flatMap((upload, index) => (end.uploads.includes(upload) ? [] : [{ key: uploadKey(upload), index }]));
    const touched = start.refs.length === 0 ? [] : touchedPlaceholders(tr.startState.doc, tr.changes, 'old');
    const was = touched.map((from) => start.refs.find((ref) => ref.from === from)?.key ?? null);
    const revive = was.some((key) => key !== null) ? was : [];

    return remove.length === 0 && restore.length === 0 && revive.length === 0 ? [] : [changeImages.of({ restore, revive, remove })];
});

/* A selection never ends inside a pill: a caret steps to its end, and a range takes the whole of it. */
const wholePills = EditorState.transactionFilter.of((tr) => {
    const start = tr.startState.field(imageDraft, false);

    if (start === undefined || (tr.selection === undefined && !tr.docChanged)) {
        return tr;
    }

    const { refs } = nextImages(start, tr);

    if (refs.length === 0) {
        return tr;
    }

    const inside = (pos: number): ImageRef | undefined => refs.find((ref) => ref.from < pos && pos < ref.to);
    let moved = false;

    const ranges = tr.newSelection.ranges.map((range) => {
        const anchor = inside(range.anchor);
        const head = inside(range.head);

        if (anchor === undefined && head === undefined) {
            return range;
        }

        moved = true;

        if (range.empty) {
            return EditorSelection.cursor(head!.to);
        }

        const forward = range.anchor <= range.head;

        return EditorSelection.range(
            anchor === undefined ? range.anchor : forward ? anchor.from : anchor.to,
            head === undefined ? range.head : forward ? head.to : head.from
        );
    });

    return moved ? [tr, { selection: EditorSelection.create(ranges, tr.newSelection.mainIndex), sequential: true }] : tr;
});

/* The field with a draft's files and ranges, the history's side of it and the rule that keeps a pill whole. */
export function imageDraftExtension(): Extension {
    return [imageDraft, undoable, wholePills];
}

/* The same field, starting on a draft read from storage. */
export function imageDraftStartingOn(uploads: readonly ChatAttachmentUpload[], refs: readonly ImageRef[]): Extension {
    return imageDraft.init((state) => ({ ...EMPTY, uploads, refs: standing(refs, state.doc, uploads) }));
}

export function imagesOf(state: EditorState): ImageDraftState {
    return state.field(imageDraft, false) ?? EMPTY;
}

/* What each range draws, with its number: a pill, or the label as text where it stands in code or a quote. */
export function pillsOf(state: EditorState): DraftPill[] {
    const { refs, uploads } = imagesOf(state);

    return refs.length === 0 ? [] : draftPills(state.doc.toString(), refs, uploads);
}
