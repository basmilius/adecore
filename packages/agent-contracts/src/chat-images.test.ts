import { describe, expect, test } from 'bun:test';
import { attachmentTokenRanges, fileToken, imageToken, imageTokenRanges, isChatImage, mentionOrder, numberedFiles, numberedImages } from './chat-images.ts';
import { CHAT_ATTACHMENT_ORDER_CASES, CHAT_IMAGE_CASES } from './testing/index.ts';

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

    test('a code span pairs runs of equal length across the lines of one paragraph', () => {
        expect(imageTokenRanges('a ` b\n[Image #1]\nc ` [Image #1]', 1)).toEqual([{ from: 21, to: 31, n: 1 }]);
        expect(imageTokenRanges('a `` b\n[Image #1] ` c\n`` [Image #1]', 1)).toEqual([{ from: 25, to: 35, n: 1 }]);
        // The quote between them ends the paragraph, so neither tick has a partner.
        expect(imageTokenRanges('a ` b\n> quote\n\n[Image #1] ` c', 1)).toEqual([{ from: 15, to: 25, n: 1 }]);
    });

    test('a link takes everything between its brackets and nothing after it', () => {
        expect(attachmentTokenRanges('[a [File #1] b](x) [File #1]', { images: 0, files: 1 })).toEqual([{ from: 19, to: 28, n: 1, kind: 'file' }]);
        expect(imageTokenRanges('[Image #1]() [Image #1](<a b> "t") [Image #1](a(b)c)', 1)).toEqual([]);
        expect(imageTokenRanges('[Image #1] (x) [Image #1](a b) [Image #1](', 1)).toEqual([
            { from: 0, to: 10, n: 1 },
            { from: 15, to: 25, n: 1 },
            { from: 31, to: 41, n: 1 }
        ]);
    });

    test('a link by reference needs the name after its text defined', () => {
        const files = { images: 0, files: 2 };

        // The proof of the review: the transcript draws a link here, so the label names no file.
        expect(attachmentTokenRanges('[File #2][x]\n\n[x]: /abc', files)).toEqual([]);
        expect(attachmentTokenRanges('[File #2][x]', files)).toEqual([{ from: 0, to: 9, n: 2, kind: 'file' }]);
        expect(attachmentTokenRanges('[File #2][X  y]\n\n[x Y]: /abc', files)).toEqual([]);
        expect(attachmentTokenRanges('[see [File #1] and `[File #2]`][x] [File #2]\n\n[x]: /abc', files)).toEqual([{ from: 35, to: 44, n: 2, kind: 'file' }]);
        expect(attachmentTokenRanges('`[File #2][x]` [File #2]\n\n[x]: /abc', files)).toEqual([{ from: 15, to: 24, n: 2, kind: 'file' }]);
    });

    test('a name spelled like a label defines nothing, so a label means the same under any number', () => {
        const files = { images: 0, files: 2 };

        // Were `File #1` a name here, naming the second file first would turn its own label into a link.
        expect(attachmentTokenRanges('[File #2]\n\n[File #1]: /abc', files).map((range) => range.n)).toEqual([2, 1]);
        expect(attachmentTokenRanges('[File #1]\n\n[File #1]: /abc', files).map((range) => range.n)).toEqual([1, 1]);
        expect(attachmentTokenRanges('[File #2][]\n\n[FILE   #2]: /abc', files)).toEqual([{ from: 0, to: 9, n: 2, kind: 'file' }]);
        expect(attachmentTokenRanges('[text][File #2]\n\n[file #2]: /abc', files)).toEqual([{ from: 6, to: 15, n: 2, kind: 'file' }]);
        // A name that only holds a label is a name like any other.
        expect(attachmentTokenRanges('[File #2][see File #2]\n\n[see file #2]: /abc', files)).toEqual([]);
    });

    test('a name is defined by a line that opens a paragraph and holds nothing but its destination and a title', () => {
        const one = { images: 0, files: 1 };
        const linked = (definition: string): boolean => attachmentTokenRanges(`[File #1][x]\n\n${definition}`, one).length === 0;

        expect(
            ['[x]: /abc', '   [x]: <a b>', "[X]: /abc 'title'", '[x]: /abc (title)', '[x]:\n  /abc', '- [x]: /abc', '> [x]: /abc', '> - [x]: /abc'].map(linked)
        ).toEqual(Array.from({ length: 8 }, () => true));
        expect(
            [
                '[x]:',
                '[x]: /abc def',
                '[x]: /abc "title" more',
                'text\n[x]: /abc',
                '    [x]: /abc',
                '[x]:\n\n/abc',
                '[x]:\n- /abc',
                '[]: /abc',
                '\\[x]: /abc'
            ].map(linked)
        ).toEqual(Array.from({ length: 9 }, () => false));
    });

    test('a definition takes the lines of its title with it, and leaves them when they are none', () => {
        const two = { images: 0, files: 2 };

        // The proofs of the hercontrole: a title over two lines, and a title on the line after the destination.
        expect(attachmentTokenRanges('[File #2][x]\n\n[x]: /abc "first\nsecond"', two)).toEqual([]);
        expect(attachmentTokenRanges('[x]: /a\n  "see [File #2]"', two)).toEqual([]);
        expect(attachmentTokenRanges("[x]: /a\n'one\ntwo [File #2]\nthree'\n[File #1][x]", two)).toEqual([]);
        expect(attachmentTokenRanges('[x]:\n/a\n(see [File #2])\n[File #1]', two)).toEqual([{ from: 24, to: 33, n: 1, kind: 'file' }]);
        // More than a title after it: the name stands, and that line is text.
        expect(attachmentTokenRanges('[x]: /a\n"see [File #2]" more\n\n[File #1][x]', two)).toEqual([{ from: 13, to: 22, n: 2, kind: 'file' }]);
        // A title that opens on the line of the destination and never closes takes the definition with it.
        expect(attachmentTokenRanges('[File #2][x]\n\n[x]: /abc "first\n\nsecond"', two)).toEqual([{ from: 0, to: 9, n: 2, kind: 'file' }]);
        expect(attachmentTokenRanges('[File #2][x]\n\n[x]: /abc "first\n- second"', two)).toEqual([{ from: 0, to: 9, n: 2, kind: 'file' }]);
        // As Markdown reads it here, a title in parentheses ends at the first one that closes.
        expect(attachmentTokenRanges('[File #2][x]\n\n[x]: /abc (a (title)', two)).toEqual([]);
    });

    test('what follows a list marker is read as a line of its own', () => {
        const two = { images: 0, files: 2 };

        // The proof of the hercontrole: a break in the item, so the indented line under it is code.
        expect(attachmentTokenRanges('- ***\n      [File #2]', two)).toEqual([]);
        expect(attachmentTokenRanges('1. ___\n       [File #2]', two)).toEqual([]);
        expect(attachmentTokenRanges('- text\n      [File #2]', two)).toEqual([{ from: 13, to: 22, n: 2, kind: 'file' }]);
    });

    test('a quote keeps its own code, headings and breaks apart from its paragraphs', () => {
        const two = { images: 0, files: 2 };
        const named = [{ from: 0, to: 9, n: 2, kind: 'file' as const }];

        // The proofs of the hercontrole: a line that looks like a definition inside quoted code defines nothing.
        expect(attachmentTokenRanges('[File #2][x]\n\n> ~~~\n> [x]: /abc\n> ~~~', two)).toEqual(named);
        expect(attachmentTokenRanges('[File #2][x]\n\n>     [x]: /abc', two)).toEqual(named);
        expect(attachmentTokenRanges('[File #2][x]\n\n> # [x]: /abc', two)).toEqual(named);
        // Outside code the same line does define the name, also after the fence closed.
        expect(attachmentTokenRanges('[File #2][x]\n\n> ~~~\n> ~~~\n> [x]: /abc', two)).toEqual([]);
        expect(attachmentTokenRanges('[File #2][x]\n\n>  [x]: /abc', two)).toEqual([]);
        // A break or a heading by underline in a quote is no paragraph for the next line to carry on.
        expect(imageTokenRanges('> ***\n[Image #1]', 1)).toEqual([{ from: 6, to: 16, n: 1 }]);
        expect(imageTokenRanges('> a\n> ---\n[Image #1]', 1)).toEqual([{ from: 10, to: 20, n: 1 }]);
        expect(imageTokenRanges('> a\n> ===\n[Image #1]', 1)).toEqual([{ from: 10, to: 20, n: 1 }]);
        expect(imageTokenRanges('> ===\n[Image #1]', 1)).toEqual([]);
        expect(imageTokenRanges('> a\n>     b\n[Image #1]', 1)).toEqual([]);
    });

    test('a closing fence stands less than four columns past where its list item starts', () => {
        // The proof of the review: the indented fence is code, so the label after it is too.
        expect(attachmentTokenRanges('~~~\n    ~~~\n[File #2]', { images: 0, files: 2 })).toEqual([]);
        expect(imageTokenRanges('~~~\n   ~~~\n[Image #1]', 1)).toEqual([{ from: 11, to: 21, n: 1 }]);
        expect(imageTokenRanges('1. ~~~\n       ~~~\n   [Image #1]', 1)).toEqual([]);
        expect(imageTokenRanges('1. ~~~\n      ~~~\n   [Image #1]', 1)).toEqual([{ from: 20, to: 30, n: 1 }]);
        // A line before the item's content ends the item and its code with it.
        expect(imageTokenRanges('1. ~~~\n[Image #1]', 1)).toEqual([{ from: 7, to: 17, n: 1 }]);
        expect(imageTokenRanges('1. ~~~\n\n   [Image #1]', 1)).toEqual([]);
    });

    test('parentheses that never close make no link, however much stands in them', () => {
        const one = { images: 0, files: 1 };

        // The proof of the review, in small: an open parenthesis, white space and a word.
        expect(attachmentTokenRanges(`[File #1](${' '.repeat(500)}x `, one)).toEqual([{ from: 0, to: 9, n: 1, kind: 'file' }]);
        expect(attachmentTokenRanges(`[File #1](${'('.repeat(40)}`, one)).toHaveLength(1);
        expect(attachmentTokenRanges('[File #1](a "never closed', one)).toHaveLength(1);
        expect(attachmentTokenRanges('[File #1](<a b', one)).toHaveLength(1);
        // The same shapes closed are links.
        expect(attachmentTokenRanges('[File #1](a"b")', one)).toEqual([]);
        expect(attachmentTokenRanges(`[File #1](${' '.repeat(500)}x )`, one)).toEqual([]);
        expect(attachmentTokenRanges('[File #1](a(b(c))d \n (a title))', one)).toEqual([]);
        expect(attachmentTokenRanges("[File #1]( <a b>\n'title' )", one)).toEqual([]);
        expect(attachmentTokenRanges('[File #1](a\\) b)', one)).toHaveLength(1);
    });

    test('a backslash escapes punctuation and nothing else', () => {
        const two = { images: 0, files: 2 };

        // The proof of the hercontrole: before a space the backslash is itself, and the space ends the destination.
        expect(attachmentTokenRanges('[File #2](a\\ b)', two)).toEqual([{ from: 0, to: 9, n: 2, kind: 'file' }]);
        expect(attachmentTokenRanges('[File #2](a\\\tb)', two)).toHaveLength(1);
        expect(attachmentTokenRanges('[File #2](a\\\nb)', two)).toHaveLength(1);
        expect(attachmentTokenRanges('[File #2](a\\b c)', two)).toHaveLength(1);
        // Before a parenthesis, a bracket or a quote it takes their meaning.
        expect(attachmentTokenRanges('[File #2](a\\)b)', two)).toEqual([]);
        expect(attachmentTokenRanges('[File #2](a "t\\"t")', two)).toEqual([]);
        expect(attachmentTokenRanges('[File #2][x\\]y]\n\n[x\\]y]: /abc', two)).toEqual([]);
        expect(attachmentTokenRanges('\\[File #2](a)', two)).toEqual([{ from: 1, to: 10, n: 2, kind: 'file' }]);
        // A backslash before a letter is no escape, so the bracket after that letter still opens.
        expect(attachmentTokenRanges('\\a[File #2](a)', two)).toEqual([]);
    });

    test('a quote runs on until a blank line or a block of its own', () => {
        expect(imageTokenRanges('> a\nb [Image #1]\nc [Image #1]\n\nd [Image #1]', 1)).toEqual([{ from: 33, to: 43, n: 1 }]);
        expect(imageTokenRanges('> a\n# b [Image #1]', 1)).toEqual([{ from: 8, to: 18, n: 1 }]);
        expect(imageTokenRanges('> ```\n> a\n> ```\nb [Image #1]', 1)).toEqual([{ from: 18, to: 28, n: 1 }]);
        expect(imageTokenRanges('>\nb [Image #1]', 1)).toEqual([{ from: 4, to: 14, n: 1 }]);
    });

    test('indentation counts from the list item a line stands in', () => {
        expect(imageTokenRanges('1. a\n\n       [Image #1]', 1)).toEqual([]);
        expect(imageTokenRanges('1. a\n\n      [Image #1]', 1)).toEqual([{ from: 12, to: 22, n: 1 }]);
        expect(imageTokenRanges('- a\n  - b\n\n      [Image #1]\n\n          [Image #1]', 1)).toEqual([{ from: 17, to: 27, n: 1 }]);
        expect(imageTokenRanges('- a\n\nb\n\n    [Image #1]', 1)).toEqual([]);
    });

    test('a marker without a space after it is text', () => {
        expect(imageTokenRanges('-> [Image #1]\n*[Image #1]*\n1.[Image #1]\n+1 [Image #1]', 1)).toHaveLength(4);
    });

    test('a long line of code spans, links and labels is read once', () => {
        const piece = '`a` [Image #1] `[Image #1]` [b](c) [Image #1](d) ';
        const ranges = imageTokenRanges(piece.repeat(4000), 1);

        expect(ranges).toHaveLength(4000);
        expect(ranges[3999]).toEqual({ from: 3999 * piece.length + 4, to: 3999 * piece.length + 14, n: 1 });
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
