import { describe, expect, test } from 'bun:test';
import { CHAT_ATTACHMENTS_MAX_COUNT } from '@adecore/agent-contracts';
import { EditorSelection, Transaction, type TransactionSpec } from '@codemirror/state';
import { FILE_PLACEHOLDER, IMAGE_PLACEHOLDER, toWire, uploadKey, type ImageRef } from '../../image-refs';
import { Draft, parse, stateWith, upload } from './image-draft.fixture.test';
import {
    addImages,
    changeImages,
    externalChange,
    imagesChange,
    imagesOf,
    pillsOf,
    releaseImport,
    reserveImport,
    setImages,
    syncFromOutside
} from './image-field';
import { insertAtPlaceHeld } from './insert';

describe('a pill and its picture leave and come back together', () => {
    test('deleting the pill takes the picture, and one undo brings back both, the same upload', () => {
        const a = upload('a.png');
        const draft = new Draft('see {a} here', { a });
        const pill = draft.at(0);

        draft.remove(pill.from, pill.to);
        expect(draft.read()).toBe('see  here');
        expect(draft.files()).toEqual([]);

        expect(draft.undo()).toBe(true);
        expect(draft.read()).toBe('see {a1} here');
        expect(imagesOf(draft.state).uploads[0]).toBe(a);

        expect(draft.redo()).toBe(true);
        expect(draft.read()).toBe('see  here');
        expect(draft.files()).toEqual([]);

        expect(draft.undo()).toBe(true);
        expect(draft.read()).toBe('see {a1} here');
        expect(draft.undo()).toBe(false);
    });

    test('a picture named twice goes only with its last pill', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('{a} and {b} and {a}', { a, b });

        draft.remove(draft.at(0).from, draft.at(0).to);
        expect(draft.read()).toBe(' and {b1} and {a2}');
        expect(draft.files()).toEqual(['a.png', 'b.png']);

        draft.remove(draft.at(1).from, draft.at(1).to);
        expect(draft.read()).toBe(' and {b1} and ');
        expect(draft.files()).toEqual(['b.png']);

        draft.undo();
        expect(draft.read()).toBe(' and {b1} and {a2}');
        expect(draft.files()).toEqual(['a.png', 'b.png']);
        draft.undo();
        expect(draft.read()).toBe('{a1} and {b2} and {a1}');
    });

    test('a selection over several pills takes each picture it held the last mention of', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const c = upload('c.png');
        const draft = new Draft('{a} {b} {c} and {a}', { a, b, c });

        draft.remove(0, draft.at(2).to);
        expect(draft.read()).toBe(' and {a1}');
        expect(draft.files()).toEqual(['a.png']);

        draft.undo();
        expect(draft.read()).toBe('{a1} {b2} {c3} and {a1}');
        expect(draft.files()).toEqual(['a.png', 'b.png', 'c.png']);
    });

    test('typing over a selection with a pill in it takes the picture in the same step', () => {
        const a = upload('a.png');
        const draft = new Draft('see {a} here', { a });

        draft.apply({ changes: { from: 0, to: draft.state.doc.length, insert: 'new' }, userEvent: 'input.type' });
        expect(draft.read()).toBe('new');
        expect(draft.files()).toEqual([]);
        draft.undo();
        expect(draft.read()).toBe('see {a1} here');
        expect(draft.files()).toEqual(['a.png']);
    });

    test('a change inside the placeholder unmakes the pill and leaves the rest as text', () => {
        const a = upload('a.png');
        const draft = new Draft('see {a}', { a });

        draft.remove(draft.at(0).from + 1, draft.at(0).from + 2);
        expect(draft.read()).toBe('see [mage]');
        expect(draft.files()).toEqual([]);
    });
});

