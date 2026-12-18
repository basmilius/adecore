import { describe, expect, test } from 'bun:test';
import { type ChatAttachmentUpload } from '@adecore/agent-contracts';
import { CHAT_ATTACHMENT_ORDER_CASES, CHAT_IMAGE_CASES } from './attachment-labels.fixture.test';
import {
    draftFiles,
    draftPills,
    FILE_PLACEHOLDER,
    fromWire,
    IMAGE_PLACEHOLDER,
    imageNumbers,
    placeholderOf,
    restoredImageRefs,
    shiftImageRefs,
    storedImageRefs,
    toWire,
    uploadKey,
    validImageRefs,
    withLineFeeds,
    type ImageRef
} from './image-refs';

function upload(name: string, mime = 'image/png'): ChatAttachmentUpload {
    return { name, mime, data: 'AAAA' };
}

/* A draft written the way a person reads it: `{a}` is a pill of the upload under that letter. */
function draftOf(template: string, uploads: Record<string, ChatAttachmentUpload>, loose: ChatAttachmentUpload[] = []) {
    const imageRefs: ImageRef[] = [];
    let text = '';
    let cursor = 0;

    for (const match of template.matchAll(/\{(\w+)\}/g)) {
        const placeholder = placeholderOf(uploads[match[1]!]!);

        text += template.slice(cursor, match.index);
        imageRefs.push({ from: text.length, to: text.length + placeholder.length, key: uploadKey(uploads[match[1]!]!) });
        text += placeholder;
        cursor = match.index + match[0].length;
    }

    return { text: text + template.slice(cursor), imageRefs, attachments: [...Object.values(uploads), ...loose] };
}

describe('a key per upload', () => {
    test('two uploads of one name and one content are two pictures', () => {
        const first = upload('screenshot.png');
        const second = upload('screenshot.png');
        expect(uploadKey(first)).toBe(uploadKey(first));
        expect(uploadKey(first)).not.toBe(uploadKey(second));
    });
});

describe('which ranges stand', () => {
    const a = upload('a.png');
    const pdf = upload('spec.pdf', 'application/pdf');
    const at = (from: number, key: string): ImageRef => ({ from, to: from + IMAGE_PLACEHOLDER.length, key });

    const cases: Array<{ name: string; text: string; refs: ImageRef[]; attachments: ChatAttachmentUpload[]; expected: number[] }> = [
        { name: 'a range over the placeholder on a picture', text: 'see [image]', refs: [at(4, uploadKey(a))], attachments: [a], expected: [4] },
        { name: 'typed text that reads like the placeholder is no range', text: 'see [image]', refs: [], attachments: [a], expected: [] },
        { name: 'a range whose text was edited', text: 'see [imag]e', refs: [at(4, uploadKey(a))], attachments: [a], expected: [] },
        { name: 'a range whose upload is gone', text: 'see [image]', refs: [at(4, uploadKey(a))], attachments: [], expected: [] },
        {
            name: 'a range over the placeholder of a picture on another file',
            text: 'see [image]',
            refs: [at(4, uploadKey(pdf))],
            attachments: [pdf],
            expected: []
        },
        {
            name: 'a range over the placeholder of a file on a file that is no picture',
            text: 'see [file]',
            refs: [{ from: 4, to: 10, key: uploadKey(pdf) }],
            attachments: [pdf],
            expected: [4]
        },
        {
            name: 'a range over the placeholder of a file on a picture',
            text: 'see [file]',
            refs: [{ from: 4, to: 10, key: uploadKey(a) }],
            attachments: [a],
            expected: []
        },
        {
            name: 'a range that covers more than the placeholder of its file',
            text: 'see [file] ',
            refs: [{ from: 4, to: 11, key: uploadKey(pdf) }],
            attachments: [pdf],
            expected: []
        },
        {
            name: 'two ranges over one place keep the first',
            text: '[image]',
            refs: [at(0, uploadKey(a)), at(0, uploadKey(a))],
            attachments: [a],
            expected: [0]
        },
        {
            name: 'ranges come back in reading order',
            text: '[image] [image]',
            refs: [at(8, uploadKey(a)), at(0, uploadKey(a))],
            attachments: [a],
            expected: [0, 8]
        }
    ];

    for (const entry of cases) {
        test(entry.name, () => {
            expect(validImageRefs(entry.text, entry.refs, entry.attachments).map((ref) => ref.from)).toEqual(entry.expected);
        });
    }
});

