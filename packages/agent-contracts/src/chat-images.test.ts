import { describe, expect, test } from 'bun:test';
import { CHAT_IMAGE_CASES } from './chat-images.cases.ts';
import { imageToken, imageTokenRanges, isChatImage, mentionOrder, numberedImages } from './chat-images.ts';

describe('image labels', () => {
    test.each(CHAT_IMAGE_CASES.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        const images = numberedImages(entry.attachments);
        const ranges = imageTokenRanges(entry.text, images.length);

        expect(ranges.map((range) => ({ ...range, attachment: entry.attachments.indexOf(images[range.n - 1]!) }))).toEqual(entry.expected);

        for (const range of ranges) {
            expect(entry.text.slice(range.from, range.to)).toBe(imageToken(range.n));
        }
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

describe('mention order', () => {
    test('first mentions in reading order, then the rest', () => {
        expect(mentionOrder(['b', 'a', 'b'], ['a', 'b', 'c'])).toEqual(['b', 'a', 'c']);
    });

    test('ignores a mention of something that is gone', () => {
        expect(mentionOrder(['x', 'a'], ['a', 'b'])).toEqual(['a', 'b']);
    });
});