describe('a pill of a file that is no picture', () => {
    const pdf = upload('spec.pdf', 'application/pdf');
    const txt = upload('notes.txt', 'text/plain');
    const a = upload('a.png');

    test('deleting it takes the file, and one undo brings back both, the same upload', () => {
        const draft = new Draft('read {pdf} first', { pdf });
        const pill = draft.at(0);

        expect(draft.state.doc.toString()).toBe('read [file] first');
        draft.remove(pill.from, pill.to);
        expect(draft.read()).toBe('read  first');
        expect(draft.files()).toEqual([]);

        expect(draft.undo()).toBe(true);
        expect(draft.read()).toBe('read {pdf1} first');
        expect(imagesOf(draft.state).uploads[0]).toBe(pdf);

        expect(draft.redo()).toBe(true);
        expect(draft.files()).toEqual([]);
        expect(draft.undo()).toBe(true);
        expect(draft.read()).toBe('read {pdf1} first');
    });

    test('a file named twice goes only with its last pill', () => {
        const draft = new Draft('{pdf} and {txt} and {pdf}', { pdf, txt });

        draft.remove(draft.at(0).from, draft.at(0).to);
        expect(draft.read()).toBe(' and {txt1} and {pdf2}');
        expect(draft.files()).toEqual(['spec.pdf', 'notes.txt']);

        draft.remove(draft.at(1).from, draft.at(1).to);
        expect(draft.read()).toBe(' and {txt1} and ');
        expect(draft.files()).toEqual(['notes.txt']);

        draft.undo();
        draft.undo();
        expect(draft.read()).toBe('{pdf1} and {txt2} and {pdf1}');
    });

    test('a selection over pills of both kinds takes each file, and an undo gives each pill back its own', () => {
        const draft = new Draft('{pdf} {a} {txt} and {a}', { pdf, a, txt });

        draft.remove(0, draft.at(2).to);
        expect(draft.read()).toBe(' and {a1}');
        expect(draft.files()).toEqual(['a.png']);

        draft.undo();
        expect(draft.read()).toBe('{pdf1} {a1} {txt2} and {a1}');
        expect(draft.state.doc.toString()).toBe('[file] [image] [file] and [image]');
        expect(draft.files()).toEqual(['spec.pdf', 'a.png', 'notes.txt']);
    });

    test('a change inside its placeholder unmakes the pill and leaves the rest as text', () => {
        const draft = new Draft('see {pdf}', { pdf });

        draft.remove(draft.at(0).from + 1, draft.at(0).from + 2);
        expect(draft.read()).toBe('see [ile]');
        expect(draft.files()).toEqual([]);
    });

    test('typed text that reads like its placeholder is never a pill', () => {
        const draft = new Draft('', {}, [pdf]);
        draft.type(0, `see ${FILE_PLACEHOLDER}`);

        expect(pillsOf(draft.state)).toEqual([]);
        expect(toWire({ text: draft.state.doc.toString(), attachments: [pdf], imageRefs: imagesOf(draft.state).refs })).toEqual({
            text: 'see [file]',
            attachments: [pdf]
        });
    });

    test('one nothing names stays through an edit of the text', () => {
        const draft = new Draft('some text', {}, [pdf]);

        draft.remove(0, draft.state.doc.length);
        expect(draft.files()).toEqual(['spec.pdf']);
    });

    test('dragged to another place with a picture beside it, each is still a pill of its own file', () => {
        const draft = new Draft('{pdf} {a} before after', { pdf, a });
        const end = draft.state.doc.length;

        draft.apply({
            changes: [
                { from: 0, to: draft.at(1).to },
                { from: end, insert: ` ${FILE_PLACEHOLDER} ${IMAGE_PLACEHOLDER}` }
            ],
            userEvent: 'move.drop'
        });

        expect(draft.read()).toBe(' before after {pdf1} {a1}');
        expect(draft.files()).toEqual(['spec.pdf', 'a.png']);

        draft.undo();
        expect(draft.read()).toBe('{pdf1} {a1} before after');
    });

    test('in code it keeps its file, is the label as text and is no mention for the numbers', () => {
        const draft = new Draft('`{pdf}` and {txt}', { pdf, txt });

        expect(pillsOf(draft.state).map((pill) => [pill.kind, pill.n, pill.pill])).toEqual([
            ['file', 2, false],
            ['file', 1, true]
        ]);
        expect(draft.files()).toEqual(['spec.pdf', 'notes.txt']);
    });
});

describe('an undo after the text changed from outside', () => {
    test('still finds the place of the pill it brings back', () => {
        const a = upload('a.png');
        const draft = new Draft('one {a} two', { a });
        const pill = draft.at(0);

        draft.remove(pill.from, pill.to);
        // A pick from a menu or an offered text reaches the editor outside its history.
        draft.apply({
            changes: { from: 0, insert: 'A much longer opening line. ' },
            annotations: [externalChange.of(true), Transaction.addToHistory.of(false)]
        });
        draft.apply({
            changes: { from: draft.state.doc.length, insert: ' and an ending' },
            annotations: [externalChange.of(true), Transaction.addToHistory.of(false)]
        });

        expect(draft.undo()).toBe(true);
        expect(draft.read()).toBe('A much longer opening line. one {a1} two and an ending');
        expect(draft.files()).toEqual(['a.png']);
    });

    test('two pills taken out in two steps each come back in their own', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('{a}{b}', { a, b });

        draft.remove(draft.at(1).from, draft.at(1).to);
        draft.apply({ selection: { anchor: 0 } });
        draft.remove(draft.at(0).from, draft.at(0).to);
        expect(draft.read()).toBe('');

        draft.undo();
        expect(draft.read()).toBe('{a1}');
        draft.undo();
        expect(draft.read()).toBe('{a1}{b2}');
    });
});

