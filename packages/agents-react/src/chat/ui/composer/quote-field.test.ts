import { describe, expect, test } from 'bun:test';
import { redo, undo } from '@codemirror/commands';
import { EditorSelection, EditorState, Transaction, type StateCommand, type TransactionSpec } from '@codemirror/state';
import { pointsBody, type DraftBody } from '../../quote';
import { copiedFromEditor, pastePills } from './chip-paste';
import { composerEditorExtensions } from './editor';
import { syncFromOutside } from './image-field';
import { deleteAtQuestion, freeLine, insertPoints, leaveAnswer, lineBesidePoints, openPoint, quotesOf } from './quote-field';

const NO_CHIPS = { mentions: [], skills: [] };

/*
 * An editor without a view, written as a person sees it: `? ` opens the line of a question, `> ` a
 * line of its answer, and any other line is text of its own. `|` is the caret, and `[` and `]` stand
 * around a selection.
 */
class Field {
    state = EditorState.create({ extensions: [composerEditorExtensions()] });

    constructor(text = '', body?: DraftBody) {
        const synced = syncFromOutside(this.state, { text, attachments: [], refs: [], quotes: [], ...body }, true);

        if (synced !== null) {
            this.do(synced.spec);
        }

        this.caret(this.state.doc.length);
    }

    do(spec: TransactionSpec | null): boolean {
        if (spec !== null) {
            this.state = this.state.update(spec).state;
        }

        return spec !== null;
    }

    run(command: StateCommand): boolean {
        return command({ state: this.state, dispatch: (tr: Transaction) => void (this.state = tr.state) });
    }

    caret(place: number, head = place): this {
        this.do({ selection: EditorSelection.single(place, head), userEvent: 'select' });

        return this;
    }

    /* The caret right after some words. */
    after(words: string): this {
        return this.caret(this.state.doc.toString().indexOf(words) + words.length);
    }

