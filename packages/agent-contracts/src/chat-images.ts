// A person can name a file they attached at its place in the sentence. On the wire that place is a
// readable label in the text: `[Image #N]` for a picture, where N counts the images among the
// message's attachments in their order, and `[File #N]` for any other file, where N counts the
// attachments that are no image. No field carries the link, so a machine or client that does not
// know a label still reads a plain sentence and the files as before.

// What a label names: a picture, or any attachment that is none.
export type ChatAttachmentKind = 'image' | 'file';

export interface ChatAttachmentTokenRange {
    // UTF-16 offsets into the text, `to` exclusive.
    from: number;
    to: number;
    // 1-based, among the attachments of the message that are of the label's kind.
    n: number;
    kind: ChatAttachmentKind;
}

// Generous enough for any message the limits allow, small enough that a stray long number stays text.
const TOKEN = /\[(Image|File) #([1-9][0-9]{0,2})\]/g;

export function imageToken(n: number): string {
    return `[Image #${n}]`;
}

export function fileToken(n: number): string {
    return `[File #${n}]`;
}

// What a client draws as a picture and counts for the label: HEIC and SVG count too, even where a
// provider cannot take them as an image block.
export function isChatImage({ mime }: { mime: string }): boolean {
    return mime.trim().toLowerCase().startsWith('image/');
}

// The images of a message in the order the label counts them.
export function numberedImages<T extends { mime: string }>(attachments: readonly T[]): T[] {
    return attachments.filter(isChatImage);
}

// The attachments that are no image, in the order the file label counts them. Every type counts,
// also one the client has no icon for and one without a known type.
export function numberedFiles<T extends { mime: string }>(attachments: readonly T[]): T[] {
    return attachments.filter((attachment) => !isChatImage(attachment));
}

/*
 * Every whole label in the text whose number names one of the attachments of its kind, in reading
 * order, wherever it stands. A label after a backslash that escapes its bracket is text. Whether
 * Markdown draws a label as text or as code, a quote or a link is for the reader that draws it.
 */
export function attachmentTokenRanges(text: string, counts: { images: number; files: number }): ChatAttachmentTokenRange[] {
    if ((counts.images < 1 || !text.includes('[Image #')) && (counts.files < 1 || !text.includes('[File #'))) {
        return [];
    }

    const ranges: ChatAttachmentTokenRange[] = [];

    for (const match of text.matchAll(TOKEN)) {
        const kind: ChatAttachmentKind = match[1] === 'Image' ? 'image' : 'file';
        const n = Number(match[2]);

        if (n <= (kind === 'image' ? counts.images : counts.files) && !escaped(text, match.index)) {
            ranges.push({ from: match.index, to: match.index + match[0].length, n, kind });
        }
    }

    return ranges;
}

// Whether an odd run of backslashes stands right before `at`, so the character there is taken literally.
function escaped(text: string, at: number): boolean {
    let before = at;

    while (before > 0 && text[before - 1] === '\\') {
        before--;
    }

    return (at - before) % 2 === 1;
}