describe('a picture nothing names', () => {
    const edits: Array<{ name: string; run(draft: Draft): void }> = [
        { name: 'typing', run: (draft) => void draft.type(0, 'Look, ') },
        { name: 'deleting all the text', run: (draft) => void draft.remove(0, draft.state.doc.length) },
        { name: 'deleting the pill of another picture', run: (draft) => void draft.remove(draft.at(0).from, draft.at(0).to) },
        { name: 'typing the placeholder by hand', run: (draft) => void draft.type(0, `${IMAGE_PLACEHOLDER} `) },
        {
            name: 'an undo and a redo',
            run: (draft) => {
                draft.type(0, 'x');
                draft.undo();
                draft.redo();
            }
        }
    ];

    for (const edit of edits) {
        test(`stays through ${edit.name}`, () => {
            const a = upload('a.png');
            const loose = upload('loose.png');
            const pdf = upload('spec.pdf', 'application/pdf');
            const draft = new Draft('see {a} here', { a }, [loose, pdf]);

            edit.run(draft);
            expect(draft.files()).toContain('loose.png');
            expect(draft.files()).toContain('spec.pdf');
        });
    }

    test('typed text that reads like the placeholder is never a pill', () => {
        const a = upload('a.png');
        const draft = new Draft('', {}, [a]);
        draft.type(0, `see ${IMAGE_PLACEHOLDER}`);
        expect(pillsOf(draft.state)).toEqual([]);
        expect(toWire({ text: draft.state.doc.toString(), attachments: [a], imageRefs: imagesOf(draft.state).refs })).toEqual({
            text: 'see [image]',
            attachments: [a]
        });
    });
});

describe('numbers', () => {
    test('a pill put in before the others renumbers them without a change to their text', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const c = upload('c.png');
        const draft = new Draft('compare {a} with {b}', { a, b });
        const before = draft.state.doc.toString();
        draft.uploads.c = c;

        draft.apply({
            changes: { from: 0, insert: `${IMAGE_PLACEHOLDER} ` },
            effects: addImages.of({ uploads: [c], refs: [{ from: 0, to: IMAGE_PLACEHOLDER.length, key: uploadKey(c) }] }),
            userEvent: 'input.paste'
        });

        expect(draft.read()).toBe('{c1} compare {a2} with {b3}');
        expect(draft.state.doc.toString().slice(IMAGE_PLACEHOLDER.length + 1)).toBe(before);

        draft.undo();
        expect(draft.read()).toBe('compare {a1} with {b2}');
        // The picture came with the pill, so it leaves with it.
        expect(draft.files()).toEqual(['a.png', 'b.png']);
        draft.redo();
        expect(draft.read()).toBe('{c1} compare {a2} with {b3}');
        expect(draft.files()).toEqual(['a.png', 'b.png', 'c.png']);
    });

    test('ranges move with text typed before, between and after them', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('{a}{b}', { a, b });

        draft.type(0, 'x').type(draft.at(0).to, 'y').type(draft.state.doc.length, 'z');
        expect(draft.read()).toBe('x{a1}y{b2}z');
    });
});

describe('the bin an undo reads from', () => {
    test('holds no more than a draft may, and a range whose upload it let go of comes back as text', () => {
        const first = upload('first.png');
        const draft = new Draft('{first} ', { first });
        draft.remove(0, IMAGE_PLACEHOLDER.length);

        for (let i = 0; i < CHAT_ATTACHMENTS_MAX_COUNT; i++) {
            const more = upload(`more-${i}.png`);
            const at = draft.state.doc.length;

            draft.apply({
                changes: { from: at, insert: IMAGE_PLACEHOLDER },
                effects: addImages.of({ uploads: [more], refs: [{ from: at, to: at + IMAGE_PLACEHOLDER.length, key: uploadKey(more) }] }),
                annotations: Transaction.addToHistory.of(false)
            });

            draft.apply({ changes: { from: at, to: at + IMAGE_PLACEHOLDER.length }, annotations: Transaction.addToHistory.of(false) });
        }

        expect(imagesOf(draft.state).bin.length).toBe(CHAT_ATTACHMENTS_MAX_COUNT);
        expect(imagesOf(draft.state).bin).not.toContain(first);

        draft.undo();
        expect(draft.state.doc.toString()).toBe('[image] ');
        expect(pillsOf(draft.state)).toEqual([]);
        expect(draft.files()).toEqual([]);
    });

    test('is emptied when the draft is replaced from outside', () => {
        const a = upload('a.png');
        const draft = new Draft('{a}', { a });
        draft.remove(0, IMAGE_PLACEHOLDER.length);
        expect(imagesOf(draft.state).bin).toEqual([a]);

        draft.apply({ effects: setImages.of({ uploads: [], refs: [], fresh: true }), annotations: externalChange.of(true) });
        expect(imagesOf(draft.state).bin).toEqual([]);
    });
});