describe('numbers follow the reading order', () => {
    const a = upload('a.png');
    const b = upload('b.png');
    const c = upload('c.png');
    const pdf = upload('spec.pdf', 'application/pdf');

    const cases: Array<{ name: string; template: string; loose?: ChatAttachmentUpload[]; numbers: Record<string, number>; mentions: Record<string, number> }> =
        [
            { name: 'three pictures as they were attached', template: '{a} {b} {c}', numbers: { a: 1, b: 2, c: 3 }, mentions: { a: 1, b: 1, c: 1 } },
            { name: 'named in another order than attached', template: '{c} then {a}', numbers: { c: 1, a: 2, b: 3 }, mentions: { c: 1, a: 1 } },
            { name: 'one named twice around another', template: '{b} {a} {b}', numbers: { b: 1, a: 2, c: 3 }, mentions: { b: 2, a: 1 } },
            { name: 'none named', template: 'no pictures', numbers: { a: 1, b: 2, c: 3 }, mentions: {} },
            {
                name: 'a file that is no picture leaves the numbers of the pictures alone',
                template: '{b}',
                loose: [pdf],
                numbers: { b: 1, a: 2, c: 3 },
                mentions: { b: 1 }
            }
        ];

    for (const entry of cases) {
        test(entry.name, () => {
            const uploads = { a, b, c };
            const draft = draftOf(entry.template, uploads, entry.loose);
            const numbers = imageNumbers(draft.text, draft.imageRefs, draft.attachments);
            // How often the strip says each file is named; one the text never names is left out, as it draws no count.
            const mentions = new Map(
                draftFiles(draft.text, draft.imageRefs, draft.attachments).flatMap((file) => (file.times > 0 ? [[file.key, file.times] as const] : []))
            );
            const named = (values: Map<string, number>) =>
                Object.fromEntries(
                    Object.entries(uploads).flatMap(([name, file]) => (values.has(uploadKey(file)) ? [[name, values.get(uploadKey(file))]] : []))
                );

            expect(named(numbers)).toEqual(entry.numbers);
            expect(named(mentions)).toEqual(entry.mentions);
            // Any other file counts apart: the one loose PDF is file 1 whatever the pictures do.
            expect(numbers.get(uploadKey(pdf))).toBe(entry.loose === undefined ? undefined : 1);
        });
    }

    test('a pill put in before the others renumbers them without touching the text between', () => {
        const before = draftOf('compare {a} with {b}', { a, b });
        const after = draftOf('{c} compare {a} with {b}', { a, b, c });
        expect(toWire(before).text).toBe('compare [Image #1] with [Image #2]');
        expect(toWire(after).text).toBe('[Image #1] compare [Image #2] with [Image #3]');
        expect(after.text.slice(IMAGE_PLACEHOLDER.length + 1)).toBe(before.text);
    });
});

