/*
 * Where the composer and the transcript must agree on the `[Image #N]` and `[File #N]` labels: the
 * composer reads a draft with its own Markdown grammar and the transcript with remark, and both draw
 * the same labels of a text as pills. Offsets are UTF-16. Named as a test so the package does not
 * ship it; it holds none.
 */

import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import { placeholderOf, uploadKey, type ImageRef } from './image-refs';

export function upload(name: string, mime = 'image/png'): ChatAttachmentUpload {
    return { name, mime, data: 'AAAA' };
}

/* A draft written the way a person reads it: `{a}` is a pill of the upload under that letter. */
export function parse(template: string, uploads: Record<string, ChatAttachmentUpload>): { text: string; refs: ImageRef[] } {
    const refs: ImageRef[] = [];
    let text = '';
    let cursor = 0;

    for (const match of template.matchAll(/\{(\w+)\}/g)) {
        const file = uploads[match[1]!]!;
        const placeholder = placeholderOf(file);

        text += template.slice(cursor, match.index);
        refs.push({ from: text.length, to: text.length + placeholder.length, key: uploadKey(file) });
        text += placeholder;
        cursor = match.index + match[0].length;
    }

    return { text: text + template.slice(cursor), refs };
}

interface ChatImageCase {
    name: string;
    text: string;
    // The attachments of the message in wire order.
    attachments: Array<{ name: string; mime: string }>;
    // The labels that name an attachment: their offsets, their kind and which attachment (index into `attachments`).
    expected: Array<{ from: number; to: number; n: number; kind: 'image' | 'file'; attachment: number }>;
}

// What a composer must agree on when it writes the labels: the text and the order of the attachments
// that leave it.
interface ChatAttachmentOrderCase {
    name: string;
    // The draft as a person reads it: `{i}` is a pill of the attachment at index i of `attachments`.
    draft: string;
    // The attachments in the order the person added them.
    attachments: Array<{ name: string; mime: string }>;
    // What goes over the wire: the text with its labels, and the attachments in wire order as indexes into `attachments`.
    expected: { text: string; order: number[] };
}

function png(name: string) {
    return { name, mime: 'image/png' };
}

function pdf(name: string) {
    return { name, mime: 'application/pdf' };
}

function txt(name: string) {
    return { name, mime: 'text/plain' };
}

