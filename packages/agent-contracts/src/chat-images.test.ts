import { describe, expect, test } from 'bun:test';
import { CHAT_ATTACHMENT_ORDER_CASES, CHAT_IMAGE_CASES } from './chat-images.cases.ts';
import { attachmentTokenRanges, fileToken, imageToken, imageTokenRanges, isChatImage, mentionOrder, numberedFiles, numberedImages } from './chat-images.ts';

describe('attachment labels', () => {
    test.each(CHAT_IMAGE_CASES.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        const images = numberedImages(entry.attachments);
        const files = numberedFiles(entry.attachments);
        const ranges = attachmentTokenRanges(entry.text, { images: images.length, files: files.length });
        const attachmentOf = (range: (typeof ranges)[number]) => entry.attachments.indexOf((range.kind === 'image' ? images : files)[range.n - 1]!);

        expect(ranges.map((range) => ({ ...range, attachment: attachmentOf(range) }))).toEqual(entry.expected);

        for (const range of ranges) {
            expect(entry.text.slice(range.from, range.to)).toBe(range.kind === 'image' ? imageToken(range.n) : fileToken(range.n));
        }

        // The reader of one kind sees exactly the labels of that kind.
        expect(imageTokenRanges(entry.text, images.length)).toEqual(
            ranges.filter((range) => range.kind === 'image').map(({ from, to, n }) => ({ from, to, n }))
        );
    });

    test('every attachment is a picture or a file, never both', () => {
        const attachments = [{ mime: 'image/png' }, { mime: 'application/pdf' }, { mime: '' }, { mime: 'IMAGE/HEIC' }, { mime: 'text/plain' }];

        expect(numberedImages(attachments)).toEqual([{ mime: 'image/png' }, { mime: 'IMAGE/HEIC' }]);
        expect(numberedFiles(attachments)).toEqual([{ mime: 'application/pdf' }, { mime: '' }, { mime: 'text/plain' }]);
    });

    test('a kind without attachments has no labels, whatever the other holds', () => {
        expect(attachmentTokenRanges('[Image #1] [File #1]', { images: 0, files: 1 })).toEqual([{ from: 11, to: 20, n: 1, kind: 'file' }]);
        expect(attachmentTokenRanges('[Image #1] [File #1]', { images: 1, files: 0 })).toEqual([{ from: 0, to: 10, n: 1, kind: 'image' }]);
        expect(attachmentTokenRanges('[Image #1] [File #1]', { images: 0, files: 0 })).toEqual([]);
    });

    test('a closing fence must match the opening one', () => {
        expect(imageTokenRanges('````\n```\n[Image #1]\n````\n[Image #1]', 1)).toEqual([{ from: 25, to: 35, n: 1 }]);
    });

    test('a code span closes only on a run of its own length', () => {
        expect(imageTokenRanges('``a ` [Image #1]`` [Image #1]', 1)).toEqual([{ from: 19, to: 29, n: 1 }]);
        expect(imageTokenRanges('an open ` tick and [Image #1]', 1)).toEqual([{ from: 19, to: 29, n: 1 }]);
    });

    test('a label right after an image token is its own range', () => {
        expect(imageTokenRanges('[Image #1][Image #2]', 2)).toEqual([
            { from: 0, to: 10, n: 1 },
            { from: 10, to: 20, n: 2 }
        ]);
    });

    test('pictures are any image type', () => {
        expect(isChatImage({ mime: 'IMAGE/HEIC' })).toBe(true);
        expect(isChatImage({ mime: 'image/svg+xml' })).toBe(true);
        expect(isChatImage({ mime: 'application/pdf' })).toBe(false);
    });
});

describe('attachment order', () => {
    // The composers own the way out; here the table is held to the reader, which every one of them shares.
    test.each(CHAT_ATTACHMENT_ORDER_CASES.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        const sent = entry.expected.order.map((index) => entry.attachments[index]!);
        const images = numberedImages(sent);
        const files = numberedFiles(sent);

        expect([...entry.expected.order].sort()).toEqual(entry.attachments.map((_, index) => index));

        // Every pill outside code and quotes comes back as a label of the attachment it was a pill of, and nothing else does.
        const probe = entry.draft.replace(/\{\d+\}/g, '[File #1]');
        const drawn = new Set(attachmentTokenRanges(probe, { images: 0, files: 1 }).map((range) => range.from));
        const named: number[] = [];
        let shift = 0;

        for (const match of entry.draft.matchAll(/\{(\d+)\}/g)) {
            if (drawn.has(match.index + shift)) {
                named.push(Number(match[1]));
            }

            shift += '[File #1]'.length - match[0].length;
        }

        const ranges = attachmentTokenRanges(entry.expected.text, { images: images.length, files: files.length });

        expect(ranges.map((range) => entry.attachments.indexOf((range.kind === 'image' ? images : files)[range.n - 1]!))).toEqual(named);
        expect(entry.expected.order).toEqual(
            mentionOrder(
                named,
                entry.attachments.map((_, index) => index)
            )
        );
    });
});

describe('mention order', () => {
    test('first mentions in reading order, then the rest', () => {
        expect(mentionOrder(['b', 'a', 'b'], ['a', 'b', 'c'])).toEqual(['b', 'a', 'c']);
    });

    test('ignores a mention of something that is gone', () => {
        expect(mentionOrder(['x', 'a'], ['a', 'b'])).toEqual(['a', 'b']);
    });
});
