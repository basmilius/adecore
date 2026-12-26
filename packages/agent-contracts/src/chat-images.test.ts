import { describe, expect, test } from 'bun:test';
import { attachmentTokenRanges, fileToken, imageToken, isChatImage, numberedFiles, numberedImages } from './chat-images.ts';

describe('attachment labels', () => {
    test('are found in reading order, each kind counted apart', () => {
        expect(attachmentTokenRanges('see [File #1] and [Image #2], then [Image #1]', { images: 2, files: 1 })).toEqual([
            { from: 4, to: 13, n: 1, kind: 'file' },
            { from: 18, to: 28, n: 2, kind: 'image' },
            { from: 35, to: 45, n: 1, kind: 'image' }
        ]);
    });

    test('name only an attachment of their kind that the message has', () => {
        expect(attachmentTokenRanges('[Image #1] [File #1]', { images: 0, files: 1 })).toEqual([{ from: 11, to: 20, n: 1, kind: 'file' }]);
        expect(attachmentTokenRanges('[Image #1] [File #1]', { images: 1, files: 0 })).toEqual([{ from: 0, to: 10, n: 1, kind: 'image' }]);
        expect(attachmentTokenRanges('[Image #1] [File #1]', { images: 0, files: 0 })).toEqual([]);
        expect(attachmentTokenRanges('[Image #3]', { images: 2, files: 0 })).toEqual([]);
    });

    test('other spellings are text', () => {
        expect(attachmentTokenRanges('[image #1] [Image 1] [Image #01] [Image #1 ] [File#1] [Image #1000]', { images: 1000, files: 1 })).toEqual([]);
    });

    test('stand anywhere, also where Markdown draws code or a quote', () => {
        expect(attachmentTokenRanges('`[Image #1]`\n> [File #1]', { images: 1, files: 1 })).toEqual([
            { from: 1, to: 11, n: 1, kind: 'image' },
            { from: 15, to: 24, n: 1, kind: 'file' }
        ]);
    });

    test('a bracket a backslash escapes opens no label, one escaped backslash before it does', () => {
        expect(attachmentTokenRanges('\\[Image #1] \\\\[Image #1] \\\\\\[File #1]', { images: 1, files: 1 })).toEqual([
            { from: 14, to: 24, n: 1, kind: 'image' }
        ]);
    });

    test('a label right after another is its own range', () => {
        expect(attachmentTokenRanges('[Image #1][Image #2]', { images: 2, files: 0 })).toEqual([
            { from: 0, to: 10, n: 1, kind: 'image' },
            { from: 10, to: 20, n: 2, kind: 'image' }
        ]);
    });

    test('spell the kind and the number', () => {
        expect(imageToken(2)).toBe('[Image #2]');
        expect(fileToken(1)).toBe('[File #1]');
    });
});

describe('attachment kinds', () => {
    test('every attachment is a picture or a file, never both', () => {
        const attachments = [{ mime: 'image/png' }, { mime: 'application/pdf' }, { mime: '' }, { mime: 'IMAGE/HEIC' }, { mime: 'text/plain' }];

        expect(numberedImages(attachments)).toEqual([{ mime: 'image/png' }, { mime: 'IMAGE/HEIC' }]);
        expect(numberedFiles(attachments)).toEqual([{ mime: 'application/pdf' }, { mime: '' }, { mime: 'text/plain' }]);
    });

    test('pictures are any image type', () => {
        expect(isChatImage({ mime: 'IMAGE/HEIC' })).toBe(true);
        expect(isChatImage({ mime: ' image/png' })).toBe(true);
        expect(isChatImage({ mime: 'image/svg+xml' })).toBe(true);
        expect(isChatImage({ mime: 'application/pdf' })).toBe(false);
    });
});
