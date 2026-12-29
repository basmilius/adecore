import { CHAT_ATTACHMENTS_MAX_BYTES, CHAT_ATTACHMENTS_MAX_COUNT, type ChatAttachmentUpload } from '@adecore/agent-contracts';
import type { ChatAttachmentKind } from '@adecore/agent-contracts';
import { invertedEffects, isolateHistory } from '@codemirror/commands';
import {
    EditorSelection,
    EditorState,
    MapMode,
    StateEffect,
    StateField,
    type ChangeDesc,
    type Extension,
    Transaction,
    type ChangeSpec,
    type Text,
    type TransactionSpec
} from '@codemirror/state';
import { checkAttachmentLimits, uploadBytes, type AttachmentCheck, type IncomingFile } from '../../attachments';
import {
    draftPills,
    imageNumbers,
    kindOf,
    PLACEHOLDERS,
    uploadKey,
    validImageRefs,
    withLineFeeds,
    type DraftImages,
    type DraftPill,
    type ImageRef
} from '../../image-refs';
import { sameItems } from '../../logic/same-items';
import type { DraftQuote } from '../../quote';
import { externalChange } from './external-change';
import { quotesOf, sameQuoteList, setQuotes } from './quote-field';

/*
 * A place held in the text for files that are still being read. It is no text and no step of the
 * history. It holds their room as well: how many files and how many bytes the draft has promised
 * them, which nothing else may take while the place stands.
 */
export interface PendingImport {
    id: string;
    from: number;
    to: number;
    count: number;
    bytes: number;
}

/*
 * The files of a draft and the places its text names one at. The editor is where they live: a range
 * moves with every change of the text, and a file a person takes out leaves in the same step of the
 * history as the text that named it, so one undo brings both back.
 */
export interface ImageDraftState {
    uploads: readonly ChatAttachmentUpload[];
    /* In reading order, each over the placeholder of its file's kind. */
    refs: readonly ImageRef[];
    /* The uploads a person took out, which an undo finds here by key. No more than a draft may hold, the oldest goes first. */
    bin: readonly ChatAttachmentUpload[];
    pending: readonly PendingImport[];
}

const EMPTY: ImageDraftState = { uploads: [], refs: [], bin: [], pending: [] };