describe('a change from outside the editor', () => {
    test('never takes a picture with the pill it replaces', () => {
        const a = upload('a.png');
        const draft = new Draft('see {a}', { a });

        draft.apply({
            changes: { from: 0, to: draft.state.doc.length, insert: 'A recalled prompt with [Image #1]' },
            annotations: [externalChange.of(true), Transaction.addToHistory.of(false)]
        });

        expect(draft.read()).toBe('A recalled prompt with [Image #1]');
        expect(draft.files()).toEqual(['a.png']);
    });

    test('keeps the ranges around text put in beside them', () => {
        const a = upload('a.png');
        const draft = new Draft('see {a}', { a });
        const end = draft.state.doc.length;

        draft.apply({
            changes: { from: end, insert: '\n\nAn offer with [Image #1]' },
            annotations: [externalChange.of(true), Transaction.addToHistory.of(false)]
        });
        expect(draft.read()).toBe('see {a1}\n\nAn offer with [Image #1]');
    });

    test('sets files without touching the ranges, and drops the ranges of a file it took', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('{a} {b}', { a, b });
        const refs = imagesOf(draft.state).refs;
        const more = upload('more.png');

        draft.apply({ effects: setImages.of({ uploads: [a, b, more], refs: null, fresh: false }), annotations: externalChange.of(true) });
        expect(imagesOf(draft.state).refs).toBe(refs);
        expect(draft.files()).toEqual(['a.png', 'b.png', 'more.png']);

        draft.apply({ effects: setImages.of({ uploads: [b, more], refs: null, fresh: true }), annotations: externalChange.of(true) });
        expect(draft.read()).toBe('[image] {b1}');
    });

    test('sets ranges the draft made itself, and only the ones that stand', () => {
        const a = upload('a.png');
        const draft = new Draft('[image] and [image]', {}, [a]);
        const given: ImageRef[] = [
            { from: 0, to: 7, key: uploadKey(a) },
            { from: 12, to: 19, key: 'no-such-upload' }
        ];

        draft.apply({ effects: setImages.of({ uploads: [a], refs: given, fresh: true }), annotations: externalChange.of(true) });
        expect(imagesOf(draft.state).refs).toEqual([given[0]!]);
    });
});

describe('a selection never ends inside a pill', () => {
    const a = upload('a.png');

    test('a caret set inside one steps to its end', () => {
        const draft = new Draft('see {a} here', { a });
        draft.apply({ selection: { anchor: draft.at(0).from + 3 } });
        expect(draft.state.selection.main.head).toBe(draft.at(0).to);
    });

    test('half a pill selected is the whole pill, in either direction', () => {
        const draft = new Draft('see {a} here', { a });
        const pill = draft.at(0);

        draft.apply({ selection: EditorSelection.range(1, pill.from + 2) });
        expect([draft.state.selection.main.anchor, draft.state.selection.main.head]).toEqual([1, pill.to]);

        draft.apply({ selection: EditorSelection.range(draft.state.doc.length, pill.from + 2) });
        expect([draft.state.selection.main.anchor, draft.state.selection.main.head]).toEqual([draft.state.doc.length, pill.from]);
    });

    test('a caret beside a pill stays where it is', () => {
        const draft = new Draft('see {a} here', { a });
        draft.apply({ selection: { anchor: draft.at(0).from } });
        expect(draft.state.selection.main.head).toBe(draft.at(0).from);
    });
});

describe('a pill dragged to another place', () => {
    test('is still a pill of the same picture, and an undo puts it back', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('{a} before {b} after', { a, b });
        const pill = draft.at(0);
        const end = draft.state.doc.length;

        draft.apply({
            changes: [
                { from: pill.from, to: pill.to },
                { from: end, insert: ` ${IMAGE_PLACEHOLDER}` }
            ],
            userEvent: 'move.drop'
        });

        expect(draft.read()).toBe(' before {b1} after {a2}');
        expect(draft.files()).toEqual(['a.png', 'b.png']);

        draft.undo();
        expect(draft.read()).toBe('{a1} before {b2} after');
        draft.redo();
        expect(draft.read()).toBe(' before {b1} after {a2}');
    });
});

