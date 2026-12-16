import {
    attachmentTokenRanges,
    fileToken,
    imageToken,
    imageTokenRanges,
    isChatImage,
    mentionOrder,
    numberedFiles,
    numberedImages,
    type ChatAttachmentKind,
    type ChatAttachmentUpload
} from '@adecore/agent-contracts';

/*
 * A file named in a draft is a marked range over this readable text, never a pattern the text is
 * searched for: only a range makes a pill, so typing the same characters never does. It stays in the
 * composer: what leaves goes through `toWire`, which writes the wire's label in its place. A picture
 * and any other file each have a text of their own, so a range that lost its file still reads right.
 */
export const IMAGE_PLACEHOLDER = '[image]';
export const FILE_PLACEHOLDER = '[file]';
export const PLACEHOLDERS: readonly string[] = [IMAGE_PLACEHOLDER, FILE_PLACEHOLDER];

export function kindOf(upload: { mime: string }): ChatAttachmentKind {
    return isChatImage(upload) ? 'image' : 'file';
}

/* The text a pill of this upload covers in a draft. */
export function placeholderOf(upload: { mime: string }): string {
    return isChatImage(upload) ? IMAGE_PLACEHOLDER : FILE_PLACEHOLDER;
}

/* The wire's label for the n-th attachment of a kind. */
export function tokenOf(kind: ChatAttachmentKind, n: number): string {
    return kind === 'image' ? imageToken(n) : fileToken(n);
}

/*
 * Where a draft's text names a file: UTF-16 offsets over the placeholder of its kind, `to` exclusive,
 * and the key of the upload. The name dates from when only a picture could be named; a stored draft
 * keeps its ranges under it.
 */
export interface ImageRef {
    from: number;
    to: number;
    key: string;
}

/* The files a draft carries and where its text names one, as the editor reports them. */
export interface DraftImages {
    attachments: readonly ChatAttachmentUpload[];
    refs: readonly ImageRef[];
}

/* A range as a stored draft keeps it: the place of its upload among the stored files, since a key only lives as long as the page. */
export interface StoredImageRef {
    from: number;
    to: number;
    at: number;
}

export interface DraftPill extends ImageRef {
    upload: ChatAttachmentUpload;
    kind: ChatAttachmentKind;
    /* 1-based among the files of its kind, the number the wire's label gets. */
    n: number;
    /* False in code or a quote, where the label stays text after the send and the draft draws it as text too. */
    pill: boolean;
}

interface NamedImages {
    /* The ranges that hold, in reading order. */
    refs: ImageRef[];
    /*
     * The ranges among them that name a file: the ones outside code, quotes and links, where the
     * wire's reader draws the label as a pill. A range in code or a quote keeps its file and is sent
     * as the label, but it is text to everyone who reads the message, so it is no mention here either.
     */
    named: ReadonlySet<ImageRef>;
    uploads: Map<string, ChatAttachmentUpload>;
    /* Every file in the order the wire takes it: by first mention, pictures and other files as one list, then the ones the text never names. */
    order: ChatAttachmentUpload[];
    /* The number of each file among the ones of its kind in that order, which is what its label counts. */
    numbers: Map<string, number>;
    /* How many ranges name each file, by its key; a file the text never names is absent. */
    times: Map<string, number>;
    /* What the editor and the strip draw from this, made the first time either asks. */
    pills?: readonly DraftPill[];
    files?: readonly DraftFile[];
}

// Keyed by the upload itself, as its thumbnail is: two screenshots of one name are two objects and so two pictures.
const keys = new WeakMap<ChatAttachmentUpload, string>();
let minted = 0;

/* The upload's own key for as long as the page holds it. Never an index or a name, and never written anywhere. */
export function uploadKey(upload: ChatAttachmentUpload): string {
    let key = keys.get(upload);

    if (key === undefined) {
        minted += 1;
        key = `upload-${minted}`;
        keys.set(upload, key);
    }

    return key;
}

/*
 * A text as the editor holds it, where every line end is one line feed, with its ranges moved along.
 * A message can come back with the line ends of another machine, and a range counted over those
 * would stand past the text the editor draws. The same objects when the text holds no other line end.
 */
export function withLineFeeds<T extends { from: number; to: number }>(text: string, refs: readonly T[] = []): { text: string; refs: readonly T[] } {
    if (!text.includes('\r')) {
        return { text, refs };
    }

    // Where a carriage return goes with the line feed after it; one that stands alone becomes a line feed in its place.
    const dropped: number[] = [];

    for (let at = text.indexOf('\r\n'); at >= 0; at = text.indexOf('\r\n', at + 2)) {
        dropped.push(at);
    }

    let before = 0;

    const moved = [...refs]
        .sort((a, b) => a.from - b.from)
        .map((ref) => {
            while (before < dropped.length && dropped[before]! < ref.from) {
                before++;
            }

            return before === 0 ? ref : { ...ref, from: ref.from - before, to: ref.to - before };
        });

    return { text: text.replace(/\r\n?/g, '\n'), refs: moved };
}