describe('what leaves the composer', () => {
    const a = upload('a.png');
    const b = upload('b.png');
    const c = upload('c.png');
    const pdf = upload('spec.pdf', 'application/pdf');

    test('pills become labels and the named pictures go first, in the order of their first mention', () => {
        const draft = draftOf('like {c} and {a}, then {c} again', { a, b, c }, [pdf]);
        const wire = toWire(draft);
        expect(wire.text).toBe('like [Image #1] and [Image #2], then [Image #1] again');
        expect(wire.attachments).toEqual([c, a, b, pdf]);
        // The strip shows them in the order they leave in.
        expect(draftFiles(draft.text, draft.imageRefs, draft.attachments).map((file) => file.upload)).toEqual(wire.attachments);
    });

    test('a file that is no picture keeps its place among the ones the text does not name', () => {
        const draft = { ...draftOf('see {b}', { a, b }), attachments: [pdf, a, b] };
        expect(toWire(draft).attachments).toEqual([b, pdf, a]);
    });

    test('a draft that names no picture leaves as it is, byte for byte', () => {
        const attachments = [a, pdf, b];
        const draft = { text: '  Look at these, `[image]` and [Image #9]  ', attachments };
        const wire = toWire(draft);
        expect(wire.text).toBe(draft.text);
        expect(wire.attachments).toBe(attachments);
    });

    test('no key and no range is in what leaves', () => {
        const draft = draftOf('like {a} and {b}', { a, b }, [pdf]);
        const wire = toWire(draft);
        const sent = JSON.stringify(wire);

        expect(Object.keys(wire).sort()).toEqual(['attachments', 'text']);
        expect(wire.attachments.every((file) => Object.keys(file).sort().join() === 'data,mime,name')).toBe(true);
        expect(sent).not.toContain(IMAGE_PLACEHOLDER);

        for (const file of draft.attachments) {
            expect(sent).not.toContain(uploadKey(file));
        }
    });

    test('a range that no longer stands leaves as the text it covers and keeps its file', () => {
        const draft = draftOf('see {a}', { a });
        const edited = { ...draft, text: 'see [imag]e' };
        expect(toWire(edited)).toEqual({ text: 'see [imag]e', attachments: [a] });
    });

    test('a typed label beside a loose picture stays text once it is sent', () => {
        const typed = { text: 'what is on [Image #1]?', attachments: [a] };
        const wire = toWire(typed);
        expect(wire).toEqual({ text: 'what is on \\[Image #1]?', attachments: [a] });
        expect(fromWire(wire.text, wire.attachments)).toEqual({ text: 'what is on \\[Image #1]?', imageRefs: [] });
        expect(toWire({ ...fromWire(wire.text, wire.attachments), attachments: [a] })).toEqual(wire);
    });

    test('a typed label beside a pill stays text and leaves the pill its number', () => {
        const draft = draftOf('see [Image #1] and {a}', { a });
        const wire = toWire(draft);

        expect(wire).toEqual({ text: 'see \\[Image #1] and [Image #1]', attachments: [a] });
        expect(fromWire(wire.text, wire.attachments).imageRefs).toEqual([{ from: 20, to: 27, key: uploadKey(a) }]);
    });

    test('a typed label in code or above the number of files is left as it is', () => {
        expect(toWire({ text: '`[Image #1]` and [Image #2]', attachments: [a] }).text).toBe('`[Image #1]` and [Image #2]');
    });
});