function docx(name: string) {
    return { name, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
}

export const CHAT_IMAGE_CASES: ChatImageCase[] = [
    {
        name: 'three pictures in reading order',
        text: 'Make an export like [Image #1] and [Image #2] in the look of [Image #3]',
        attachments: [png('a.png'), png('b.png'), png('c.png')],
        expected: [
            { from: 20, to: 30, n: 1, kind: 'image', attachment: 0 },
            { from: 35, to: 45, n: 2, kind: 'image', attachment: 1 },
            { from: 61, to: 71, n: 3, kind: 'image', attachment: 2 }
        ]
    },
    {
        name: 'one picture named twice around another',
        text: '[Image #1] then [Image #2] then [Image #1]',
        attachments: [png('a.png'), png('b.png')],
        expected: [
            { from: 0, to: 10, n: 1, kind: 'image', attachment: 0 },
            { from: 16, to: 26, n: 2, kind: 'image', attachment: 1 },
            { from: 32, to: 42, n: 1, kind: 'image', attachment: 0 }
        ]
    },
    {
        name: 'an emoji before the label counts two code units',
        text: '\u{1F642} [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 3, to: 13, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'two uploads with the same name stay two pictures',
        text: '[Image #2] differs from [Image #1]',
        attachments: [png('screenshot.png'), png('screenshot.png')],
        expected: [
            { from: 0, to: 10, n: 2, kind: 'image', attachment: 1 },
            { from: 24, to: 34, n: 1, kind: 'image', attachment: 0 }
        ]
    },
    {
        name: 'a quoted label stays text',
        text: '> you said [Image #1]\n\nsee [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 27, to: 37, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a label in inline code stays text',
        text: 'type `[Image #1]` or look at [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 29, to: 39, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a label in a fenced block stays text',
        text: '```\n[Image #1]\n```\n[Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 19, to: 29, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a picture beside a PDF counts only the picture',
        text: 'read the PDF and [Image #1]',
        attachments: [{ name: 'spec.pdf', mime: 'application/pdf' }, png('a.png')],
        expected: [{ from: 17, to: 27, n: 1, kind: 'image', attachment: 1 }]
    },
    {
        name: 'a HEIC before a PNG counts as the first picture',
        text: '[Image #2] is newer than [Image #1]',
        attachments: [{ name: 'photo.heic', mime: 'image/heic' }, png('shot.png')],
        expected: [
            { from: 0, to: 10, n: 2, kind: 'image', attachment: 1 },
            { from: 25, to: 35, n: 1, kind: 'image', attachment: 0 }
        ]
    },
    {
        name: 'a number above the pictures stays text',
        text: '[Image #3] and [Image #2]',
        attachments: [png('a.png'), png('b.png')],
        expected: [{ from: 15, to: 25, n: 2, kind: 'image', attachment: 1 }]
    },
    {
        name: 'other spellings stay text',
        text: '[image #1] [Image #0] [Image #01] [Image 1] [Image #1 ]',
        attachments: [png('a.png')],
        expected: []
    },
    {
        name: 'a fence closed on a CRLF line',
        text: '~~~\r\ncode\r\n~~~\r\n[Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 16, to: 26, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'no pictures, no labels',
        text: 'see [Image #1]',
        attachments: [{ name: 'notes.txt', mime: 'text/plain' }],
        expected: []
    },
    {
        name: 'three files in reading order',
        text: 'Compare [File #1] with [File #2] and keep the notes of [File #3]',
        attachments: [pdf('a.pdf'), docx('b.docx'), txt('c.txt')],
        expected: [
            { from: 8, to: 17, n: 1, kind: 'file', attachment: 0 },
            { from: 23, to: 32, n: 2, kind: 'file', attachment: 1 },
            { from: 55, to: 64, n: 3, kind: 'file', attachment: 2 }
        ]
    },
    {
        name: 'one file named twice around another',
        text: '[File #1] then [File #2] then [File #1]',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [
            { from: 0, to: 9, n: 1, kind: 'file', attachment: 0 },
            { from: 15, to: 24, n: 2, kind: 'file', attachment: 1 },
            { from: 30, to: 39, n: 1, kind: 'file', attachment: 0 }
        ]
    },
    {
        name: 'two files with the same name stay two files',
        text: '[File #2] replaces [File #1]',
        attachments: [docx('report.docx'), docx('report.docx')],
        expected: [
            { from: 0, to: 9, n: 2, kind: 'file', attachment: 1 },
            { from: 19, to: 28, n: 1, kind: 'file', attachment: 0 }
        ]
    },
    {
        name: 'a picture and a file each count from one',
        text: 'put [Image #1] into [File #1]',
        attachments: [png('a.png'), docx('report.docx')],
        expected: [
            { from: 4, to: 14, n: 1, kind: 'image', attachment: 0 },
            { from: 20, to: 29, n: 1, kind: 'file', attachment: 1 }
        ]
    },
    {
        name: 'pictures and files mixed count per kind',
        text: '[File #2] quotes [Image #1], [File #1] shows [Image #2]',
        attachments: [pdf('spec.pdf'), png('a.png'), txt('notes.txt'), { name: 'photo.heic', mime: 'image/heic' }],
        expected: [
            { from: 0, to: 9, n: 2, kind: 'file', attachment: 2 },
            { from: 17, to: 27, n: 1, kind: 'image', attachment: 1 },
            { from: 29, to: 38, n: 1, kind: 'file', attachment: 0 },
            { from: 45, to: 55, n: 2, kind: 'image', attachment: 3 }
        ]
    },
    {
        name: 'a file named beside a picture the text never names',
        text: 'summarize [File #1]',
        attachments: [png('a.png'), pdf('spec.pdf')],
        expected: [{ from: 10, to: 19, n: 1, kind: 'file', attachment: 1 }]
    },
    {
        name: 'labels of both kinds back to back',
        text: '[File #1][Image #1][File #1]',
        attachments: [png('a.png'), txt('notes.txt')],
        expected: [
            { from: 0, to: 9, n: 1, kind: 'file', attachment: 1 },
            { from: 9, to: 19, n: 1, kind: 'image', attachment: 0 },
            { from: 19, to: 28, n: 1, kind: 'file', attachment: 1 }
        ]
    },
    {
        name: 'an SVG is a picture, never a file',
        text: '[File #1] describes [Image #1]',
        attachments: [{ name: 'logo.svg', mime: 'image/svg+xml' }, txt('notes.txt')],
        expected: [
            { from: 0, to: 9, n: 1, kind: 'file', attachment: 1 },
            { from: 20, to: 30, n: 1, kind: 'image', attachment: 0 }
        ]
    },
    {
        name: 'a file of an unknown type is a file',
        text: 'unpack [File #1] and run [File #2]',
        attachments: [
            { name: 'data.bin', mime: 'application/octet-stream' },
            { name: 'Makefile', mime: '' }
        ],
        expected: [
            { from: 7, to: 16, n: 1, kind: 'file', attachment: 0 },
            { from: 25, to: 34, n: 2, kind: 'file', attachment: 1 }
        ]
    },
    {
        name: 'a quoted file label stays text',
        text: '> you sent [File #1]\n\nopen [File #1]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 27, to: 36, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a file label in inline code stays text',
        text: 'type `[File #1]` or open [File #1]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 25, to: 34, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a file label in a fenced block stays text',
        text: '```\n[File #1]\n```\n[File #1]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 18, to: 27, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'code hides the labels of both kinds',
        text: '`[Image #1] in [File #1]` is [Image #1] in [File #1]',
        attachments: [png('a.png'), pdf('a.pdf')],
        expected: [
            { from: 29, to: 39, n: 1, kind: 'image', attachment: 0 },
            { from: 43, to: 52, n: 1, kind: 'file', attachment: 1 }
        ]
    },
    {
        name: 'a number above the files stays text',
        text: '[File #3] and [File #2]',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [{ from: 14, to: 23, n: 2, kind: 'file', attachment: 1 }]
    },
    {
        name: 'a number too high for its own kind stays text',
        text: '[File #2] [Image #2] [File #1] [Image #3]',
        attachments: [png('a.png'), png('b.png'), pdf('spec.pdf')],
        expected: [
            { from: 10, to: 20, n: 2, kind: 'image', attachment: 1 },
            { from: 21, to: 30, n: 1, kind: 'file', attachment: 2 }
        ]
    },
    {
        name: 'a file label without a file stays text',
        text: 'see [File #1] and [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 18, to: 28, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'other spellings of the file label stay text',
        text: '[file #1] [FILE #1] [File #0] [File #01] [File 1] [File #1 ] [Files #1]',
        attachments: [pdf('a.pdf')],
        expected: []
    },
    {
        name: 'a label in indented code stays text',
        text: 'example:\n\n    [Image #1]\n\nsee [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 30, to: 40, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a tab indents code as four spaces do',
        text: 'example:\n\n\t[File #1]\n\nopen [File #1]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 27, to: 36, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'indented code runs on over a blank line',
        text: 'run:\n\n    first\n\n    [Image #1]\n\nthen [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 38, to: 48, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'an indented line right under a paragraph carries it on',
        text: 'steps:\n    [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 11, to: 21, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'an indented line after a heading is code',
        text: '# Steps\n    [Image #1]\n\n# See [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 30, to: 40, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'four columns into a list item is still its paragraph',
        text: '- first\n\n    [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 13, to: 23, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'four columns past a list item is code',
        text: '- first\n\n      [Image #1]\n\n  see [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 33, to: 43, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'five columns after a list marker is code',
        text: '-     [File #1]\n- [File #1]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 18, to: 27, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a list that ended leaves indented code again',
        text: '- first\n\nthen:\n\n    [Image #1]\n\nsee [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 36, to: 46, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'indented code on CRLF lines',
        text: 'a\r\n\r\n    [Image #1]\r\n\r\nb [File #1]',
        attachments: [png('a.png'), pdf('a.pdf')],
        expected: [{ from: 25, to: 34, n: 1, kind: 'file', attachment: 1 }]
    },
    {
        name: 'inline code over two lines',
        text: 'see `line\n[Image #1]` and [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 26, to: 36, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a file label in inline code over two lines',
        text: 'run `cat\n[File #1]` on [File #1]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 23, to: 32, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a blank line ends an open code span',
        text: 'an open ` tick\n\n[Image #1] and a ` tick',
        attachments: [png('a.png')],
        expected: [{ from: 16, to: 26, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a list item ends an open code span',
        text: 'an open ` tick\n- [Image #1] and a ` tick',
        attachments: [png('a.png')],
        expected: [{ from: 17, to: 27, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'three backticks closed on their line are a code span',
        text: '``` [Image #1] ``` shows [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 25, to: 35, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a fence in a list item',
        text: '- ```\n  [Image #1]\n  ```\n\n[Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 26, to: 36, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a label as link text stays text',
        text: 'see [Image #1](foo) and [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 24, to: 34, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a file label as link text stays text',
        text: 'open [File #1](https://example.com/a.pdf "the spec") or [File #1]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 56, to: 65, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a label inside link text stays text',
        text: '[see [File #1] here](<a b.pdf>) or [Image #1]',
        attachments: [png('a.png'), pdf('a.pdf')],
        expected: [{ from: 35, to: 45, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a label as the alt text of a picture stays text',
        text: '![Image #1](a.png) is [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 22, to: 32, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a remark in parentheses after a label is no link',
        text: '[Image #1](the old logo) and [File #1] (draft)',
        attachments: [png('a.png'), pdf('a.pdf')],
        expected: [
            { from: 0, to: 10, n: 1, kind: 'image', attachment: 0 },
            { from: 29, to: 38, n: 1, kind: 'file', attachment: 1 }
        ]
    },
    {
        name: 'a backslash before a space escapes nothing, so the space ends the destination',
        text: '[File #2](a\\ b) and [File #1](a\\)b)',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [{ from: 0, to: 9, n: 2, kind: 'file', attachment: 1 }]
    },
    {
        name: 'an escaped bracket opens no link and no label either',
        text: '\\[Image #1](foo) and \\\\[Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 23, to: 33, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'code in link text binds before the brackets',
        text: '[`a]`](x) is not [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 17, to: 27, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'links hide the labels of both kinds',
        text: '[Image #1](a.png) and [File #1](b.pdf), then [Image #1] in [File #1]',
        attachments: [png('a.png'), pdf('a.pdf')],
        expected: [
            { from: 45, to: 55, n: 1, kind: 'image', attachment: 0 },
            { from: 59, to: 68, n: 1, kind: 'file', attachment: 1 }
        ]
    },
    {
        name: 'a quote in a list item stays text',
        text: '- > [Image #1]\n\n- [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 18, to: 28, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a quote in a numbered list item stays text',
        text: '1. > [File #1]\n2) [File #1]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 18, to: 27, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a quote under a list item stays text',
        text: '- first\n  > [Image #1]\n\n  [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 26, to: 36, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'the line right after a quote belongs to it',
        text: '> you said\nsee [Image #1]\n\nsee [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 31, to: 41, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a list item right after a quote is outside it',
        text: '> you said\n- [File #1]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 13, to: 22, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a line right after a quoted heading is outside it',
        text: '> # Title\n[Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 10, to: 20, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a quote indented four columns under a paragraph carries it on',
        text: 'see\n    > [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 10, to: 20, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a label as the text of a link by reference stays text',
        text: 'see [File #2][spec] and [File #1]\n\n[spec]: /abc',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [{ from: 24, to: 33, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a name spelled like a label defines nothing, so the label names its file',
        text: 'open [Image #1][] or [Image #2]\n\n[image #1]: https://example.com',
        attachments: [png('a.png'), png('b.png')],
        expected: [
            { from: 5, to: 15, n: 1, kind: 'image', attachment: 0 },
            { from: 21, to: 31, n: 2, kind: 'image', attachment: 1 }
        ]
    },
    {
        name: 'a line that would define a label is text with that label in it',
        text: '[File #1] and [File #2]\n\n[File #1]: /abc "the spec"',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [
            { from: 0, to: 9, n: 1, kind: 'file', attachment: 0 },
            { from: 14, to: 23, n: 2, kind: 'file', attachment: 1 },
            { from: 25, to: 34, n: 1, kind: 'file', attachment: 0 }
        ]
    },
    {
        name: 'a label is no name for another link either',
        text: '[the spec][File #1] and [File #2]\n\n[file #1]: /abc',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [
            { from: 10, to: 19, n: 1, kind: 'file', attachment: 0 },
            { from: 24, to: 33, n: 2, kind: 'file', attachment: 1 }
        ]
    },
    {
        name: 'a name that nothing defines makes no link',
        text: 'see [File #1][spec] and [File #2][]',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [
            { from: 4, to: 13, n: 1, kind: 'file', attachment: 0 },
            { from: 24, to: 33, n: 2, kind: 'file', attachment: 1 }
        ]
    },
    {
        name: 'a label inside the text of a link by reference stays text',
        text: '[see [Image #1] here][ref] or [Image #1]\n\n[REF]: <a b>',
        attachments: [png('a.png')],
        expected: [{ from: 30, to: 40, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a picture by reference with a label as its text stays text',
        text: '![Image #1][x] is [Image #1]\n\n[x]: a.png',
        attachments: [png('a.png')],
        expected: [{ from: 18, to: 28, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a definition in a quote counts for the whole text',
        text: '> [x]: /abc\n\n[File #1][x] [File #2]',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [{ from: 26, to: 35, n: 2, kind: 'file', attachment: 1 }]
    },
    {
        name: 'a definition with its destination on the next line',
        text: '[x]:\n/abc\n[Image #1][x] and [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 28, to: 38, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'two definitions in a row',
        text: '[x]: /abc\n   [y]: /def\n[File #1][y] [File #2][x] [File #2]',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [{ from: 49, to: 58, n: 2, kind: 'file', attachment: 1 }]
    },
    {
        name: 'a line with more after its destination defines nothing',
        text: '[x]: /abc and [File #1][x]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 14, to: 23, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a line inside a paragraph defines nothing',
        text: 'see\n[x]: /abc\nand [Image #1][x]',
        attachments: [png('a.png')],
        expected: [{ from: 18, to: 28, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a closing fence indented four columns closes nothing',
        text: '~~~\ncode\n    ~~~\n[File #2]\n~~~\n[File #1]',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [{ from: 31, to: 40, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a closing fence indented three columns closes',
        text: '```\ncode\n   ```\n[Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 16, to: 26, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'in a list item the closing fence counts its columns from the item',
        text: '- ~~~\n  code\n      ~~~\n  [File #1]\n  ~~~\n- [File #2]',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [{ from: 43, to: 52, n: 2, kind: 'file', attachment: 1 }]
    },
    {
        name: 'a fence in a list item ends with the item',
        text: '- ```\n  code\nafter [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 19, to: 29, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a line of dashes under a paragraph makes it a heading',
        text: 'Steps [Image #1]\n---\n    [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 6, to: 16, n: 1, kind: 'image', attachment: 0 }]
    },
    {
        name: 'a numbered marker inside a paragraph opens an item only at 1',
        text: 'see\n2. [File #1]\n\n    [File #2]',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: [{ from: 7, to: 16, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a title that runs over two lines is part of its definition',
        text: '[File #2][x] and [File #1]\n\n[x]: /abc "first\nsecond"',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: [{ from: 17, to: 26, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a title on the line after its destination is part of the definition',
        text: '[x]: /a\n  "see [File #2]"\n[File #1]',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: [{ from: 26, to: 35, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a line after a destination that holds more than a title is text',
        text: '[x]: /a\n  "see [File #2]" and [File #1][x]',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: [{ from: 15, to: 24, n: 2, kind: 'file', attachment: 1 }]
    },
    {
        name: 'a title that a blank line cuts off is none, and neither is its definition',
        text: '[File #2][x]\n\n[x]: /abc "first\n\nsecond" [File #1]',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: [
            { from: 0, to: 9, n: 2, kind: 'file', attachment: 1 },
            { from: 40, to: 49, n: 1, kind: 'file', attachment: 0 }
        ]
    },
    {
        name: 'a break behind a list marker ends the paragraph of its item',
        text: '- ***\n      [File #2]\n\n  [File #1]',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: [{ from: 25, to: 34, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'a definition in quoted code defines nothing',
        text: '[File #2][x]\n\n> ~~~\n> [x]: /abc\n> ~~~',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: [{ from: 0, to: 9, n: 2, kind: 'file', attachment: 1 }]
    },
    {
        name: 'a definition in quoted indented code defines nothing',
        text: '[File #2][x]\n\n>     [x]: /abc',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: [{ from: 0, to: 9, n: 2, kind: 'file', attachment: 1 }]
    },
    {
        name: 'the line after a quoted break is outside the quote',
        text: '> ***\n[File #1]',
        attachments: [txt('a.txt')],
        expected: [{ from: 6, to: 15, n: 1, kind: 'file', attachment: 0 }]
    },
    {
        name: 'the line after a quoted heading by underline is outside the quote',
        text: '> you said\n> ---\n[File #1]',
        attachments: [txt('a.txt')],
        expected: [{ from: 17, to: 26, n: 1, kind: 'file', attachment: 0 }]
    }
];

export const CHAT_ATTACHMENT_ORDER_CASES: ChatAttachmentOrderCase[] = [
    {
        name: 'pictures and files named in turn leave in the order of their first mention',
        draft: 'put {1} into {0} as in {2}',
        attachments: [pdf('spec.pdf'), png('a.png'), png('b.png')],
        expected: { text: 'put [Image #1] into [File #1] as in [Image #2]', order: [1, 0, 2] }
    },
    {
        name: 'what the text never names follows in the order of the draft',
        draft: 'see {2}',
        attachments: [txt('notes.txt'), png('a.png'), pdf('spec.pdf'), png('b.png')],
        expected: { text: 'see [File #1]', order: [2, 0, 1, 3] }
    },
    {
        name: 'a file named before an earlier one is the first file',
        draft: '{1} replaces {0}',
        attachments: [docx('old.docx'), docx('new.docx')],
        expected: { text: '[File #1] replaces [File #2]', order: [1, 0] }
    },
    {
        name: 'a file named twice counts once',
        draft: '{1} and {0}, then {1} again',
        attachments: [png('a.png'), pdf('spec.pdf')],
        expected: { text: '[File #1] and [Image #1], then [File #1] again', order: [1, 0] }
    },
    {
        name: 'a pill in code is sent as its label and names nothing',
        draft: 'run `{0}` on {1}',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: { text: 'run `[File #2]` on [File #1]', order: [1, 0] }
    },
    {
        name: 'a quoted pill of one kind leaves the other kind its order',
        draft: '> {0}\n\n{2} beside {1}',
        attachments: [png('a.png'), png('b.png'), pdf('spec.pdf')],
        expected: { text: '> [Image #2]\n\n[File #1] beside [Image #1]', order: [2, 1, 0] }
    },
    {
        name: 'a pill on the line right after a quote names nothing',
        draft: '> you said\n{0} and {1}\n\nbut {1}',
        attachments: [png('a.png'), png('b.png')],
        expected: { text: '> you said\n[Image #2] and [Image #1]\n\nbut [Image #1]', order: [1, 0] }
    },
    {
        name: 'a pill in indented code, in a code span over two lines and in a link names nothing',
        draft: 'see:\n\n    {0}\n\nrun `cat\n{1}` on [{2}](notes) and {3}',
        attachments: [pdf('a.pdf'), pdf('b.pdf'), txt('c.txt'), txt('d.txt')],
        expected: { text: 'see:\n\n    [File #2]\n\nrun `cat\n[File #3]` on [[File #4]](notes) and [File #1]', order: [3, 0, 1, 2] }
    },
    {
        name: 'a quoted pill in a list item names nothing',
        draft: '- > {0}\n- {1}',
        attachments: [png('a.png'), pdf('spec.pdf')],
        expected: { text: '- > [Image #1]\n- [File #1]', order: [1, 0] }
    },
    {
        name: 'a draft without a pill leaves as it is',
        draft: 'nothing is named here',
        attachments: [pdf('spec.pdf'), png('a.png')],
        expected: { text: 'nothing is named here', order: [0, 1] }
    },
    {
        name: 'a pill that is the text of a link by reference names nothing',
        draft: '{1}[x] and {0}\n\n[x]: /abc',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: { text: '[File #2][x] and [File #1]\n\n[x]: /abc', order: [0, 1] }
    },
    {
        name: 'a pill behind a closing fence that is indented too far names nothing',
        draft: '~~~\n    ~~~\n{0}\n~~~\n{1}',
        attachments: [pdf('a.pdf'), pdf('b.pdf')],
        expected: { text: '~~~\n    ~~~\n[File #2]\n~~~\n[File #1]', order: [1, 0] }
    },
    {
        name: 'a pill in a link whose definition has a title over two lines names nothing',
        draft: '{1}[x] and {0}\n\n[x]: /abc "first\nsecond"',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: { text: '[File #2][x] and [File #1]\n\n[x]: /abc "first\nsecond"', order: [0, 1] }
    },
    {
        name: 'a pill in the title of a definition names nothing',
        draft: '[x]: /a\n  "see {1}"\n{0}',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: { text: '[x]: /a\n  "see [File #2]"\n[File #1]', order: [0, 1] }
    },
    {
        name: 'a pill indented under a break in a list item is code',
        draft: '- ***\n      {0}\n\n{1}',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: { text: '- ***\n      [File #2]\n\n[File #1]', order: [1, 0] }
    },
    {
        name: 'a pill right after a quoted break names its file',
        draft: '> ***\n{1} and {0}',
        attachments: [txt('a.txt'), txt('b.txt')],
        expected: { text: '> ***\n[File #1] and [File #2]', order: [1, 0] }
    }
];