describe('a selection with a pill and typed text that reads like one, dragged to another place', () => {
    test('keeps the pill a pill and the typed text typed, and the picture stays', () => {
        const a = upload('a.png');
        const draft = new Draft('{a} [image] then', { a });
        const end = draft.state.doc.length;

        draft.apply({
            changes: [
                { from: 0, to: 15 },
                { from: end, insert: ' [image] [image]' }
            ],
            userEvent: 'move.drop'
        });

        expect(draft.read()).toBe(' then {a1} [image]');
        expect(draft.files()).toEqual(['a.png']);

        draft.undo();
        expect(draft.read()).toBe('{a1} [image] then');
    });

    test('with the typed text first, the pill is still the second one', () => {
        const a = upload('a.png');
        const draft = new Draft('[image] {a} then', { a });
        const end = draft.state.doc.length;

        draft.apply({
            changes: [
                { from: 0, to: 15 },
                { from: end, insert: ' [image] [image]' }
            ],
            userEvent: 'move.drop'
        });

        expect(draft.read()).toBe(' then [image] {a1}');
        expect(draft.files()).toEqual(['a.png']);
    });
});

describe('a pill in code or a quote', () => {
    test('keeps its picture, is not drawn as a pill and is no mention for the numbers', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('> {a}\n\nsee {b}', { a, b });

        expect(pillsOf(draft.state).map((pill) => [pill.upload.name, pill.n, pill.pill])).toEqual([
            ['a.png', 2, false],
            ['b.png', 1, true]
        ]);
    });
});

describe('a label in code or a quote that is deleted', () => {
    test('leaves its picture, which it never named', () => {
        const a = upload('a.png');
        const draft = new Draft('`{a}` and text', { a });

        draft.remove(draft.at(0).from, draft.at(0).to);
        expect(draft.state.doc.toString()).toBe('`` and text');
        expect(draft.files()).toEqual(['a.png']);
    });

    test('a fence typed around the only pill of a picture keeps the picture', () => {
        const a = upload('a.png');
        const draft = new Draft('{a}', { a });

        draft.type(0, '```\n');
        expect(pillsOf(draft.state).map((pill) => pill.pill)).toEqual([false]);
        expect(draft.files()).toEqual(['a.png']);
    });
});

describe('a change by key', () => {
    test('takes a picture out with every range that names it, as one step', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('{a} and {b} and {a}', { a, b });
        const [first, , last] = imagesOf(draft.state).refs;

        draft.apply({
            changes: [
                { from: first!.from, to: first!.to },
                { from: last!.from, to: last!.to }
            ],
            effects: changeImages.of({ restore: [], revive: [], remove: [uploadKey(a)] }),
            userEvent: 'delete.attachment'
        });

        expect(draft.read()).toBe(' and {b1} and ');
        expect(draft.files()).toEqual(['b.png']);

        draft.undo();
        expect(draft.read()).toBe('{a1} and {b2} and {a1}');
        expect(draft.files()).toEqual(['a.png', 'b.png']);
        expect(imagesOf(draft.state).uploads[0]).toBe(a);
    });

    test('takes a file that is no picture out and an undo puts it back in its place', () => {
        const a = upload('a.png');
        const pdf = upload('spec.pdf', 'application/pdf');
        const draft = new Draft('see nothing', {}, [pdf, a]);

        draft.apply({ effects: changeImages.of({ restore: [], revive: [], remove: [uploadKey(pdf)] }), userEvent: 'delete.attachment' });
        expect(draft.files()).toEqual(['a.png']);
        draft.undo();
        expect(draft.files()).toEqual(['spec.pdf', 'a.png']);
    });
});