function mapRef(ref: ImageRef, changes: ChangeDesc): ImageRef | null {
    const from = changes.mapPos(ref.from, 1);
    const to = changes.mapPos(ref.to, -1);

    // A pill is whole or gone: a change that reached into its text left no range.
    if (to - from !== ref.to - ref.from) {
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
 * lets go of everything an undo held. `replaced` says this is another draft than the one before, not
 * the same one with more in it: the places held for files still being read belonged to that one and
 * go with it, so a file read late never lands in a message it was not pasted into.
 */
export const setImages = StateEffect.define<{
    uploads: readonly ChatAttachmentUpload[];
    refs: readonly ImageRef[] | null;
    fresh: boolean;
    replaced?: boolean;
}>();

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

/*
 * A held place after a change. A caret's place stays before what is typed at it, so the files land
 * where the caret was. `behind` is for a place held later at the spot where an earlier one just took
 * its files: that one goes behind them, so two pastes in a row keep their order.
 *
 * A place over a selection holds exactly that selection and never grows: text put in at either edge
 * of it, typed by a person or put above it by a message that came back, stays outside and is never
 * replaced. It replaces the selection only while that is as it was. Once the selection itself was
 * changed, the place is the point where it began and replaces nothing.
 */
function mapPending(pending: PendingImport, changes: ChangeDesc, behind = false): PendingImport | null {
    if (behind) {
        const at = changes.mapPos(pending.from, 1);

        return { ...pending, from: at, to: at };
    }

    if (pending.to === pending.from) {
        const at = changes.mapPos(pending.from, -1, MapMode.TrackDel);

        // Text deleted around the place took the place with it.
        return at === null ? null : at === pending.from ? pending : { ...pending, from: at, to: at };
    }

    let touched = false;
    let swallowed = false;

    changes.iterChangedRanges((fromA, toA) => {
        touched ||= fromA < pending.to && toA > pending.from;
        swallowed ||= fromA < pending.from && toA > pending.to;
    });

    // Deleted together with the text on both sides of it, as a caret's place would be.
    if (swallowed) {
        return null;
    }

    if (touched) {
        const at = changes.mapPos(pending.from, -1);

        return { ...pending, from: at, to: at };
    }

    const from = changes.mapPos(pending.from, 1);
    const to = changes.mapPos(pending.to, -1);

    return from === pending.from && to === pending.to ? pending : { ...pending, from, to };
}

interface TextSpan {
    from: number;
    to: number;
}

function mapRefs(refs: readonly ImageRef[], changes: ChangeDesc, doc: Text): readonly ImageRef[] {
    let changed = false;
    const mapped: ImageRef[] = [];

    for (const ref of refs) {
        const next = mapRef(ref, changes);

        if (next === null || !PLACEHOLDERS.includes(doc.sliceString(next.from, next.to))) {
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
function touchedPlaceholders(doc: Text, changes: ChangeDesc, side: 'old' | 'new'): TextSpan[] {
    // By where each starts: the placeholders of the two kinds never start at the same place.
    const found = new Map<number, number>();
    const reach = Math.max(...PLACEHOLDERS.map((placeholder) => placeholder.length)) - 1;

    changes.iterChangedRanges((fromA, toA, fromB, toB) => {
        const from = side === 'old' ? fromA : fromB;
        const to = side === 'old' ? toA : toB;
        const start = Math.max(0, from - reach);
        const text = doc.sliceString(start, Math.min(doc.length, to + reach));

        for (const placeholder of PLACEHOLDERS) {
            for (let at = text.indexOf(placeholder); at >= 0; at = text.indexOf(placeholder, at + 1)) {
                const pos = start + at;

                // Inside the change or cut by it; one that only borders it is untouched.
                if (pos < Math.max(to, from + 1) && pos + placeholder.length > from && !(from === to && pos === from)) {
                    found.set(pos, pos + placeholder.length);
                }
            }
        }
    });

    return [...found].map(([from, to]) => ({ from, to })).sort((a, b) => a.from - b.from);
}

/*
 * A selection dragged to another place in the text is one change that deletes and inserts the same
 * text. Each placeholder it put in is what the placeholder at the same place in what it took out was:
 * a pill of its file, or text a person typed that only reads like one.
 */
function movedRefs(before: readonly ImageRef[], after: readonly ImageRef[], tr: Transaction): readonly ImageRef[] {
    const was = touchedPlaceholders(tr.startState.doc, tr.changes, 'old').map(({ from }) => before.find((ref) => ref.from === from)?.key ?? null);
    const now = touchedPlaceholders(tr.newDoc, tr.changes, 'new');

    if (was.length !== now.length || !was.some((key) => key !== null)) {
        return after;
    }

    const landed = now.flatMap(({ from, to }, index) =>
        was[index] === null || after.some((ref) => ref.from === from) ? [] : [{ from, to, key: was[index]! }]
    );

    return landed.length === 0 ? after : [...after, ...landed].sort((a, b) => a.from - b.from);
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
            // The places whose files this very change puts in.
            const taken = pending.filter((entry) => tr.effects.some((effect) => effect.is(releaseImport) && effect.value === entry.id));

            const mapped = pending.flatMap((entry, index) => {
                const behind = taken.some((first) => pending.indexOf(first) < index && entry.from >= first.from && entry.from <= first.to);

                return mapPending(entry, tr.changes, behind) ?? [];
            });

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
            }

            if (effect.value.replaced === true) {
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
                    : places.flatMap(({ from, to }, index) => (revive[index] === null ? [] : [{ from, to, key: revive[index]! }]));

            if (remove.length > 0 || revived.length > 0) {
                refs = standing([...refs.filter((ref) => !remove.includes(ref.key)), ...revived], doc, uploads);
            }
        } else if (effect.is(reserveImport)) {
            pending = [...pending.filter((entry) => entry.id !== effect.value.id), effect.value];
        } else if (effect.is(releaseImport)) {
            pending = effect.value === null ? [] : pending.filter((entry) => entry.id !== effect.value);
        }
    }

    // A person's own edit that takes away the last mention of a file takes the file with it. A file nothing named stays through any edit.
    if (!fromHistory && tr.annotation(externalChange) !== true && refs !== value.refs) {
        const after = mentioned(refs);
        const left = uploads.filter((upload) => mentioned(value.refs).has(uploadKey(upload)) && !after.has(uploadKey(upload)));

        if (left.length > 0) {
            // In code or a quote a range is the label as text and no mention, so the file it stood for was loose already and stays.
            const named = new Set(
                draftPills(tr.startState.doc.toString(), value.refs, value.uploads)
                    .filter((pill) => pill.pill)
                    .map((pill) => pill.key)
            );

            const gone = left.filter((upload) => named.has(uploadKey(upload)));
            uploads = gone.length === 0 ? uploads : uploads.filter((upload) => !gone.includes(upload));
        }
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
    const start = tr.startState.field(imageDraft);
    // Not `tr.state`: the history asks while that state is still being made.
    const end = nextImages(start, tr);

    if (end.uploads === start.uploads && end.refs === start.refs) {
        return [];
    }

    const remove = end.uploads.filter((upload) => !start.uploads.includes(upload)).map(uploadKey);
    const restore = start.uploads.flatMap((upload, index) => (end.uploads.includes(upload) ? [] : [{ key: uploadKey(upload), index }]));
    const touched = start.refs.length === 0 ? [] : touchedPlaceholders(tr.startState.doc, tr.changes, 'old');
    const was = touched.map(({ from }) => start.refs.find((ref) => ref.from === from)?.key ?? null);
    const revive = was.some((key) => key !== null) ? was : [];

    return remove.length === 0 && restore.length === 0 && revive.length === 0 ? [] : [changeImages.of({ restore, revive, remove })];
});

/*
 * A step that adds or takes a file or a pill stands alone in the history. The editor would otherwise
 * join it with the typing or the delete beside it, and what an undo then puts back would no longer be
 * the text this one step took, which is how its pills are found again.
 */
const ownStep = EditorState.transactionExtender.of((tr) => {
    if (tr.annotation(Transaction.addToHistory) === false || (!tr.docChanged && tr.effects.length === 0)) {
        return null;
    }

    const start = tr.startState.field(imageDraft);
    const end = nextImages(start, tr);
    const same = end.uploads === start.uploads && end.refs.length === start.refs.length && end.refs.every((ref, index) => ref.key === start.refs[index]!.key);

    return same ? null : { annotations: isolateHistory.of('full') };
});

/* A selection never ends inside a pill: a caret steps to its end, and a range takes the whole of it. */
const wholePills = EditorState.transactionFilter.of((tr) => {
    if (tr.selection === undefined && !tr.docChanged) {
        return tr;
    }

    const { refs } = nextImages(tr.startState.field(imageDraft), tr);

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
    return [imageDraft, undoable, ownStep, wholePills];
}

export function imagesOf(state: EditorState): ImageDraftState {
    return state.field(imageDraft, false) ?? EMPTY;
}

/*
 * The room of a draft that is taken: the files it holds and the ones promised to a place that is
 * held for files still being read. `without` leaves out one place, for the files that take it now.
 */
export function roomTaken(state: EditorState, without?: string): { count: number; bytes: number } {
    const { uploads, pending } = imagesOf(state);
    const room = { count: uploads.length, bytes: uploads.reduce((bytes, upload) => bytes + uploadBytes(upload), 0) };

    for (const place of pending) {
        if (place.id !== without) {
            room.count += place.count;
            room.bytes += place.bytes;
        }
    }

    return room;
}

/*
 * Which of these files the draft still has room for. The one count every way into a draft asks:
 * files a person adds, files a paste or an undo brings back, and files that were read and now take
 * the place held for them. Each sees what the draft holds and what it promised, so no two of them
 * give the same room away.
 */
export function checkDraftRoom<T extends IncomingFile>(state: EditorState, incoming: T[], without?: string): AttachmentCheck<T> {
    const taken = roomTaken(state, without);

    return checkAttachmentLimits(taken.count, incoming, taken.bytes);
}

/* What each range draws, with its number: a pill, or the label as text where it stands in code or a quote. */
export function pillsOf(state: EditorState): readonly DraftPill[] {
    const { refs, uploads } = imagesOf(state);

    return refs.length === 0 ? [] : draftPills(state.doc.toString(), refs, uploads);
}

/* A draft as it is set from outside the editor. `refs` is null unless the draft set them itself. */
interface OutsideDraft {
    text: string;
    attachments: readonly ChatAttachmentUpload[];
    refs: readonly ImageRef[] | null;
    /* As `refs`: null leaves the quotes the editor holds where they stand. */
    quotes?: readonly DraftQuote[] | null;
}

/* The one span that differs, so everything before and after it keeps its place and the ranges there stand. */
function changedSpan(from: string, to: string): ChangeSpec | null {
    if (from === to) {
        return null;
    }

    const shared = Math.min(from.length, to.length);
    let start = 0;

    while (start < shared && from.charCodeAt(start) === to.charCodeAt(start)) {
        start++;
    }

    let endFrom = from.length;
    let endTo = to.length;

    while (endFrom > start && endTo > start && from.charCodeAt(endFrom - 1) === to.charCodeAt(endTo - 1)) {
        endFrom--;
        endTo--;
    }

    return { from: start, to: endFrom, insert: to.slice(start, endTo) };
}

/*
 * The transaction that brings the editor in line with a draft set from outside, or null when it is.
 * It is no step of the history. `fresh` says the draft was replaced, not added to: its files were
 * taken away, its ranges were set, or nothing is left. The history starts anew then, so no undo
 * reaches back into the draft that was there. `replaced` is for whoever knows it is another draft
 * altogether, which also lets go of the places held for files that were being read into the old one.
 */
export function syncFromOutside(state: EditorState, draft: OutsideDraft, replaced = false): { spec: TransactionSpec; fresh: boolean } | null {
    const current = imagesOf(state);
    const doc = state.doc.toString();
    // The editor reads every line end as a line feed, so the text and its ranges are brought to that before either is compared or set.
    const outside = withLineFeeds(draft.text, draft.refs ?? []);
    const span = changedSpan(doc, outside.text);
    const changes = span === null ? null : state.changes(span);
    const files = !sameItems(current.uploads, draft.attachments);
    const emptied = outside.text === '' && draft.attachments.length === 0 && (doc !== '' || current.uploads.length > 0);
    // Ranges handed in that the editor already holds over the same text set nothing.
    const refs = draft.refs === null || (changes === null && sameRefs(outside.refs, current.refs)) ? null : outside.refs;
    const quotes = draft.quotes ?? null;
    const quoted = quotes !== null && !(changes === null && sameQuoteList(quotes, quotesOf(state)));
    const fresh = replaced || emptied || refs !== null || quoted || current.uploads.some((upload) => !draft.attachments.includes(upload));

    if (changes === null && !files && !fresh) {
        return null;
    }

    return {
        spec: {
            // The end of the document the change leaves, never the length of a text counted somewhere else.
            ...(changes === null ? {} : { changes, selection: { anchor: changes.newLength } }),
            effects: [
                ...(files || fresh ? [setImages.of({ uploads: draft.attachments, refs, fresh, replaced })] : []),
                ...(quoted ? [setQuotes.of(quotes)] : [])
            ],
            annotations: [externalChange.of(true), Transaction.addToHistory.of(false)]
        },
        fresh
    };
}

/* Whether the editor holds the files, ranges and quotes a draft says it does. */
export function holdsImages(state: EditorState, images: DraftImages): boolean {
    const current = imagesOf(state);

    return sameItems(current.uploads, images.attachments) && sameRefs(current.refs, images.refs) && sameQuoteList(quotesOf(state), images.quotes ?? []);
}

export interface ImagesChange {
    /* The files that left, with the kind and number each had and how many places in the text named it. */
    removed: ReadonlyArray<{ upload: ChatAttachmentUpload; kind: ChatAttachmentKind; n: number; places: number }>;
    /* The files that lost a place in the text and are still named in others. */
    stillNamed: ReadonlyArray<{ upload: ChatAttachmentUpload; kind: ChatAttachmentKind; n: number; left: number }>;
    /* A person's own edit of the text, a file taken out by its own control, an undo or redo, or a draft set from outside. */
    by: 'edit' | 'file' | 'history' | 'outside';
}

export const NOTHING_CHANGED: ImagesChange = { removed: [], stillNamed: [], by: 'outside' };

/* What a step did to the files and pills of a draft, for whoever tells the person about it. */
export function imagesChange(before: EditorState, after: EditorState, transactions: readonly Transaction[]): ImagesChange {
    const start = imagesOf(before);
    const end = imagesOf(after);
    const numbers = imageNumbers(before.doc.toString(), start.refs, start.uploads);
    const places = (refs: readonly ImageRef[], upload: ChatAttachmentUpload): number => refs.filter((ref) => ref.key === uploadKey(upload)).length;

    const by = transactions.some((tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo'))
        ? 'history'
        : transactions.some((tr) => tr.isUserEvent('delete.attachment'))
          ? 'file'
          : 'edit';

    return {
        removed: start.uploads
            .filter((upload) => !end.uploads.includes(upload))
            .map((upload) => ({ upload, kind: kindOf(upload), n: numbers.get(uploadKey(upload))!, places: places(start.refs, upload) })),
        stillNamed: end.uploads.flatMap((upload) => {
            const left = places(end.refs, upload);

            return left > 0 && left < places(start.refs, upload) ? [{ upload, kind: kindOf(upload), n: numbers.get(uploadKey(upload))!, left }] : [];
        }),
        by
    };
}
