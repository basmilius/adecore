// A person can name a file they attached at its place in the sentence. On the wire that place is a
// readable label in the text: `[Image #N]` for a picture, where N counts the images among the
// message's attachments in their order, and `[File #N]` for any other file, where N counts the
// attachments that are no image. No field carries the link, so a machine or client that does not
// know a label still reads a plain sentence and the files as before.

// What a label names: a picture, or any attachment that is none.
export type ChatAttachmentKind = 'image' | 'file';

export interface ChatImageTokenRange {
    // UTF-16 offsets into the text, `to` exclusive.
    from: number;
    to: number;
    // 1-based, among the attachments of the message that are of the label's kind.
    n: number;
}

export interface ChatAttachmentTokenRange extends ChatImageTokenRange {
    kind: ChatAttachmentKind;
}

// Generous enough for any message the limits allow, small enough that a stray long number stays text.
const TOKEN = /\[(Image|File) #([1-9][0-9]{0,2})\]/g;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const QUOTE = /^ {0,3}>/;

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

// Every whole label that names one of `imageCount` images and stands outside code and quotes.
// Anything else, a number too high or a label inside a code block, stays text.
export function imageTokenRanges(text: string, imageCount: number): ChatImageTokenRange[] {
    return attachmentTokenRanges(text, { images: imageCount, files: 0 }).map(({ from, to, n }) => ({ from, to, n }));
}

// The labels of both kinds in reading order, each under the same rule: a whole label whose number
// names one of the attachments of its kind, outside code and quotes. The two kinds count apart, so
// `[Image #1]` and `[File #1]` can stand in one message.
export function attachmentTokenRanges(text: string, counts: { images: number; files: number }): ChatAttachmentTokenRange[] {
    const images = counts.images >= 1 && text.includes('[Image #');
    const files = counts.files >= 1 && text.includes('[File #');

    if (!images && !files) {
        return [];
    }

    const ranges: ChatAttachmentTokenRange[] = [];
    let fence: string | null = null;
    let offset = 0;

    for (const line of text.split('\n')) {
        const start = offset;
        offset += line.length + 1;
        const marker = FENCE.exec(line)?.[1];

        if (fence !== null) {
            if (marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) {
                fence = null;
            }

            continue;
        }

        if (marker !== undefined) {
            fence = marker;
            continue;
        }

        if (QUOTE.test(line)) {
            continue;
        }

        const code = inlineCode(line);

        for (const match of line.matchAll(TOKEN)) {
            const kind: ChatAttachmentKind = match[1] === 'Image' ? 'image' : 'file';
            const n = Number(match[2]);
            const from = match.index;
            const to = from + match[0].length;

            if (n > (kind === 'image' ? counts.images : counts.files) || code.some(([codeFrom, codeTo]) => from < codeTo && to > codeFrom)) {
                continue;
            }

            ranges.push({ from: start + from, to: start + to, n, kind });
        }
    }

    return ranges;
}

// The first mention of each item in reading order, then the ones the text never names: the order in
// which a draft hands its attachments to the wire. Pictures and files go through it as one list, so
// within each kind the label's number is the place in that list.
export function mentionOrder<T>(mentioned: readonly T[], all: readonly T[]): T[] {
    const order: T[] = [];

    for (const item of mentioned) {
        if (all.includes(item) && !order.includes(item)) {
            order.push(item);
        }
    }

    for (const item of all) {
        if (!order.includes(item)) {
            order.push(item);
        }
    }

    return order;
}

// Code spans of one line, as markdown pairs backtick runs of equal length. An unpaired run is text.
function inlineCode(line: string): Array<[number, number]> {
    const spans: Array<[number, number]> = [];
    let i = 0;

    while (i < line.length) {
        if (line[i] !== '`') {
            i++;
            continue;
        }

        let run = 1;

        while (line[i + run] === '`') {
            run++;
        }

        const fence = '`'.repeat(run);
        let close = line.indexOf(fence, i + run);

        while (close >= 0 && line[close + run] === '`') {
            let longer = close;

            while (line[longer] === '`') {
                longer++;
            }

            close = line.indexOf(fence, longer);
        }

        if (close < 0) {
            i += run;
            continue;
        }

        spans.push([i, close + run]);
        i = close + run;
    }

    return spans;
}