describe('a place held for files still being read', () => {
    const held = (draft: Draft) => imagesOf(draft.state).pending.map((entry) => [entry.id, entry.from, entry.to]);
    const quiet = Transaction.addToHistory.of(false);

    test('moves with the text, is no text and no step of the history', () => {
        const draft = new Draft('one two', {});
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 4, to: 4, count: 0, bytes: 0 }), annotations: quiet });
        draft.type(0, 'zero ');

        expect(held(draft)).toEqual([['r1', 9, 9]]);
        expect(draft.state.doc.toString()).toBe('zero one two');

        draft.undo();
        expect(draft.state.doc.toString()).toBe('one two');
        expect(held(draft)).toEqual([['r1', 4, 4]]);
    });

    test('stays before what is typed at it', () => {
        const draft = new Draft('one two', {});
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 4, to: 4, count: 0, bytes: 0 }), annotations: quiet });
        draft.type(4, 'and ');
        expect(held(draft)).toEqual([['r1', 4, 4]]);
    });

    test('goes when the text around it is deleted', () => {
        const draft = new Draft('one two three', {});
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 5, to: 5, count: 0, bytes: 0 }), annotations: quiet });
        draft.remove(2, 9);
        expect(held(draft)).toEqual([]);
    });

    test('goes when it is let go of, and when the draft is another one, never for a draft that only got more in it', () => {
        const more = upload('more.png');
        const draft = new Draft('one', {});
        draft.apply({
            effects: [reserveImport.of({ id: 'r1', from: 3, to: 3, count: 0, bytes: 0 }), reserveImport.of({ id: 'r2', from: 0, to: 0, count: 0, bytes: 0 })],
            annotations: quiet
        });
        draft.apply({ effects: releaseImport.of('r1'), annotations: quiet });
        expect(held(draft)).toEqual([['r2', 0, 0]]);

        // A message that came back above the draft, with files of its own.
        draft.apply(syncFromOutside(draft.state, { text: 'back\n\none', attachments: [more], refs: [] })!.spec);
        expect(held(draft)).toEqual([['r2', 0, 0]]);

        draft.apply(syncFromOutside(draft.state, { text: 'OTHER', attachments: [], refs: null }, true)!.spec);
        expect(held(draft)).toEqual([]);
    });

    test('over a selection replaces it only while it is as it was: typed over, the place is where it began and what was typed stays', () => {
        const a = upload('a.png');
        const draft = new Draft('X OLD Y', {});
        draft.uploads.a = a;
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 2, to: 5, count: 0, bytes: 0 }), annotations: quiet });
        draft.apply({ changes: { from: 2, to: 5, insert: 'NEW' }, userEvent: 'input.type' });
        expect(held(draft)).toEqual([['r1', 2, 2]]);

        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);
        expect(draft.read()).toBe('X {a1} NEW Y');
    });

    test('over a selection that a person edited inside replaces nothing either', () => {
        const draft = new Draft('X OLD Y', {});
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 2, to: 5, count: 0, bytes: 0 }), annotations: quiet });
        draft.type(3, '-');
        expect(held(draft)).toEqual([['r1', 2, 2]]);
    });

    test('over a selection never grows over text typed at its left edge', () => {
        const a = upload('a.png');
        const draft = new Draft('X OLD Y', {});
        draft.uploads.a = a;
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 2, to: 5, count: 0, bytes: 0 }), annotations: quiet });
        draft.type(2, 'NEW');
        expect(draft.state.doc.toString()).toBe('X NEWOLD Y');
        expect(held(draft)).toEqual([['r1', 5, 8]]);

        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);
        expect(draft.read()).toBe('X NEW {a1} Y');
    });

    test('over a selection never grows over text typed at its right edge', () => {
        const a = upload('a.png');
        const draft = new Draft('X OLD', {});
        draft.uploads.a = a;
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 2, to: 5, count: 0, bytes: 0 }), annotations: quiet });
        draft.type(5, 'NEW');
        expect(held(draft)).toEqual([['r1', 2, 5]]);

        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);
        expect(draft.read()).toBe('X {a1} NEW');
    });

    test('over the whole text never takes a message that came back above it', () => {
        const a = upload('a.png');
        const draft = new Draft('OLD', {});
        draft.uploads.a = a;
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 0, to: 3, count: 0, bytes: 0 }), annotations: quiet });
        draft.apply(syncFromOutside(draft.state, { text: 'SECRET\n\nOLD', attachments: [], refs: [] })!.spec);
        expect(held(draft)).toEqual([['r1', 8, 11]]);

        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);
        expect(draft.read()).toBe('SECRET\n\n{a1} ');
    });

    test('over a selection goes when that selection is deleted with the text on both sides of it', () => {
        const draft = new Draft('one OLD two', {});
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 4, to: 7, count: 0, bytes: 0 }), annotations: quiet });
        draft.remove(2, 9);
        expect(held(draft)).toEqual([]);
    });

    test('over a selection still replaces it after text was typed elsewhere', () => {
        const a = upload('a.png');
        const draft = new Draft('X OLD Y', {});
        draft.uploads.a = a;
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 2, to: 5, count: 0, bytes: 0 }), annotations: quiet });
        draft.type(0, 'Now ');
        draft.type(draft.state.doc.length, '!');
        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);
        expect(draft.read()).toBe('Now X {a1} Y!');
    });

    test('two held at one spot take their files in the order they were pasted', () => {
        const first = upload('first.png');
        const second = upload('second.png');
        const draft = new Draft('see ', {});
        Object.assign(draft.uploads, { first, second });
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 4, to: 4, count: 0, bytes: 0 }), annotations: quiet });
        draft.apply({ effects: reserveImport.of({ id: 'r2', from: 4, to: 4, count: 0, bytes: 0 }), annotations: quiet });
        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [first])!);
        draft.apply(insertAtPlaceHeld(draft.state, 'r2', [second])!);

        expect(draft.read()).toBe('see {first1} {second2} ');
    });

    test('one held later at another spot stays where it is when an earlier one takes its files', () => {
        const first = upload('first.png');
        const second = upload('second.png');
        const draft = new Draft('a  b ', {});
        Object.assign(draft.uploads, { first, second });
        draft.apply({ effects: reserveImport.of({ id: 'r1', from: 5, to: 5, count: 0, bytes: 0 }), annotations: quiet });
        draft.apply({ effects: reserveImport.of({ id: 'r2', from: 2, to: 2, count: 0, bytes: 0 }), annotations: quiet });
        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [first])!);
        draft.apply(insertAtPlaceHeld(draft.state, 'r2', [second])!);

        expect(draft.read()).toBe('a {second1} b {first2} ');
    });
});