describe('what comes back in', () => {
    for (const entry of CHAT_IMAGE_CASES) {
        test(`the shared case: ${entry.name}`, () => {
            const attachments = entry.attachments.map((file) => upload(file.name, file.mime));
            const back = fromWire(entry.text, attachments);

            expect(back.imageRefs.map((ref) => attachments.findIndex((file) => uploadKey(file) === ref.key))).toEqual(
                entry.expected.map((label) => label.attachment)
            );

            expect(validImageRefs(back.text, back.imageRefs, attachments)).toEqual(back.imageRefs);
            // Each label became the placeholder of its kind, and what the wire never drew as a pill is still the text it was.
            expect(back.imageRefs.map((ref) => back.text.slice(ref.from, ref.to))).toEqual(
                entry.expected.map((label) => (label.kind === 'image' ? IMAGE_PLACEHOLDER : FILE_PLACEHOLDER))
            );

            // The text comes in with line feeds alone, so a line end of two characters counts one here.
            expect(back.text.length - back.imageRefs.reduce((sum, ref) => sum + ref.to - ref.from, 0)).toBe(
                entry.text.replaceAll('\r\n', '\n').length - entry.expected.reduce((sum, label) => sum + label.to - label.from, 0)
            );
        });
    }

    for (const entry of CHAT_IMAGE_CASES) {
        test(`there and back and out again: ${entry.name}`, () => {
            const attachments = entry.attachments.map((file) => upload(file.name, file.mime));
            const back = fromWire(entry.text, attachments);
            const wire = toWire({ ...back, attachments });
            const again = fromWire(wire.text, wire.attachments);

            // The message that leaves again names the same files at the same places, whatever numbers its labels got.
            expect(again.text).toBe(back.text);
            expect(again.imageRefs).toEqual(back.imageRefs);
            expect(toWire({ ...again, attachments: wire.attachments })).toEqual(wire);

            // A label that names nothing is text: without a pill the message leaves as it came, its files in the order they had.
            if (entry.expected.length === 0) {
                expect(wire).toEqual({ text: entry.text.replaceAll('\r\n', '\n'), attachments });
            }
        });
    }

    test('a label the transcript draws as a link or as code keeps its number and its file there and back', () => {
        const first = upload('a.pdf', 'application/pdf');
        const second = upload('b.pdf', 'application/pdf');

        // The proofs of the review: read as a mention, `[File #2]` came back as `[File #1]` with the files the other way around.
        const texts = [
            '[File #2][x]\n\n[x]: /abc',
            '~~~\ncode\n    ~~~\n[File #2]',
            // The proofs of the hercontrole: a title over two lines, a title on the next line, and a break in a list item.
            '[File #2][x]\n\n[x]: /abc "first\nsecond"',
            '[x]: /a\n  "see [File #2]"',
            '- ***\n      [File #2]',
            '[File #2][x]\n\n[x]: /abc (a\ntitle)'
        ];

        for (const text of texts) {
            const back = fromWire(text, [first, second]);

            expect(back).toEqual({ text, imageRefs: [] });
            expect(toWire({ ...back, attachments: [first, second] })).toEqual({ text, attachments: [first, second] });
        }
    });

    test('a label the transcript draws as a pill is one here too, and is numbered as the first file it names', () => {
        const first = upload('a.txt', 'text/plain');
        const second = upload('b.txt', 'text/plain');

        // The proofs of the hercontrole: these once read as a link or as part of a quote, and the pill was lost.
        for (const [text, sent] of [
            ['[File #2][x]\n\n> ~~~\n> [x]: /abc\n> ~~~', '[File #1][x]\n\n> ~~~\n> [x]: /abc\n> ~~~'],
            ['[File #2][x]\n\n>     [x]: /abc', '[File #1][x]\n\n>     [x]: /abc'],
            ['[File #2](a\\ b)', '[File #1](a\\ b)'],
            ['> ***\n[File #2]', '> ***\n[File #1]'],
            ['> you said\n> ---\n[File #2]', '> you said\n> ---\n[File #1]']
        ] as const) {
            const back = fromWire(text, [first, second]);
            const wire = toWire({ ...back, attachments: [first, second] });

            expect(back.imageRefs.map((ref) => ref.key)).toEqual([uploadKey(second)]);
            expect(wire).toEqual({ text: sent, attachments: [second, first] });
            // A second round leaves it as the first one did.
            expect(toWire({ ...fromWire(wire.text, wire.attachments), attachments: wire.attachments })).toEqual(wire);
        }
    });

    const a = upload('a.png');
    const b = upload('b.png');
    const c = upload('c.png');
    const pdf = upload('spec.pdf', 'application/pdf');
    const doc = upload('plan.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');

    const unambiguous: Array<{ name: string; template: string; loose?: ChatAttachmentUpload[] }> = [
        { name: 'three pictures in reading order', template: 'like {a} and {b} in the look of {c}' },
        { name: 'named in another order', template: '{c} before {a}' },
        { name: 'one named twice', template: '{b} then {a} then {b}' },
        { name: 'a loose picture and a PDF beside a named one', template: 'see {b}', loose: [pdf] },
        { name: 'a PDF named between two pictures', template: '{b} from {pdf} beside {a}' },
        { name: 'two files named in another order than attached', template: '{doc} replaces {pdf}' },
        { name: 'a file named twice around a picture', template: '{pdf} then {c} then {pdf}' },
        { name: 'an emoji before the pill', template: '\u{1F642} {a}' },
        { name: 'no pill at all', template: 'nothing named' }
    ];

    for (const entry of unambiguous) {
        test(`there and back keeps the relations: ${entry.name}`, () => {
            const draft = draftOf(entry.template, { a, b, c, pdf, doc }, entry.loose);
            const wire = toWire(draft);
            const back = fromWire(wire.text, wire.attachments);

            expect(back.text).toBe(draft.text);
            expect(back.imageRefs).toEqual(validImageRefs(draft.text, draft.imageRefs, draft.attachments));
            expect(toWire({ ...back, attachments: wire.attachments })).toEqual(wire);
        });
    }

    test('a label with a number past the pictures stays text', () => {
        expect(fromWire('see [Image #2]', [a])).toEqual({ text: 'see [Image #2]', imageRefs: [] });
    });

    test('a label in code or a quote stays text', () => {
        const text = '> [Image #1]\n\n`[Image #1]` and [Image #1]';
        const back = fromWire(text, [a]);
        expect(back.text).toBe('> [Image #1]\n\n`[Image #1]` and [image]');
        expect(back.imageRefs).toEqual([{ from: 31, to: 38, key: uploadKey(a) }]);
    });

    test('a file label becomes a range over the placeholder of a file, on the file its number counts to', () => {
        const back = fromWire('read [File #2] with [Image #1], not [File #3]', [pdf, a, doc]);

        expect(back.text).toBe('read [file] with [image], not [File #3]');
        expect(back.imageRefs).toEqual([
            { from: 5, to: 11, key: uploadKey(doc) },
            { from: 17, to: 24, key: uploadKey(a) }
        ]);
    });

    test('a file label beside pictures alone stays text', () => {
        expect(fromWire('see [File #1]', [a])).toEqual({ text: 'see [File #1]', imageRefs: [] });
    });
});

