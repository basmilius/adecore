import { describe, expect, test } from 'bun:test';
import { EditorSelection, EditorState } from '@codemirror/state';
import { uploadKey } from '../../image-refs';
import { Draft, upload } from './image-draft.fixture.test';
import { checkDraftRoom, imagesOf, roomTaken } from './image-field';
import {
    insertAtPlaceHeld,
    insertAtSelection,
    insertFiles,
    insertSigil,
    lastPlaceHeld,
    mentionImage,
    refusedAtPlaceHeld,
    releasePlace,
    removeFile,
    reservePlace
} from './insert';

function typed(doc: string, from: number, to: number, text: string): { doc: string; caret: number } {
    const state = EditorState.create({ doc, selection: EditorSelection.single(from, to) });
    const next = state.update(insertAtSelection(state, text)).state;

    return { doc: next.doc.toString(), caret: next.selection.main.head };
}

describe('insertAtSelection', () => {
    test('an empty draft takes the text with a space to type on after', () => {
        expect(typed('', 0, 0, 'at 0:12')).toEqual({ doc: 'at 0:12 ', caret: 8 });
    });

    test('text after a word keeps a space from it', () => {
        expect(typed('look', 4, 4, 'at 0:12')).toEqual({ doc: 'look at 0:12 ', caret: 13 });
    });

    test('text between spaces adds none of its own', () => {
        expect(typed('look  here', 5, 5, 'at 0:12')).toEqual({ doc: 'look at 0:12 here', caret: 12 });
    });

    test('text before a word keeps a space from it', () => {
        expect(typed('here', 0, 0, 'at 0:12')).toEqual({ doc: 'at 0:12 here', caret: 8 });
    });

    test('a selection is replaced', () => {
        expect(typed('look there now', 5, 10, 'at 0:12')).toEqual({ doc: 'look at 0:12 now', caret: 12 });
    });

    test('nothing to insert changes nothing', () => {
        expect(typed('look', 4, 4, '')).toEqual({ doc: 'look', caret: 4 });
    });
});

function sigil(doc: string, from: number, key: string): { doc: string; caret: number } {
    const state = EditorState.create({ doc, selection: EditorSelection.cursor(from) });
    const next = state.update(insertSigil(state, key)).state;

    return { doc: next.doc.toString(), caret: next.selection.main.head };
}

describe('insertSigil', () => {
    test('an empty draft takes the sigil with the caret right after it', () => {
        expect(sigil('', 0, '@')).toEqual({ doc: '@', caret: 1 });
    });

    test('a sigil after a word keeps a space from it', () => {
        expect(sigil('look', 4, '#')).toEqual({ doc: 'look #', caret: 6 });
    });

    test('a word after the caret is pushed a space away, so the picker opens empty', () => {
        expect(sigil('look here', 5, '$')).toEqual({ doc: 'look $ here', caret: 6 });
    });
});

test('text an app puts in can go at a place of its own instead of the selection', () => {
    const state = EditorState.create({ doc: 'look here', selection: EditorSelection.single(0, 4) });
    const next = state.update(insertAtSelection(state, 'at 0:12', 9)).state;
    expect(next.doc.toString()).toBe('look here at 0:12 ');
});