describe('a draft set from outside', () => {
    const a = upload('a.png');
    const b = upload('b.png');

    test('changes only the span that differs, so the pills around it stand', () => {
        const draft = new Draft('see {a} and @fi then {b}', { a, b });
        const text = draft.state.doc.toString().replace('@fi', '@file.ts ');
        const synced = syncFromOutside(draft.state, { text, attachments: [a, b], refs: null })!;

        draft.apply(synced.spec);
        expect(synced.fresh).toBe(false);
        expect(draft.read()).toBe('see {a1} and @file.ts  then {b2}');
        expect(draft.state.selection.main.head).toBe(text.length);
    });

    test('with the line ends of another machine lands as the editor holds it, the caret at its end', () => {
        const draft = new Draft('', {});
        // Counted over the text as given, where the pill stands one further than in the editor.
        const synced = syncFromOutside(draft.state, { text: 'a\r\n[image]', attachments: [a], refs: [{ from: 3, to: 10, key: uploadKey(a) }] })!;

        draft.uploads.a = a;
        draft.apply(synced.spec);
        expect(draft.read()).toBe('a\n{a1}');
        expect(draft.state.selection.main.head).toBe(9);
        expect(draft.state.doc.length).toBe(9);
    });

    test('with other line ends on every line keeps each pill on its file', () => {
        const draft = new Draft('', {});
        const text = '[image]\r\nthen\r\n\r\n[image]\rand [image]';
        const refs = [
            { from: 0, to: 7, key: uploadKey(a) },
            { from: 17, to: 24, key: uploadKey(b) },
            { from: 29, to: 36, key: uploadKey(a) }
        ];

        draft.uploads.a = a;
        draft.uploads.b = b;
        draft.apply(syncFromOutside(draft.state, { text, attachments: [a, b], refs })!.spec);
        expect(draft.read()).toBe('{a1}\nthen\n\n{b2}\nand {a1}');
        // In line from here on: the same draft handed in again changes nothing.
        expect(syncFromOutside(draft.state, { text, attachments: [a, b], refs: null })).toBeNull();
    });

    test('is in line when nothing differs', () => {
        const draft = new Draft('see {a}', { a });
        expect(syncFromOutside(draft.state, { text: draft.state.doc.toString(), attachments: [a], refs: null })).toBeNull();
    });

    test('a file added is no new draft, a file taken away is', () => {
        const draft = new Draft('see {a}', { a });
        const added = syncFromOutside(draft.state, { text: 'see [image]', attachments: [a, b], refs: null })!;
        expect(added.fresh).toBe(false);
        draft.apply(added.spec);
        expect(draft.files()).toEqual(['a.png', 'b.png']);

        const taken = syncFromOutside(draft.state, { text: 'see [image]', attachments: [b], refs: null })!;
        expect(taken.fresh).toBe(true);
        draft.apply(taken.spec);
        expect(draft.read()).toBe('see [image]');
    });

    test('another text with the same keys elsewhere sets the ranges it brings', () => {
        const draft = new Draft('see {a}', { a });
        const next = parse('{a} was seen, {a} again', { a });
        const synced = syncFromOutside(draft.state, { text: next.text, attachments: [a], refs: next.refs })!;

        draft.apply(synced.spec);
        expect(synced.fresh).toBe(true);
        expect(draft.read()).toBe('{a1} was seen, {a1} again');
    });

    test('the same text with other ranges sets them without a change of the text', () => {
        const draft = new Draft('[image] and {a}', { a });
        const before = draft.state.doc;
        const synced = syncFromOutside(draft.state, { text: before.toString(), attachments: [a], refs: [{ from: 0, to: 7, key: uploadKey(a) }] })!;

        draft.apply(synced.spec);
        expect(draft.state.doc).toBe(before);
        expect(draft.read()).toBe('{a1} and [image]');
    });

    test('an emptied draft lets go of what an undo held', () => {
        const draft = new Draft('see {a}', { a });
        draft.remove(4, 11);
        const synced = syncFromOutside(draft.state, { text: '', attachments: [], refs: null })!;

        draft.apply(synced.spec);
        expect(synced.fresh).toBe(true);
        expect(imagesOf(draft.state).bin).toEqual([]);
    });
});

