import { describe, expect, test } from 'bun:test';
import { fileToken, imageToken, numberedFiles, numberedImages } from '@adecore/agent-contracts';
import { CHAT_IMAGE_CASES } from './attachment-labels.fixture.test';
import { labelPills } from './label-pills';

describe('labelPills', () => {
    test.each(CHAT_IMAGE_CASES.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        const images = numberedImages(entry.attachments);
        const files = numberedFiles(entry.attachments);
        const ranges = labelPills(entry.text, { images: images.length, files: files.length });
        const attachmentOf = (range: (typeof ranges)[number]) => entry.attachments.indexOf((range.kind === 'image' ? images : files)[range.n - 1]!);

        expect(ranges.map((range) => ({ ...range, attachment: attachmentOf(range) }))).toEqual(entry.expected);

        for (const range of ranges) {
            expect(entry.text.slice(range.from, range.to)).toBe(range.kind === 'image' ? imageToken(range.n) : fileToken(range.n));
        }
    });

    test('a label beside one of another number keeps a link around both a link', () => {
        expect(labelPills('[see [Image #3] and [Image #1]](x) [Image #1]', { images: 1, files: 0 })).toEqual([{ from: 35, to: 45, n: 1, kind: 'image' }]);
    });

    test('a label is the text of a link only with a destination or a defined name after it', () => {
        expect(labelPills('[Image #1](x) [Image #1][y] [Image #1][z]\n\n[y]: /a', { images: 1, files: 0 })).toEqual([
            { from: 28, to: 38, n: 1, kind: 'image' }
        ]);
    });

    test('a long line of code spans, links and labels is read once', () => {
        const piece = '`a` [Image #1] `[Image #1]` [b](c) [Image #1](d) ';
        const ranges = labelPills(piece.repeat(4000), { images: 1, files: 0 });

        expect(ranges).toHaveLength(4000);
        expect(ranges[3999]).toEqual({ from: 3999 * piece.length + 4, to: 3999 * piece.length + 14, n: 1, kind: 'image' });
    });
});