describe('files a person adds', () => {
    const place = (draft: Draft, word: string): number => draft.state.doc.toString().indexOf(word);

    const cases: Array<{ name: string; doc: string; at: (draft: Draft) => number | { from: number; to: number }; expected: string; caret: string }> = [
        { name: 'in an empty draft', doc: '', at: () => 0, expected: '{a1} ', caret: '' },
        { name: 'after a word', doc: 'look at', at: (draft) => draft.state.doc.length, expected: 'look at {a1} ', caret: '' },
        { name: 'in the middle of a sentence', doc: 'like  and that', at: () => 5, expected: 'like {a1} and that', caret: ' and that' },
        { name: 'right before a word', doc: 'see this', at: (draft) => place(draft, 'this'), expected: 'see {a1} this', caret: 'this' },
        { name: 'over a selection', doc: 'like THAT one', at: () => ({ from: 5, to: 9 }), expected: 'like {a1} one', caret: ' one' }
    ];

    for (const entry of cases) {
        test(`a picture gets a pill at the place: ${entry.name}`, () => {
            const a = upload('a.png');
            const draft = new Draft(entry.doc, {});
            draft.uploads.a = a;
            draft.apply(insertFiles(draft.state, [a], entry.at(draft)));

            expect(draft.read()).toBe(entry.expected);
            expect(draft.state.doc.sliceString(draft.state.selection.main.head)).toBe(entry.caret);
        });
    }

    test('without a place it goes over the selection, which an editor that lost the focus still holds', () => {
        const a = upload('a.png');
        const draft = new Draft('one  three', {});
        draft.uploads.a = a;
        draft.apply({ selection: { anchor: 4 } });
        draft.apply(insertFiles(draft.state, [a]));
        expect(draft.read()).toBe('one {a1} three');
    });

    test('three pictures in one paste are three pills in the order they came, and one step to undo', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const c = upload('c.png');
        const draft = new Draft('compare ', {});
        Object.assign(draft.uploads, { a, b, c });
        draft.apply(insertFiles(draft.state, [a, b, c], draft.state.doc.length));

        expect(draft.read()).toBe('compare {a1} {b2} {c3} ');
        expect(draft.files()).toEqual(['a.png', 'b.png', 'c.png']);

        draft.undo();
        expect(draft.read()).toBe('compare ');
        expect(draft.files()).toEqual([]);
        draft.redo();
        expect(draft.read()).toBe('compare {a1} {b2} {c3} ');
    });

    test('a file that is no picture gets a pill at the place like a picture, under a count of its own', () => {
        const a = upload('a.png');
        const pdf = upload('spec.pdf', 'application/pdf');
        const txt = upload('notes.txt', 'text/plain');
        const draft = new Draft('read ', {});
        Object.assign(draft.uploads, { a, pdf, txt });

        draft.apply(insertFiles(draft.state, [pdf], draft.state.doc.length));
        expect(draft.read()).toBe('read {pdf1} ');
        expect(draft.state.doc.toString()).toBe('read [file] ');
        expect(draft.files()).toEqual(['spec.pdf']);

        draft.apply(insertFiles(draft.state, [txt, a], draft.state.doc.length));
        expect(draft.read()).toBe('read {pdf1} {txt2} {a1} ');
        expect(draft.state.doc.toString()).toBe('read [file] [file] [image] ');
        expect(draft.files()).toEqual(['spec.pdf', 'notes.txt', 'a.png']);

        // One step each: an undo takes the pills and the files of the last one together.
        draft.undo();
        expect(draft.read()).toBe('read {pdf1} ');
        expect(draft.files()).toEqual(['spec.pdf']);
        draft.redo();
        expect(draft.read()).toBe('read {pdf1} {txt2} {a1} ');
    });

    test('a file put in between two words keeps a space on both sides', () => {
        const pdf = upload('spec.pdf', 'application/pdf');
        const draft = new Draft('readthis', {});
        draft.uploads.pdf = pdf;

        draft.apply(insertFiles(draft.state, [pdf], 4));
        expect(draft.read()).toBe('read {pdf1} this');
    });

    test('a pill in code is the label it is sent as, and keeps its picture', () => {
        const a = upload('a.png');
        const draft = new Draft('`code `', {});
        draft.apply(insertFiles(draft.state, [a], 6));

        expect(draft.files()).toEqual(['a.png']);
        expect(imagesOf(draft.state).refs.length).toBe(1);
        expect(draft.state.doc.toString()).toBe('`code [image] `');
    });
});

describe('naming a picture once more', () => {
    test('is another pill of the same picture under the same number', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('compare {a} with {b}:', { a, b });
        draft.apply(mentionImage(draft.state, uploadKey(a), draft.state.doc.length)!);

        expect(draft.read()).toBe('compare {a1} with {b2}: {a1} ');
        expect(draft.files()).toEqual(['a.png', 'b.png']);

        draft.undo();
        expect(draft.read()).toBe('compare {a1} with {b2}:');
        expect(draft.files()).toEqual(['a.png', 'b.png']);
    });

    test('names a picture nothing named yet, and an undo leaves the picture', () => {
        const loose = upload('loose.png');
        const draft = new Draft('see', {}, [loose]);
        draft.uploads.loose = loose;
        draft.apply(mentionImage(draft.state, uploadKey(loose), 3)!);

        expect(draft.read()).toBe('see {loose1} ');
        draft.undo();
        expect(draft.files()).toEqual(['loose.png']);
    });

    test('names a file that is no picture once more, under the number it has', () => {
        const pdf = upload('spec.pdf', 'application/pdf');
        const a = upload('a.png');
        const draft = new Draft('see {a} in {pdf}', { a, pdf });

        draft.apply(mentionImage(draft.state, uploadKey(pdf), draft.state.doc.length)!);
        expect(draft.read()).toBe('see {a1} in {pdf1} {pdf1} ');
        expect(draft.files()).toEqual(['a.png', 'spec.pdf']);
    });

    test('names a file the text never named, which is then the first of its kind', () => {
        const pdf = upload('spec.pdf', 'application/pdf');
        const txt = upload('notes.txt', 'text/plain');
        const draft = new Draft('see {pdf}', { pdf, txt });

        draft.apply(mentionImage(draft.state, uploadKey(txt), 0)!);
        expect(draft.read()).toBe('{txt1} see {pdf2}');
    });

    test('is nothing for a key the draft does not hold', () => {
        const pdf = upload('spec.pdf', 'application/pdf');
        const draft = new Draft('see', {}, [pdf]);
        expect(mentionImage(draft.state, 'no-such-key')).toBeNull();
    });
});

