// The cases every reader of the `[Image #N]` label must agree on: the composer that writes it, the
// machine that hands it to a model, the transcript that draws it and the native clients that mirror
// this table by hand. Offsets are UTF-16, as in JavaScript strings and NSString.

export interface ChatImageCase {
    name: string;
    text: string;
    // The attachments of the message in wire order.
    attachments: Array<{ name: string; mime: string }>;
    // The labels that are pictures: their offsets and which attachment (index into `attachments`).
    expected: Array<{ from: number; to: number; n: number; attachment: number }>;
}

const png = (name: string) => ({ name, mime: 'image/png' });

export const CHAT_IMAGE_CASES: ChatImageCase[] = [
    {
        name: 'three pictures in reading order',
        text: 'Make an export like [Image #1] and [Image #2] in the look of [Image #3]',
        attachments: [png('a.png'), png('b.png'), png('c.png')],
        expected: [
            { from: 20, to: 30, n: 1, attachment: 0 },
            { from: 35, to: 45, n: 2, attachment: 1 },
            { from: 61, to: 71, n: 3, attachment: 2 }
        ]
    },
    {
        name: 'one picture named twice around another',
        text: '[Image #1] then [Image #2] then [Image #1]',
        attachments: [png('a.png'), png('b.png')],
        expected: [
            { from: 0, to: 10, n: 1, attachment: 0 },
            { from: 16, to: 26, n: 2, attachment: 1 },
            { from: 32, to: 42, n: 1, attachment: 0 }
        ]
    },
    {
        name: 'an emoji before the label counts two code units',
        text: '\u{1F642} [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 3, to: 13, n: 1, attachment: 0 }]
    },
    {
        name: 'two uploads with the same name stay two pictures',
        text: '[Image #2] differs from [Image #1]',
        attachments: [png('screenshot.png'), png('screenshot.png')],
        expected: [
            { from: 0, to: 10, n: 2, attachment: 1 },
            { from: 24, to: 34, n: 1, attachment: 0 }
        ]
    },
    {
        name: 'a quoted label stays text',
        text: '> you said [Image #1]\nsee [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 26, to: 36, n: 1, attachment: 0 }]
    },
    {
        name: 'a label in inline code stays text',
        text: 'type `[Image #1]` or look at [Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 29, to: 39, n: 1, attachment: 0 }]
    },
    {
        name: 'a label in a fenced block stays text',
        text: '```\n[Image #1]\n```\n[Image #1]',
        attachments: [png('a.png')],
        expected: [{ from: 19, to: 29, n: 1, attachment: 0 }]
    },
    {
        name: 'a picture beside a PDF counts only the picture',
        text: 'read the PDF and [Image #1]',
        attachments: [{ name: 'spec.pdf', mime: 'application/pdf' }, png('a.png')],
        expected: [{ from: 17, to: 27, n: 1, attachment: 1 }]
    },
    {
        name: 'a HEIC before a PNG counts as the first picture',
        text: '[Image #2] is newer than [Image #1]',
        attachments: [{ name: 'photo.heic', mime: 'image/heic' }, png('shot.png')],
        expected: [
            { from: 0, to: 10, n: 2, attachment: 1 },
            { from: 25, to: 35, n: 1, attachment: 0 }
        ]
    },
    {
        name: 'a number above the pictures stays text',
        text: '[Image #3] and [Image #2]',
        attachments: [png('a.png'), png('b.png')],
        expected: [{ from: 15, to: 25, n: 2, attachment: 1 }]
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
        expected: [{ from: 16, to: 26, n: 1, attachment: 0 }]
    },
    {
        name: 'no pictures, no labels',
        text: 'see [Image #1]',
        attachments: [{ name: 'notes.txt', mime: 'text/plain' }],
        expected: []
    }
];