describe('what a step did, for the notice', () => {
    const a = upload('a.png');
    const b = upload('b.png');

    const step = (draft: Draft, spec: TransactionSpec) => {
        const tr = draft.state.update(spec);
        const change = imagesChange(draft.state, tr.state, [tr]);
        draft.state = tr.state;

        return {
            ...change,
            removed: change.removed.map((entry) => [entry.upload.name, entry.n, entry.places]),
            stillNamed: change.stillNamed.map((entry) => [entry.upload.name, entry.n, entry.left])
        };
    };

    test('the last pill of a picture takes it, under the number it had', () => {
        const draft = new Draft('{a} and {b}', { a, b });
        expect(step(draft, { changes: { from: draft.at(1).from, to: draft.at(1).to }, userEvent: 'delete.backward' })).toEqual({
            removed: [['b.png', 2, 1]],
            stillNamed: [],
            by: 'edit'
        });
    });

    test('one of two pills leaves the picture named once', () => {
        const draft = new Draft('{a} and {a}', { a });
        expect(step(draft, { changes: { from: 0, to: 7 }, userEvent: 'delete.backward' })).toEqual({ removed: [], stillNamed: [['a.png', 1, 1]], by: 'edit' });
    });

    test('a file taken out by its own control says so, under the number it had among the files', () => {
        const pdf = upload('spec.pdf', 'application/pdf');
        const draft = new Draft('text {a}', { a }, [pdf]);
        const tr = draft.state.update({ effects: changeImages.of({ restore: [], revive: [], remove: [uploadKey(pdf)] }), userEvent: 'delete.attachment' });

        expect(imagesChange(draft.state, tr.state, [tr])).toEqual({ removed: [{ upload: pdf, kind: 'file', n: 1, places: 0 }], stillNamed: [], by: 'file' });
    });

    test('a file that lost one of its pills is still named, as a file', () => {
        const pdf = upload('spec.pdf', 'application/pdf');
        const draft = new Draft('{a} {pdf} and {pdf}', { a, pdf });
        const tr = draft.state.update({ changes: { from: draft.at(1).from, to: draft.at(1).to }, userEvent: 'delete.backward' });

        expect(imagesChange(draft.state, tr.state, [tr])).toEqual({ removed: [], stillNamed: [{ upload: pdf, kind: 'file', n: 1, left: 1 }], by: 'edit' });
    });
});

describe('what an editor keeps of the uploads it started on', () => {
    /* Whether `target` can still be reached from `root`, through anything the editor state holds. */
    const reaches = (root: unknown, target: object): boolean => {
        const seen = new Set<unknown>();
        const queue: unknown[] = [root];

        while (queue.length > 0) {
            const value = queue.pop();

            if (value === target) {
                return true;
            }

            if ((typeof value !== 'object' && typeof value !== 'function') || value === null || seen.has(value)) {
                continue;
            }

            seen.add(value);

            for (const key of Reflect.ownKeys(value)) {
                const described = Object.getOwnPropertyDescriptor(value, key);

                if (described !== undefined && 'value' in described) {
                    queue.push(described.value);
                }
            }

            if (value instanceof Map || value instanceof Set) {
                queue.push(...value.values(), ...(value instanceof Map ? value.keys() : []));
            }
        }

        return false;
    };

    test('nothing, once the draft they were in was sent', () => {
        const a = upload('a.png');
        const { text, refs } = parse('see {a}', { a });
        const opened = stateWith(text, [a], refs);
        expect(reaches(opened, a)).toBe(true);

        const sent = opened.update(syncFromOutside(opened, { text: '', attachments: [], refs: null }, true)!.spec).state;
        expect(reaches(sent, a)).toBe(false);
    });
});