describe('what leaves', () => {
    for (const entry of CHAT_ATTACHMENT_ORDER_CASES) {
        test(`the shared case: ${entry.name}`, () => {
            const attachments = entry.attachments.map((file) => upload(file.name, file.mime));
            const draft = draftOf(entry.draft, Object.fromEntries(attachments.map((file, index) => [String(index), file])));
            const wire = toWire(draft);

            expect(wire.text).toBe(entry.expected.text);
            expect(wire.attachments.map((file) => attachments.indexOf(file))).toEqual(entry.expected.order);
            // The strip shows the same order under the same numbers.
            expect(draftFiles(draft.text, draft.imageRefs, draft.attachments).map((file) => file.upload)).toEqual(wire.attachments);
        });
    }

    test('a draft without a pill leaves with the same files it holds, a typed label escaped', () => {
        const attachments = [upload('spec.pdf', 'application/pdf'), upload('a.png')];
        const wire = toWire({ text: 'typed [File #1] and [Image #1]', attachments });

        expect(wire.text).toBe('typed \\[File #1] and \\[Image #1]');
        expect(wire.attachments).toBe(attachments);
        expect(toWire({ text: 'nothing named', attachments }).text).toBe('nothing named');
    });

    test('pictures and files count apart, each from one', () => {
        const a = upload('a.png');
        const pdf = upload('spec.pdf', 'application/pdf');
        const txt = upload('notes.txt', 'text/plain');
        const draft = draftOf('{txt} and {a} and {pdf}', { a, pdf, txt });

        expect(toWire(draft)).toEqual({ text: '[File #1] and [Image #1] and [File #2]', attachments: [txt, a, pdf] });
        expect(draftPills(draft.text, draft.imageRefs, draft.attachments).map((pill) => [pill.kind, pill.n])).toEqual([
            ['file', 1],
            ['image', 1],
            ['file', 2]
        ]);
    });
});