/* The ranges that still stand: over the placeholder of its kind, on a file the draft holds, in reading order and apart. */
export function validImageRefs(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): ImageRef[] {
    if (refs.length === 0) {
        return [];
    }

    const uploads = new Map(attachments.map((upload) => [uploadKey(upload), upload]));
    const valid: ImageRef[] = [];
    let end = 0;

    for (const ref of [...refs].sort((a, b) => a.from - b.from)) {
        const upload = uploads.get(ref.key);

        if (ref.from < end || upload === undefined || ref.to <= ref.from || text.slice(ref.from, ref.to) !== placeholderOf(upload)) {
            continue;
        }

        valid.push(ref);
        end = ref.to;
    }

    return valid;
}

function analyzed(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): NamedImages {
    const valid = validImageRefs(text, refs, attachments);
    const uploads = new Map(attachments.map((upload) => [uploadKey(upload), upload]));
    // Where a label stands decides whether it names a file, not its kind or its number: every range as one label, read by the wire's own reader.
    const probe = labeled(text, valid, () => imageToken(1));
    const drawn = new Set(valid.length === 0 ? [] : imageTokenRanges(probe.text, 1).map((range) => range.from));
    const mentions = valid.filter((_, index) => drawn.has(probe.starts[index]!));
    const order = mentionOrder(
        mentions.map((ref) => uploads.get(ref.key)!),
        attachments
    );
    const numbers = new Map<string, number>();
    const times = new Map<string, number>();

    for (const ofKind of [numberedImages(order), numberedFiles(order)]) {
        ofKind.forEach((upload, index) => numbers.set(uploadKey(upload), index + 1));
    }

    for (const ref of mentions) {
        times.set(ref.key, (times.get(ref.key) ?? 0) + 1);
    }

    return { refs: valid, named: new Set(mentions), uploads, order, numbers, times };
}

interface Analysis {
    text: string;
    attachments: readonly ChatAttachmentUpload[];
    named: NamedImages;
}

// By the list of ranges, which the editor replaces whenever one of them changes, so an analysis goes with the draft it was made for.
const analyses = new WeakMap<readonly ImageRef[], Analysis[]>();

/*
 * What a draft names, read once per version of it. The editor asks for its pills, the strip for its
 * files and a step of the history for its numbers, each several times between two keys, and the label
 * reader behind all of them walks the whole text. A version is the text, the list of ranges and the
 * list of files as the editor hands them out: the same lists until something in them changes. The one
 * a change started on and the one it left are both kept, since a step asks about both.
 */
function namedImages(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): NamedImages {
    // Without a range there is nothing to read, and a shared empty list would keep the files of whichever draft asked last.
    if (refs.length === 0) {
        return analyzed(text, refs, attachments);
    }

    const kept = analyses.get(refs) ?? [];
    const known = kept.find((entry) => entry.attachments === attachments && entry.text === text);

    if (known !== undefined) {
        return known.named;
    }

    const named = analyzed(text, refs, attachments);
    analyses.set(refs, [{ text, attachments, named }, ...kept.slice(0, 1)]);

    return named;
}

/* The number of each file of a draft among the ones of its kind, by its key: the place of its first mention, then the ones the text never names. */
export function imageNumbers(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): Map<string, number> {
    return namedImages(text, refs, attachments).numbers;
}

function labeled(text: string, refs: readonly ImageRef[], labelOf: (key: string) => string): { text: string; starts: number[] } {
    const starts: number[] = [];
    let out = '';
    let cursor = 0;

    for (const ref of refs) {
        out += text.slice(cursor, ref.from);
        starts.push(out.length);
        out += labelOf(ref.key);
        cursor = ref.to;
    }

    return { text: out + text.slice(cursor), starts };
}

/*
 * The one way out of the composer: every range becomes the wire's label for its file, and the named
 * files go first in the order of their first mention, so the N-th picture of the message is the one
 * `[Image #N]` names and the N-th other file the one `[File #N]` names. Only a range outside code
 * and quotes names one, as only there the label is read as a pill; that keeps the order the same
 * when the message comes back in. A draft without a range leaves exactly as it is. No key or range
 * is in what this returns.
 */