describe('taking a file out by its own control', () => {
    test('takes every pill of it with the space that kept it apart, and one undo brings all back', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('{a} compare {b} with {a} now', { a, b });
        draft.apply(removeFile(draft.state, uploadKey(a))!);

        expect(draft.read()).toBe('compare {b1} with now');
        expect(draft.files()).toEqual(['b.png']);

        draft.undo();
        expect(draft.read()).toBe('{a1} compare {b2} with {a1} now');
        expect(draft.files()).toEqual(['a.png', 'b.png']);
        expect(imagesOf(draft.state).uploads[0]).toBe(a);

        draft.redo();
        expect(draft.read()).toBe('compare {b1} with now');
        expect(draft.files()).toEqual(['b.png']);
    });

    test('takes a picture nothing names and a file that is no picture, and an undo puts each back', () => {
        const loose = upload('loose.png');
        const pdf = upload('spec.pdf', 'application/pdf');
        const draft = new Draft('text', {}, [loose, pdf]);

        draft.apply(removeFile(draft.state, uploadKey(loose))!);
        draft.apply(removeFile(draft.state, uploadKey(pdf))!);
        expect(draft.files()).toEqual([]);
        expect(draft.state.doc.toString()).toBe('text');

        draft.undo();
        draft.undo();
        expect(draft.files()).toEqual(['loose.png', 'spec.pdf']);
    });

    test('is nothing for a key the draft does not hold', () => {
        expect(removeFile(new Draft('text', {}).state, 'no-such-key')).toBeNull();
    });
});