describe('a pill in code or a quote', () => {
    const a = upload('a.png');
    const b = upload('b.png');

    const cases: Array<{ name: string; template: string; inSentence: boolean }> = [
        { name: 'in a sentence', template: 'see {a} and {b}', inSentence: true },
        { name: 'in inline code', template: 'type `{a}` or see {b}', inSentence: false },
        { name: 'in a fenced block', template: '```\n{a}\n```\n{b}', inSentence: false },
        { name: 'on a quoted line', template: '> {a}\n\n{b}', inSentence: false },
        { name: 'on the line right after a quote', template: '> you said\n{a}\n\n{b}', inSentence: false },
        { name: 'in a quote in a list item', template: '- > {a}\n- {b}', inSentence: false },
        { name: 'in indented code', template: 'run:\n\n    {a}\n\n{b}', inSentence: false },
        { name: 'in inline code over two lines', template: 'type `x\n{a}` or see {b}', inSentence: false },
        { name: 'as the text of a link', template: 'open [{a}](https://example.com) or {b}', inSentence: false }
    ];

    for (const entry of cases) {
        test(`${entry.name} ${entry.inSentence ? 'names its picture' : 'is text that names nothing, and the picture stays'}`, () => {
            const draft = draftOf(entry.template, { a, b });
            const pills = draftPills(draft.text, draft.imageRefs, draft.attachments);
            const wire = toWire(draft);
            // A label the wire reads as text is no mention, so the picture it stands for counts after the one the sentence names.
            const [first, second] = entry.inSentence ? [a, b] : [b, a];

            expect(pills.map((pill) => pill.pill)).toEqual([entry.inSentence, true]);
            expect(pills.map((pill) => pill.n)).toEqual(entry.inSentence ? [1, 2] : [2, 1]);
            expect(wire.attachments).toEqual([first, second]);
            expect(wire.text).toBe(
                entry.template.replace('{a}', entry.inSentence ? '[Image #1]' : '[Image #2]').replace('{b}', entry.inSentence ? '[Image #2]' : '[Image #1]')
            );
            expect(draftFiles(draft.text, draft.imageRefs, draft.attachments).map((file) => [file.upload.name, file.n, file.times])).toEqual([
                [first.name, 1, 1],
                [second.name, 2, entry.inSentence ? 1 : 0]
            ]);
        });
    }

    test('a quoted picture before a named one keeps its number and its place there and back and out again', () => {
        const draft = draftOf('> {a}\n\nsee {b}', { a, b });
        const wire = toWire(draft);

        // The shared reader draws only the second label, so that one is the first picture of the message.
        expect(wire).toEqual({ text: '> [Image #2]\n\nsee [Image #1]', attachments: [b, a] });

        const back = fromWire(wire.text, wire.attachments);
        expect(back.imageRefs.map((ref) => ref.key)).toEqual([uploadKey(b)]);
        expect(toWire({ ...back, attachments: wire.attachments })).toEqual(wire);
    });

    test('a draft whose only pill stands in code sends its files in the order it holds them', () => {
        const draft = draftOf('`{b}`', { a, b });
        expect(toWire(draft)).toEqual({ text: '`[Image #2]`', attachments: [a, b] });
    });

    test('a file in code is the label as text under the number it is sent with, and no mention', () => {
        const pdf = upload('spec.pdf', 'application/pdf');
        const txt = upload('notes.txt', 'text/plain');
        const draft = draftOf('run `{pdf}` on {txt}', { pdf, txt });
        const pills = draftPills(draft.text, draft.imageRefs, draft.attachments);

        expect(pills.map((pill) => [pill.kind, pill.n, pill.pill])).toEqual([
            ['file', 2, false],
            ['file', 1, true]
        ]);
        expect(toWire(draft)).toEqual({ text: 'run `[File #2]` on [File #1]', attachments: [txt, pdf] });
        expect(draftFiles(draft.text, draft.imageRefs, draft.attachments).map((file) => [file.upload.name, file.times])).toEqual([
            ['notes.txt', 1],
            ['spec.pdf', 0]
        ]);
    });
});

