import { imageToken, imageTokenRanges, isChatImage, mentionOrder, numberedImages, type ChatAttachmentUpload } from '@adecore/agent-contracts';

/*
 * A picture named in a draft is a marked range over this readable text, never a pattern the text is
 * searched for: only a range makes a pill, so typing the same characters never does. It stays in the
 * composer: what leaves goes through `toWire`, which writes the wire's label in its place.
 */
export const IMAGE_PLACEHOLDER = '[image]';

/* Where a draft's text names a picture: UTF-16 offsets over the placeholder, `to` exclusive, and the key of the upload. */
export interface ImageRef {
    from: number;
    to: number;
    key: string;
}

/* The files a draft carries and where its text names a picture, as the editor reports them. */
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
    /* 1-based, the number the wire's label gets. */
    n: number;
    /* False in code or a quote, where the label stays text after the send and the draft draws it as text too. */
    pill: boolean;
}

interface NamedImages {
    /* The ranges that hold, in reading order. */
    refs: ImageRef[];
    /*
     * The ranges among them that name a picture: the ones outside code and quotes, where the wire's
     * reader draws the label as a picture. A range in code or a quote keeps its file and is sent as
     * the label, but it is text to everyone who reads the message, so it is no mention here either.
     */
    named: ImageRef[];
    uploads: Map<string, ChatAttachmentUpload>;
    /* The pictures in the order the label counts them: by first mention, then the ones the text never names. */
    images: ChatAttachmentUpload[];
    numbers: Map<string, number>;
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

/* The ranges that still stand: over the placeholder, on a picture the draft holds, in reading order and apart. */
export function validImageRefs(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): ImageRef[] {
    if (refs.length === 0) {
        return [];
    }

    const images = new Set(numberedImages(attachments).map(uploadKey));
    const valid: ImageRef[] = [];
    let end = 0;

    for (const ref of [...refs].sort((a, b) => a.from - b.from)) {
        if (ref.from < end || ref.to - ref.from !== IMAGE_PLACEHOLDER.length || !images.has(ref.key) || text.slice(ref.from, ref.to) !== IMAGE_PLACEHOLDER) {
            continue;
        }

        valid.push(ref);
        end = ref.to;
    }

    return valid;
}

function namedImages(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): NamedImages {
    const valid = validImageRefs(text, refs, attachments);
    const uploads = new Map(attachments.map((upload) => [uploadKey(upload), upload]));
    // Where a label stands decides whether it is a picture, not its number: every range as one label, read by the wire's own reader.
    const probe = labeled(text, valid, () => 1);
    const drawn = new Set(valid.length === 0 ? [] : imageTokenRanges(probe.text, 1).map((range) => range.from));
    const named = valid.filter((_, index) => drawn.has(probe.starts[index]!));
    const images = mentionOrder(
        named.map((ref) => uploads.get(ref.key)!),
        numberedImages(attachments)
    );

    return { refs: valid, named, uploads, images, numbers: new Map(images.map((upload, index) => [uploadKey(upload), index + 1])) };
}

/* The number of each picture of a draft, by its key: the place of its first mention, then the pictures the text never names. */
export function imageNumbers(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): Map<string, number> {
    return namedImages(text, refs, attachments).numbers;
}

/* How often the text names each picture, by its key; a picture it never names is absent. A range in code or a quote names none. */
export function imageMentions(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): Map<string, number> {
    const counts = new Map<string, number>();

    for (const ref of namedImages(text, refs, attachments).named) {
        counts.set(ref.key, (counts.get(ref.key) ?? 0) + 1);
    }

    return counts;
}

function labeled(text: string, refs: readonly ImageRef[], numberOf: (key: string) => number): { text: string; starts: number[] } {
    const starts: number[] = [];
    let out = '';
    let cursor = 0;

    for (const ref of refs) {
        out += text.slice(cursor, ref.from);
        starts.push(out.length);
        out += imageToken(numberOf(ref.key));
        cursor = ref.to;
    }

    return { text: out + text.slice(cursor), starts };
}

/* The files in the order the wire takes them: the named pictures by first mention, then every other file as the draft holds it. */
function wireOrder(named: NamedImages, attachments: readonly ChatAttachmentUpload[]): ChatAttachmentUpload[] {
    const mentioned = named.images.slice(0, new Set(named.named.map((ref) => ref.key)).size);

    return [...mentioned, ...attachments.filter((upload) => !mentioned.includes(upload))];
}

/*
 * The one way out of the composer: every range becomes the wire's label for its picture, and the
 * named pictures go first in the order of their first mention, so the N-th picture of the message is
 * the one `[Image #N]` names. Only a range outside code and quotes names one, as only there the label
 * is read as a picture; that keeps the order the same when the message comes back in. A draft without
 * a range leaves exactly as it is. No key or range is in what this returns.
 */
export function toWire(draft: { text: string; attachments: readonly ChatAttachmentUpload[]; imageRefs?: readonly ImageRef[] }): {
    text: string;
    attachments: ChatAttachmentUpload[];
} {
    const named = namedImages(draft.text, draft.imageRefs ?? [], draft.attachments);

    if (named.refs.length === 0) {
        return { text: draft.text, attachments: draft.attachments as ChatAttachmentUpload[] };
    }

    return { text: labeled(draft.text, named.refs, (key) => named.numbers.get(key)!).text, attachments: wireOrder(named, draft.attachments) };
}

/* The files of a draft in the order `toWire` hands them over, which is the order its strip shows them in. */
export function attachmentsInWireOrder(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): ChatAttachmentUpload[] {
    const named = namedImages(text, refs, attachments);

    return named.refs.length === 0 ? [...attachments] : wireOrder(named, attachments);
}

/*
 * The one way in, for a message that comes with its own files: one taken back from the queue, opened
 * to edit, or refused by the host. Every label the wire would draw as a picture becomes a range on
 * the upload it counts to. Text from anywhere else (an offer, the stash, the prompt history) never
 * goes through here, so a label in it stays text beside whatever the draft already holds.
 */
export function fromWire(text: string, attachments: readonly ChatAttachmentUpload[]): { text: string; imageRefs: ImageRef[] } {
    const images = numberedImages(attachments);
    const imageRefs: ImageRef[] = [];
    let out = '';
    let cursor = 0;

    for (const range of imageTokenRanges(text, images.length)) {
        out += text.slice(cursor, range.from);
        imageRefs.push({ from: out.length, to: out.length + IMAGE_PLACEHOLDER.length, key: uploadKey(images[range.n - 1]!) });
        out += IMAGE_PLACEHOLDER;
        cursor = range.to;
    }

    return { text: out + text.slice(cursor), imageRefs };
}

/*
 * The ranges of a draft with what each draws: its picture, its number, and whether the label would be
 * a picture once sent. The wire's own reader decides that, so the draft never shows a pill the
 * transcript would draw as text. A range that is none counts as no mention: its picture is numbered
 * with the ones the text never names, which is the number its label is sent with.
 */
export function draftPills(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): DraftPill[] {
    const named = namedImages(text, refs, attachments);

    if (named.refs.length === 0) {
        return [];
    }

    return named.refs.map((ref) => ({ ...ref, upload: named.uploads.get(ref.key)!, n: named.numbers.get(ref.key)!, pill: named.named.includes(ref) }));
}

/* A file of a draft as its strip shows it. */
export interface DraftFile {
    upload: ChatAttachmentUpload;
    key: string;
    /* The number a picture has in the text; null for a file that is no picture. */
    n: number | null;
    /* How many places in the text name it. */
    times: number;
}

/* The files of a draft in the order they are sent in, each picture with its number and how often the text names it. */
export function draftFiles(text: string, refs: readonly ImageRef[], attachments: readonly ChatAttachmentUpload[]): DraftFile[] {
    const named = namedImages(text, refs, attachments);
    const ordered = named.refs.length === 0 ? attachments : wireOrder(named, attachments);

    return ordered.map((upload) => {
        const key = uploadKey(upload);

        return { upload, key, n: named.numbers.get(key) ?? null, times: named.named.filter((ref) => ref.key === key).length };
    });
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

        if (upload !== undefined && isChatImage(upload) && typeof entry?.from === 'number' && typeof entry.to === 'number') {
            refs.push({ from: entry.from, to: entry.to, key: uploadKey(upload) });
        }
    }

    return validImageRefs(text, refs, attachments);
}