    type(text: string): this {
        const { from, to } = this.state.selection.main;
        this.do({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' });

        return this;
    }

    points(...points: string[]): this {
        this.do(insertPoints(this.state, pointsBody(points, 'reply')));

        return this;
    }

    backspace(repeat = false): this {
        if (!this.do(deleteAtQuestion(this.state, 'Backspace', repeat))) {
            const { head } = this.state.selection.main;
            this.do({ changes: { from: head - 1, to: head }, selection: { anchor: head - 1 }, userEvent: 'delete.backward' });
        }

        return this;
    }

    read(): string {
        const { from, to } = this.state.selection.main;
        const quotes = quotesOf(this.state);
        const lines: string[] = [];

        for (let i = 1; i <= this.state.doc.lines; i++) {
            const line = this.state.doc.line(i);
            const question = quotes.some((quote) => quote.from <= line.from && line.to <= quote.to);
            const answer = quotes.some((quote) => quote.answer.from <= line.from && line.to <= quote.answer.to);
            let text = '';

            for (let place = line.from; place <= line.to; place++) {
                text += place === from ? (from === to ? '|' : '[') : '';
                text += place === to && from !== to ? ']' : '';
                text += place < line.to ? this.state.doc.sliceString(place, place + 1) : '';
            }

            lines.push((question ? '? ' : answer ? '> ' : '') + text);
        }

        return lines.join('\n');
    }
}

describe('adding points', () => {
    test('they go on lines of their own at the caret, which goes to the first answer', () => {
        expect(new Field().points('One', 'Two').read()).toBe('? One\n> |\n? Two\n> ');
        expect(new Field('Thanks.\nBye').after('Thanks').points('One').read()).toBe('Thanks.\n? One\n> |\nBye');
    });

    test('from inside an answer they go under it', () => {
        const field = new Field().points('One', 'Two').type('yes').caret(5).points('Three');

        expect(field.read()).toBe('? One\n> yes\n? Three\n> |\n? Two\n> ');
    });

    test('they are one step of the history', () => {
        const field = new Field('Before').points('One', 'Two');
        field.run(undo);
        expect(field.read()).toBe('Before|');
        field.run(redo);
        expect(field.read().replace('|', '')).toBe('Before\n? One\n> \n? Two\n> ');
    });
});

describe('a question', () => {
    test('takes no letter, and a caret put in it goes to its answer', () => {
        const field = new Field().points('Question').type('answer');
        field.do({ changes: { from: 3, insert: 'x' }, userEvent: 'input.type' });
        field.do({ changes: { from: 2, to: 5 }, userEvent: 'delete' });
        expect(field.read()).toBe('? Question\n> answer|');
        field.do({ selection: { anchor: 3 }, userEvent: 'select.pointer' });
        expect(field.read()).toBe('? Question\n> answer|');
        expect(field.caret(0).read()).toBe('? Question\n> |answer');
    });

    test('is passed by a step up from its answer', () => {
        const field = new Field().points('One', 'Two').type('yes');
        field.caret(12).caret(9);
        expect(field.read()).toBe('? One\n> yes|\n? Two\n> ');
    });

    test('is whole in a selection that starts in it', () => {
        expect(new Field().points('Question').type('answer').caret(3, 12).read()).toBe('? [Question\n> ans]wer');
    });

    test('keeps a line of its own when the text around it is deleted', () => {
        const field = new Field('Text').points('One').type('yes');
        field.do({ changes: { from: 4, to: 5 }, userEvent: 'delete' });
        expect(field.read()).toBe('Text\n? One\n> yes|');
        field.do({ changes: { from: 8, to: 9 }, userEvent: 'delete' });
        expect(field.read()).toBe('Text\n? One\n> yes|');
    });

    test('goes with a selection over it, and an undo puts it back with its source', () => {
        const field = new Field().points('One', 'Two').type('yes');
        const before = quotesOf(field.state);
        field.caret(0, field.state.doc.length);
        field.do({ ...field.state.replaceSelection('new'), userEvent: 'input.type' });
        expect(field.read()).toBe('new|');
        expect(quotesOf(field.state)).toEqual([]);
        field.run(undo);
        expect(quotesOf(field.state)).toEqual(before);
        expect(before[0]!.source).toEqual({ kind: 'reply', itemId: 'reply' });
    });
});

describe('Backspace', () => {
    test('at the start of an answer selects the question first and then takes it out, and the answer stays as text', () => {
        const field = new Field().points('One').type('yes').caret(4).backspace();
        expect(field.read()).toBe('? [One\n> ]yes');
        expect(field.backspace().read()).toBe('|yes');
        field.run(undo);
        expect(field.read()).toBe('? [One\n> ]yes');
    });

    test('held down stops at the selected question', () => {
        const field = new Field().points('One').backspace().backspace(true).backspace(true);
        expect(field.read()).toBe('? [One\n> ]');
    });

    test('takes an empty answer out with its question', () => {
        const field = new Field('Hi').points('One', 'Two').backspace().backspace();
        expect(field.read()).toBe('Hi|\n? Two\n> ');
    });

    test('at the start of the free line under an answer leads back into it', () => {
        const field = new Field().points('One').type('yes');
        field.do(freeLine(field.state, 'below'));
        expect(field.read()).toBe('? One\n> yes\n|');
        expect(field.backspace().read()).toBe('? One\n> yes|');
        expect(field.type('!').read()).toBe('? One\n> yes!|');
    });

    test('takes away an empty line above the first question', () => {
        const field = new Field().points('One').type('yes');
        field.do(freeLine(field.state, 'above'));
        expect(field.read()).toBe('|\n? One\n> yes');
        expect(field.backspace().read()).toBe('? One\n> |yes');
    });
});

describe('leaving an answer', () => {
    test('a line added in it belongs to it, and one more on that empty line is text of its own', () => {
        const field = new Field().points('One', 'Two').type('yes').type('\n');
        expect(field.read()).toBe('? One\n> yes\n> |\n? Two\n> ');
        expect(field.do(leaveAnswer(field.state))).toBe(true);
        expect(field.type('aside').read()).toBe('? One\n> yes\naside|\n? Two\n> ');
        field.run(undo);
        field.run(undo);
        expect(field.read()).toBe('? One\n> yes\n> |\n? Two\n> ');
    });

    test('happens only on an empty last line', () => {
        const field = new Field().points('One').type('yes');
        expect(leaveAnswer(field.state)).toBeNull();
        field.type('\n\nmore').caret(8);
        expect(leaveAnswer(field.state)).toBeNull();
        expect(leaveAnswer(new Field('text\n').state)).toBeNull();
    });

    test('keeps the line that waits for an answer', () => {
        const field = new Field().points('One');
        field.do(leaveAnswer(field.state));
        expect(field.read()).toBe('? One\n> \n|');
    });

    test('a press above or below the points adds a line, unless free text is there already', () => {
        const points = new Field().points('One').type('yes').state;
        const lines = { top: 10, bottom: 50 };
        const pressed = new Field();
        pressed.state = points;
        pressed.do(lineBesidePoints(points, lines, 60));
        expect(pressed.read()).toBe('? One\n> yes\n|');
        expect(lineBesidePoints(points, lines, 30)).toBeNull();
        expect(lineBesidePoints(pressed.state, lines, 60)).toBeNull();
        expect(lineBesidePoints(new Field('text').state, lines, 60)).toBeNull();
    });
});

describe('the next point to answer', () => {
    test('is the first after the caret that has no answer', () => {
        const field = new Field().points('One', 'Two', 'Three').type('yes');
        const next = (): string | false => field.do(openPoint(field.state, field.state.selection.main.head)) && field.read();

        expect(next()).toBe('? One\n> yes\n? Two\n> |\n? Three\n> ');
        field.type('no');
        expect(next()).toBe('? One\n> yes\n? Two\n> no\n? Three\n> |');
        expect(next()).toBe(false);
    });
});

describe('copy and paste', () => {
    const copied = (field: Field) => copiedFromEditor(field.state, NO_CHIPS, [])!.pills;

    test('points copy as Markdown and paste in this window as points', () => {
        const field = new Field().points('One', 'Two').type('yes');
        const clip = copied(field.caret(0, field.state.doc.length));
        expect(clip.plain).toBe('> One\n\nyes\n\n> Two');

        const other = new Field('Before');
        other.do(pastePills(other.state, clip));
        expect(other.read()).toBe('Before\n? One\n> yes\n? Two\n> |');
        expect(quotesOf(other.state)[0]!.source).toEqual({ kind: 'reply', itemId: 'reply' });
        other.run(undo);
        expect(other.read()).toBe('Before|');
    });

    test('a paste into an answer stays in it, over several lines', () => {
        const field = new Field().points('One', 'Two').type('first\nsecond');
        expect(field.read()).toBe('? One\n> first\n> second|\n? Two\n> ');
    });
});