describe('a stored draft', () => {
    const a = upload('a.png');
    const b = upload('b.png');

    test('keeps its ranges by the place of their file and finds them on the uploads it reads back', () => {
        const draft = draftOf('{b} over {a}', { a, b });
        const stored = JSON.parse(JSON.stringify({ text: draft.text, attachments: draft.attachments, imageRefs: storedImageRefs(draft) }));
        const restored = restoredImageRefs(stored.text, stored.imageRefs, stored.attachments);

        expect(stored.imageRefs).toEqual([
            { from: 0, to: 7, at: 1 },
            { from: 13, to: 20, at: 0 }
        ]);

        expect(restored.map((ref) => ref.key)).toEqual([uploadKey(stored.attachments[1]), uploadKey(stored.attachments[0])]);
        expect(toWire({ ...stored, imageRefs: restored }).text).toBe('[Image #1] over [Image #2]');
    });

    test('drops what no longer fits its text or its files', () => {
        expect(restoredImageRefs('see [image]', [{ from: 4, to: 11, at: 3 }], [a])).toEqual([]);
        expect(restoredImageRefs('see [imag]e', [{ from: 4, to: 11, at: 0 }], [a])).toEqual([]);
        expect(restoredImageRefs('see [image]', 'nonsense', [a])).toEqual([]);
        expect(restoredImageRefs('see [image]', [null, { from: 4 }], [a])).toEqual([]);
    });

    test('keeps the range of a file that is no picture', () => {
        const pdf = upload('spec.pdf', 'application/pdf');
        const draft = draftOf('{a} from {pdf}', { pdf, a });
        const stored = JSON.parse(JSON.stringify({ text: draft.text, attachments: draft.attachments, imageRefs: storedImageRefs(draft) }));
        const restored = restoredImageRefs(stored.text, stored.imageRefs, stored.attachments);

        expect(stored.text).toBe('[image] from [file]');
        expect(stored.imageRefs).toEqual([
            { from: 0, to: 7, at: 1 },
            { from: 13, to: 19, at: 0 }
        ]);
        expect(toWire({ ...stored, imageRefs: restored })).toEqual({
            text: '[Image #1] from [File #1]',
            attachments: [stored.attachments[1], stored.attachments[0]]
        });
        // A range that points at a file of the other kind no longer fits its text.
        expect(restoredImageRefs(stored.text, [{ from: 0, to: 7, at: 0 }], stored.attachments)).toEqual([]);
    });
});

test('ranges move with the text put before them', () => {
    expect(shiftImageRefs([{ from: 1, to: 8, key: 'k' }], 5)).toEqual([{ from: 6, to: 13, key: 'k' }]);
});

describe('the strip of a draft', () => {
    const a = upload('a.png');
    const b = upload('b.png');
    const c = upload('c.png');
    const pdf = upload('spec.pdf', 'application/pdf');

    test('shows the files in the order they are sent, each with its number and how often it is named', () => {
        const draft = draftOf('{c} then {a} and {c}', { a, b, c }, [pdf]);

        expect(draftFiles(draft.text, draft.imageRefs, draft.attachments).map((file) => [file.upload.name, file.kind, file.n, file.times])).toEqual([
            ['c.png', 'image', 1, 2],
            ['a.png', 'image', 2, 1],
            ['b.png', 'image', 3, 0],
            ['spec.pdf', 'file', 1, 0]
        ]);
    });

    test('a file that is no picture has a number of its own and counts how often it is named', () => {
        const txt = upload('notes.txt', 'text/plain');
        const draft = draftOf('{txt} quotes {a}, and {txt} again', { a, pdf, txt });

        expect(draftFiles(draft.text, draft.imageRefs, draft.attachments).map((file) => [file.upload.name, file.kind, file.n, file.times])).toEqual([
            ['notes.txt', 'file', 1, 2],
            ['a.png', 'image', 1, 1],
            ['spec.pdf', 'file', 2, 0]
        ]);
    });

    test('a draft that names nothing keeps the order its files were added in', () => {
        expect(draftFiles('text', [], [pdf, b, a]).map((file) => [file.upload.name, file.n])).toEqual([
            ['spec.pdf', 1],
            ['b.png', 1],
            ['a.png', 2]
        ]);
    });

    test('each file is found by the key of its upload', () => {
        expect(draftFiles('', [], [a, pdf]).map((file) => file.key)).toEqual([uploadKey(a), uploadKey(pdf)]);
    });
});