describe('a place held while files are read', () => {
    test('takes the files where the caret was, after what was typed meanwhile moved it', () => {
        const a = upload('a.png');
        const draft = new Draft('like  and that', {});
        draft.uploads.a = a;
        draft.apply(reservePlace(draft.state, 'r1', 5));
        draft.type(0, 'Looks ');
        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);

        expect(draft.read()).toBe('Looks like {a1} and that');
        expect(lastPlaceHeld(draft.state)).toBeNull();
    });

    test('puts the caret after the pills when it still stands at the place', () => {
        const a = upload('a.png');
        const draft = new Draft('like that', {});
        draft.uploads.a = a;
        draft.apply({ selection: EditorSelection.cursor(5) });
        draft.apply(reservePlace(draft.state, 'r1'));
        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);

        expect(draft.read()).toBe('like {a1} that');
        expect(draft.state.selection.main.head).toBe(13);
    });

    test('leaves the caret after what a person typed at the place while the files were read', () => {
        const a = upload('a.png');
        const draft = new Draft('like that', {});
        draft.uploads.a = a;
        draft.apply({ selection: EditorSelection.cursor(5) });
        draft.apply(reservePlace(draft.state, 'r1'));
        draft.apply({ changes: { from: 5, insert: 'this ' }, selection: EditorSelection.cursor(10), userEvent: 'input.type' });
        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);

        expect(draft.read()).toBe('like {a1} this that');
        expect(draft.state.doc.sliceString(0, draft.state.selection.main.head)).toBe('like [image] this ');
    });

    test('leaves the caret where a person moved it while the files were read', () => {
        const a = upload('a.png');
        const draft = new Draft('like that', {});
        draft.uploads.a = a;
        draft.apply({ selection: EditorSelection.cursor(5) });
        draft.apply(reservePlace(draft.state, 'r1'));
        draft.apply({ changes: { from: 9, insert: ' too' }, selection: EditorSelection.cursor(13), userEvent: 'input.type' });
        draft.apply({ selection: EditorSelection.single(0, 4) });
        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);

        expect(draft.read()).toBe('like {a1} that too');
        expect([draft.state.selection.main.from, draft.state.selection.main.to]).toEqual([0, 4]);
    });

    test('replaces the selection only once the files are there', () => {
        const a = upload('a.png');
        const draft = new Draft('like THAT one', {});
        draft.uploads.a = a;
        draft.apply(reservePlace(draft.state, 'r1', { from: 5, to: 9 }));
        expect(draft.state.doc.toString()).toBe('like THAT one');

        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);
        expect(draft.read()).toBe('like {a1} one');
    });

    test('a read that fails lets go of the place and leaves the selection as it was', () => {
        const draft = new Draft('like THAT one', {});
        draft.apply({ selection: EditorSelection.single(5, 9) });
        draft.apply(reservePlace(draft.state, 'r1'));
        draft.apply(releasePlace('r1'));

        expect(draft.state.doc.toString()).toBe('like THAT one');
        expect([draft.state.selection.main.from, draft.state.selection.main.to]).toEqual([5, 9]);
        expect(draft.undo()).toBe(false);
    });

    test('files that come in for a place that was let go of, deleted or replaced are dropped', () => {
        const a = upload('a.png');
        const let_go = new Draft('one two', {});
        let_go.apply(reservePlace(let_go.state, 'r1', 4));
        let_go.apply(releasePlace(lastPlaceHeld(let_go.state)));
        expect(insertAtPlaceHeld(let_go.state, 'r1', [a])).toBeNull();

        const deleted = new Draft('one two three', {});
        deleted.apply(reservePlace(deleted.state, 'r1', 5));
        deleted.remove(2, 9);
        expect(insertAtPlaceHeld(deleted.state, 'r1', [a])).toBeNull();
    });

    test('a place holds the room of its files, which the next files to be added count', () => {
        const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
        const draft = new Draft(
            '',
            {},
            names.map((name) => upload(`${name}.png`))
        );
        const incoming = [{ name: 'ninth.png', mime: 'image/png', bytes: 3 }];

        expect(roomTaken(draft.state)).toEqual({ count: 7, bytes: 21 });
        expect(checkDraftRoom(draft.state, incoming).accepted).toHaveLength(1);

        draft.apply(reservePlace(draft.state, 'r1', 0, { count: 1, bytes: 3 }));
        expect(roomTaken(draft.state)).toEqual({ count: 8, bytes: 24 });
        expect(checkDraftRoom(draft.state, incoming).rejected).toHaveLength(1);
        // The files that take the place count without it.
        expect(roomTaken(draft.state, 'r1')).toEqual({ count: 7, bytes: 21 });

        draft.apply(releasePlace('r1'));
        expect(checkDraftRoom(draft.state, incoming).accepted).toHaveLength(1);
    });

    test('files that find no room once they are read leave the draft whole', () => {
        // Eight files, one is cut out, a ninth is being read, and an undo brings the cut one back: the ninth has no room left.
        const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
        const files = Object.fromEntries(names.map((name) => [name, upload(`${name}.png`)]));
        const ninth = upload('ninth.png');
        const draft = new Draft(names.map((name) => `{${name}}`).join(' '), files);
        const whole = draft.read();

        draft.remove(0, draft.at(0).to);
        draft.apply(reservePlace(draft.state, 'r1', draft.state.doc.length, { count: 1, bytes: 3 }));
        expect(draft.undo()).toBe(true);
        expect(draft.files()).toHaveLength(8);

        expect(refusedAtPlaceHeld(draft.state, 'r1', [ninth])).toEqual({ name: 'ninth.png', reason: expect.any(String) });
        expect(insertAtPlaceHeld(draft.state, 'r1', [ninth])).toBeNull();

        draft.apply(releasePlace('r1'));
        expect(draft.read()).toBe(whole);
        expect(draft.files()).toHaveLength(8);
        expect(lastPlaceHeld(draft.state)).toBeNull();
    });

    test('two files that were read go in together or not at all', () => {
        const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
        const draft = new Draft(
            'see ',
            {},
            names.map((name) => upload(`${name}.png`))
        );

        // Room was promised to one file; the read came back with two.
        draft.apply(reservePlace(draft.state, 'r1', 4, { count: 1, bytes: 3 }));
        expect(insertAtPlaceHeld(draft.state, 'r1', [upload('x.png'), upload('y.png')])).toBeNull();
        expect(insertAtPlaceHeld(draft.state, 'r1', [upload('x.png')])).not.toBeNull();
    });

    test('a place that is gone refuses nothing: its files are dropped for that', () => {
        const draft = new Draft('one two', {});

        expect(refusedAtPlaceHeld(draft.state, 'r1', [upload('a.png')])).toBeNull();
        expect(insertAtPlaceHeld(draft.state, 'r1', [upload('a.png')])).toBeNull();
    });

    test('letting go of the last place held undoes nothing typed before it', () => {
        const draft = new Draft('', {});
        draft.type(0, 'typed before');
        draft.apply(reservePlace(draft.state, 'r1'));
        draft.apply(reservePlace(draft.state, 'r2'));
        expect(lastPlaceHeld(draft.state)).toBe('r2');

        draft.apply(releasePlace(lastPlaceHeld(draft.state)));
        expect(lastPlaceHeld(draft.state)).toBe('r1');
        expect(draft.state.doc.toString()).toBe('typed before');
    });

    test('files for two places land each at their own, whichever is read first', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('first  second ', {});
        Object.assign(draft.uploads, { a, b });
        draft.apply(reservePlace(draft.state, 'r1', 6));
        draft.apply(reservePlace(draft.state, 'r2', draft.state.doc.length));
        draft.apply(insertAtPlaceHeld(draft.state, 'r2', [b])!);
        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [a])!);

        expect(draft.read()).toBe('first {a1} second {b2} ');
    });
});
