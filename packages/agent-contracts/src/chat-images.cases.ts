// The cases every reader of the `[Image #N]` and `[File #N]` labels must agree on: the composer that
// writes them, the machine that hands them to a model, the transcript that draws them and the native
// clients that mirror these tables by hand. Offsets are UTF-16, as in JavaScript strings and NSString.

export interface ChatImageCase {
    name: string;
    text: string;
    // The attachments of the message in wire order.
    attachments: Array<{ name: string; mime: string }>;
    // The labels that name an attachment: their offsets, their kind and which attachment (index into `attachments`).
    expected: Array<{ from: number; to: number; n: number; kind: 'image' | 'file'; attachment: number }>;
}

// What a composer must agree on when it writes the labels: the text and the order of the attachments
// that leave it.
export interface ChatAttachmentOrderCase {
    name: string;
    // The draft as a person reads it: `{i}` is a pill of the attachment at index i of `attachments`.
    draft: string;
    // The attachments in the order the person added them.
    attachments: Array<{ name: string; mime: string }>;
    // What goes over the wire: the text with its labels, and the attachments in wire order as indexes into `attachments`.
    expected: { text: string; order: number[] };
}

const png = (name: string) => ({ name, mime: 'image/png' });
const pdf = (name: string) => ({ name, mime: 'application/pdf' });
const txt = (name: string) => ({ name, mime: 'text/plain' });
const docx = (name: string) => ({ name, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });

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
        text: '> you said [Image #1]\nsee [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 26, to: 36, n: 1, kind: 'image', attachment: 0 }]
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
        text: '> you sent [File #1]\nopen [File #1]',
        attachments: [pdf('a.pdf')],
        expected: [{ from: 26, to: 35, n: 1, kind: 'file', attachment: 0 }]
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
        draft: '> {0}\n{2} beside {1}',
        attachments: [png('a.png'), png('b.png'), pdf('spec.pdf')],
        expected: { text: '> [Image #2]\n[File #1] beside [Image #1]', order: [2, 1, 0] }
    },
    {
        name: 'a draft without a pill leaves as it is',
        draft: 'nothing is named here',
        attachments: [pdf('spec.pdf'), png('a.png')],
        expected: { text: 'nothing is named here', order: [0, 1] }
    }
];