describe('a message with the line ends of another machine', () => {
    const a = upload('a.png');
    const spec = upload('spec.pdf', 'application/pdf');

    test('comes in with line feeds alone, each pill over its own placeholder', () => {
        // The proof of the review: the range once stood at 3 to 10, past the nine characters the editor holds.
        const back = fromWire('a\r\n[Image #1]', [a]);

        expect(back).toEqual({ text: 'a\n[image]', imageRefs: [{ from: 2, to: 9, key: uploadKey(a) }] });
        expect(validImageRefs(back.text, back.imageRefs, [a])).toEqual(back.imageRefs);
    });

    test('over several lines and both kinds, there and back', () => {
        const back = fromWire('see [Image #1]\r\n\r\nand [File #1]\rthen\r\n[Image #1] again', [a, spec]);

        expect(back.text).toBe('see [image]\n\nand [file]\nthen\n[image] again');
        expect(back.imageRefs.map((ref) => back.text.slice(ref.from, ref.to))).toEqual(['[image]', '[file]', '[image]']);
        expect(toWire({ ...back, attachments: [a, spec] })).toEqual({
            text: 'see [Image #1]\n\nand [File #1]\nthen\n[Image #1] again',
            attachments: [a, spec]
        });
    });

    test('ranges counted over such a text move with the characters that go', () => {
        const text = 'one\r\n[image]\r\ntwo\r[file] [image]';
        const refs = [
            { from: 5, to: 12, key: 'k1' },
            { from: 18, to: 24, key: 'k2' },
            { from: 25, to: 32, key: 'k3' }
        ];
        const moved = withLineFeeds(text, refs);

        expect(moved.text).toBe('one\n[image]\ntwo\n[file] [image]');
        expect(moved.refs.map((ref) => [moved.text.slice(ref.from, ref.to), ref.key])).toEqual([
            ['[image]', 'k1'],
            ['[file]', 'k2'],
            ['[image]', 'k3']
        ]);
    });

    test('a text with line feeds alone is handed back as it is', () => {
        const refs = [{ from: 2, to: 9, key: 'k1' }];
        const same = withLineFeeds('a\n[image]', refs);

        expect(same.refs).toBe(refs);
        expect(same.text).toBe('a\n[image]');
    });
});

describe('one reading per version of a draft', () => {
    const a = upload('a.png');
    const b = upload('b.png');

    test('the pills and the strip of the same text, ranges and files are read once and handed out again', () => {
        const draft = draftOf('see {a} and `{b}`', { a, b });
        const pills = draftPills(draft.text, draft.imageRefs, draft.attachments);
        const files = draftFiles(draft.text, draft.imageRefs, draft.attachments);

        expect(draftPills(draft.text, draft.imageRefs, draft.attachments)).toBe(pills);
        expect(draftFiles(draft.text, draft.imageRefs, draft.attachments)).toBe(files);
        // A text that reads the same is the same version, whichever string holds it.
        expect(draftPills(`${draft.text.slice(0, 3)}${draft.text.slice(3)}`, draft.imageRefs, draft.attachments)).toBe(pills);
    });

    test('another text, another list of ranges or another list of files is another version', () => {
        const draft = draftOf('see {a} and {b}', { a, b });
        const pills = draftPills(draft.text, draft.imageRefs, draft.attachments);

        expect(pills.map((pill) => pill.pill)).toEqual([true, true]);
        // The same ranges under a text that puts the first in a quote: typing before the first pill of a line does this.
        const quoted = `> e ${draft.text.slice(4)}`;
        expect(draftPills(quoted, draft.imageRefs, draft.attachments).map((pill) => pill.pill)).toEqual([false, false]);
        // The version a change started on is still known beside the one it left.
        expect(draftPills(draft.text, draft.imageRefs, draft.attachments)).toBe(pills);
        expect(draftPills(draft.text, [...draft.imageRefs], draft.attachments)).not.toBe(pills);
        expect(draftPills(draft.text, draft.imageRefs, [...draft.attachments])).not.toBe(pills);
    });

    test('a draft without a range keeps nothing: each asks anew, and no file is held on to', () => {
        const loose = [a, b];

        expect(draftFiles('typed', [], loose)).not.toBe(draftFiles('typed', [], loose));
        expect(draftFiles('typed', [], loose).map((file) => [file.upload, file.n, file.times])).toEqual([
            [a, 1, 0],
            [b, 2, 0]
        ]);
    });
});