export function toWire(draft: { text: string; attachments: readonly ChatAttachmentUpload[]; imageRefs?: readonly ImageRef[] }): {
    text: string;
    attachments: ChatAttachmentUpload[];
} {
    const named = namedImages(draft.text, draft.imageRefs ?? [], draft.attachments);

    if (named.refs.length === 0) {
        return { text: draft.text, attachments: draft.attachments as ChatAttachmentUpload[] };
    }

    const label = (key: string): string => tokenOf(kindOf(named.uploads.get(key)!), named.numbers.get(key)!);

    return { text: labeled(draft.text, named.refs, label).text, attachments: named.order };
}

/*
 * The one way in, for a message that comes with its own files: one taken back from the queue, opened
 * to edit, or refused by the host. Every label the wire would draw as a pill becomes a range on
 * the upload it counts to. Text from anywhere else (an offer, the stash, the prompt history) never
 * goes through here, so a label in it stays text beside whatever the draft already holds. The text
 * comes out with line feeds alone, as the editor holds it, so every range stands where it draws.
 */
export function fromWire(wire: string, attachments: readonly ChatAttachmentUpload[]): { text: string; imageRefs: ImageRef[] } {
    const text = withLineFeeds(wire).text;
    const images = numberedImages(attachments);
    const files = numberedFiles(attachments);
    const imageRefs: ImageRef[] = [];
    let out = '';
    let cursor = 0;

    for (const range of attachmentTokenRanges(text, { images: images.length, files: files.length })) {
        const upload = (range.kind === 'image' ? images : files)[range.n - 1]!;
        const placeholder = placeholderOf(upload);

        out += text.slice(cursor, range.from);
        imageRefs.push({ from: out.length, to: out.length + placeholder.length, key: uploadKey(upload) });
        out += placeholder;
        cursor = range.to;
    }

    return { text: out + text.slice(cursor), imageRefs };
}

/*
 * The ranges of a draft with what each draws: its file, its number, and whether the label would be
 * a pill once sent. The wire's own reader decides that, so the draft never shows a pill the
 * transcript would draw as text. A range that is none counts as no mention: its file is numbered
 * with the ones the text never names, which is the number its label is sent with.
 */
export function draftPills(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): readonly DraftPill[] {
    const named = namedImages(text, refs, attachments);

    named.pills ??= named.refs.map((ref) => {
        const upload = named.uploads.get(ref.key)!;

        return { ...ref, upload, kind: kindOf(upload), n: named.numbers.get(ref.key)!, pill: named.named.has(ref) };
    });

    return named.pills;
}

/* A file of a draft as its strip shows it. */
export interface DraftFile {
    upload: ChatAttachmentUpload;
    key: string;
    kind: ChatAttachmentKind;
    /* The number it has in the text, among the files of its kind. */
    n: number;
    /* How many places in the text name it. */
    times: number;
}

/* The files of a draft in the order they are sent in, each with its number and how often the text names it. */
export function draftFiles(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): readonly DraftFile[] {
    const named = namedImages(text, refs, attachments);

    named.files ??= (named.refs.length === 0 ? attachments : named.order).map((upload) => {
        const key = uploadKey(upload);

        return { upload, key, kind: kindOf(upload), n: named.numbers.get(key)!, times: named.times.get(key) ?? 0 };
    });

    return named.files;
}

export function shiftImageRefs(refs: readonly ImageRef[], by: number): ImageRef[] {
    return by === 0 ? [...refs] : refs.map((ref) => ({ ...ref, from: ref.from + by, to: ref.to + by }));
}

/* The ranges of a draft as its stored record keeps them, beside the files they point into. */
export function storedImageRefs(draft: { text: string; attachments: readonly ChatAttachmentUpload[]; imageRefs?: readonly ImageRef[] }): StoredImageRef[] {
    const keyed = draft.attachments.map(uploadKey);

    return validImageRefs(draft.text, draft.imageRefs ?? [], draft.attachments).map((ref) => ({ from: ref.from, to: ref.to, at: keyed.indexOf(ref.key) }));
}

/* The ranges a stored record held, on the uploads just read from it. Anything that no longer fits its text or its files is dropped. */
export function restoredImageRefs(text: string, stored: unknown, attachments: readonly ChatAttachmentUpload[]): ImageRef[] {
    if (!Array.isArray(stored)) {
        return [];
    }

    const refs: ImageRef[] = [];

    for (const entry of stored as Array<Partial<StoredImageRef> | null>) {
        const upload = typeof entry?.at === 'number' ? attachments[entry.at] : undefined;

        if (upload !== undefined && typeof entry?.from === 'number' && typeof entry.to === 'number') {
            refs.push({ from: entry.from, to: entry.to, key: uploadKey(upload) });
        }
    }

    return validImageRefs(text, refs, attachments);
}
