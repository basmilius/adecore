import { describe, expect, test } from 'bun:test';
import { CHAT_IMAGE_CASES, type ChatAttachmentUpload } from '@adecore/agent-contracts';
import {
    attachmentsInWireOrder,
    draftFiles,
    draftPills,
    fromWire,
    IMAGE_PLACEHOLDER,
    imageMentions,
    imageNumbers,
    restoredImageRefs,
    shiftImageRefs,
    storedImageRefs,
    toWire,
    uploadKey,
    validImageRefs,
    type ImageRef
} from './image-refs';

const upload = (name: string, mime = 'image/png'): ChatAttachmentUpload => ({ name, mime, data: 'AAAA' });

/* A draft written the way a person reads it: `{a}` is a pill of the upload under that letter. */
function draftOf(template: string, uploads: Record<string, ChatAttachmentUpload>, loose: ChatAttachmentUpload[] = []) {
    const imageRefs: ImageRef[] = [];
    let text = '';
    let cursor = 0;

    for (const match of template.matchAll(/\{(\w+)\}/g)) {
        text += template.slice(cursor, match.index);
        imageRefs.push({ from: text.length, to: text.length + IMAGE_PLACEHOLDER.length, key: uploadKey(uploads[match[1]!]!) });
        text += IMAGE_PLACEHOLDER;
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
        { name: 'a range on a file that is no picture', text: 'see [image]', refs: [at(4, uploadKey(pdf))], attachments: [pdf], expected: [] },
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
            { name: 'a file that is no picture has no number', template: '{b}', loose: [pdf], numbers: { b: 1, a: 2, c: 3 }, mentions: { b: 1 } }
        ];

    for (const entry of cases) {
        test(entry.name, () => {
            const uploads = { a, b, c };
            const draft = draftOf(entry.template, uploads, entry.loose);
            const numbers = imageNumbers(draft.text, draft.imageRefs, draft.attachments);
            const mentions = imageMentions(draft.text, draft.imageRefs, draft.attachments);
            const named = (values: Map<string, number>) =>
                Object.fromEntries(
                    Object.entries(uploads).flatMap(([name, file]) => (values.has(uploadKey(file)) ? [[name, values.get(uploadKey(file))]] : []))
                );

            expect(named(numbers)).toEqual(entry.numbers);
            expect(named(mentions)).toEqual(entry.mentions);
            expect(numbers.has(uploadKey(pdf))).toBe(false);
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
        expect(attachmentsInWireOrder(draft.text, draft.imageRefs, draft.attachments)).toEqual(wire.attachments);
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

    test('a typed label beside a loose picture is a reference once it is sent', () => {
        const typed = { text: 'what is on [Image #1]?', attachments: [a] };
        const wire = toWire(typed);
        expect(wire).toEqual({ text: 'what is on [Image #1]?', attachments: [a] });
        expect(fromWire(wire.text, wire.attachments).imageRefs).toEqual([{ from: 11, to: 18, key: uploadKey(a) }]);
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
            // What the wire never drew as a picture is still the text it was.
            expect(back.text.replaceAll(IMAGE_PLACEHOLDER, '').length).toBe(
                entry.text.length - entry.expected.reduce((sum, label) => sum + label.to - label.from, 0)
            );
        });
    }

    const a = upload('a.png');
    const b = upload('b.png');
    const c = upload('c.png');
    const pdf = upload('spec.pdf', 'application/pdf');

    const unambiguous: Array<{ name: string; template: string; loose?: ChatAttachmentUpload[] }> = [
        { name: 'three pictures in reading order', template: 'like {a} and {b} in the look of {c}' },
        { name: 'named in another order', template: '{c} before {a}' },
        { name: 'one named twice', template: '{b} then {a} then {b}' },
        { name: 'a loose picture and a PDF beside a named one', template: 'see {b}', loose: [pdf] },
        { name: 'an emoji before the pill', template: '\u{1F642} {a}' },
        { name: 'no pill at all', template: 'nothing named' }
    ];

    for (const entry of unambiguous) {
        test(`there and back keeps the relations: ${entry.name}`, () => {
            const draft = draftOf(entry.template, { a, b, c }, entry.loose);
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
});

describe('a pill in code or a quote', () => {
    const a = upload('a.png');
    const b = upload('b.png');

    const cases: Array<{ name: string; template: string; inSentence: boolean }> = [
        { name: 'in a sentence', template: 'see {a} and {b}', inSentence: true },
        { name: 'in inline code', template: 'type `{a}` or see {b}', inSentence: false },
        { name: 'in a fenced block', template: '```\n{a}\n```\n{b}', inSentence: false },
        { name: 'on a quoted line', template: '> {a}\n{b}', inSentence: false }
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
            expect(imageMentions(draft.text, draft.imageRefs, draft.attachments).get(uploadKey(a))).toBe(entry.inSentence ? 1 : undefined);
            expect(draftFiles(draft.text, draft.imageRefs, draft.attachments).map((file) => [file.upload.name, file.n, file.times])).toEqual([
                [first.name, 1, 1],
                [second.name, 2, entry.inSentence ? 1 : 0]
            ]);
        });
    }

    test('a quoted picture before a named one keeps its number and its place there and back and out again', () => {
        const draft = draftOf('> {a}\nsee {b}', { a, b });
        const wire = toWire(draft);

        // The shared reader draws only the second label, so that one is the first picture of the message.
        expect(wire).toEqual({ text: '> [Image #2]\nsee [Image #1]', attachments: [b, a] });

        const back = fromWire(wire.text, wire.attachments);
        expect(back.imageRefs.map((ref) => ref.key)).toEqual([uploadKey(b)]);
        expect(toWire({ ...back, attachments: wire.attachments })).toEqual(wire);
    });

    test('a draft whose only pill stands in code sends its files in the order it holds them', () => {
        const draft = draftOf('`{b}`', { a, b });
        expect(toWire(draft)).toEqual({ text: '`[Image #2]`', attachments: [a, b] });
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
});

test('ranges move with the text put before them', () => {
    expect(shiftImageRefs([{ from: 1, to: 8, key: 'k' }], 5)).toEqual([{ from: 6, to: 13, key: 'k' }]);
});

describe('the strip of a draft', () => {
    const a = upload('a.png');
    const b = upload('b.png');
    const c = upload('c.png');
    const pdf = upload('spec.pdf', 'application/pdf');

    test('shows the files in the order they are sent, each picture with its number and how often it is named', () => {
        const draft = draftOf('{c} then {a} and {c}', { a, b, c }, [pdf]);

        expect(draftFiles(draft.text, draft.imageRefs, draft.attachments).map((file) => [file.upload.name, file.n, file.times])).toEqual([
            ['c.png', 1, 2],
            ['a.png', 2, 1],
            ['b.png', 3, 0],
            ['spec.pdf', null, 0]
        ]);
    });

    test('a draft that names nothing keeps the order its files were added in', () => {
        expect(draftFiles('text', [], [pdf, b, a]).map((file) => [file.upload.name, file.n])).toEqual([
            ['spec.pdf', null],
            ['b.png', 1],
            ['a.png', 2]
        ]);
    });

    test('each file is found by the key of its upload', () => {
        expect(draftFiles('', [], [a, pdf]).map((file) => file.key)).toEqual([uploadKey(a), uploadKey(pdf)]);
    });
});
