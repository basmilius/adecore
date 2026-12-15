import { describe, expect, test } from 'bun:test';
import { EditorSelection } from '@codemirror/state';
import { EMPTY_DRAFT } from '../../drafts';
import { uploadKey } from '../../image-refs';
import { CHIPS_CLIPBOARD_TYPE } from '../../mentions';
import {
    copiedFromEditor,
    IMAGE_PILLS_CLIPBOARD_TYPE,
    mayHoldChips,
    pastedChipsIn,
    pastePills,
    readClipboardPills,
    withPastedChips,
    writeClipboardPills,
    type PasteChoices
} from './chip-paste';
import { Draft, upload } from './image-draft.fixture.test';

const choices: PasteChoices = {
    skills: ['review'],
    referables: [
        { id: 'view-admin', name: 'Admin', kind: 'canvas', group: 'views' },
        { id: 'chat-plan', name: 'Plan', kind: 'chat', group: 'views' }
    ],
    referenced: [],
    mentions: true
};

describe('pastedChipsIn', () => {
    test('finds a skill there is and a name the project has, only inside what was pasted and outside code', () => {
        const text = 'Before $review | $review $missing #Admin? `#Admin` | after #Admin';
        const from = text.indexOf('|') + 2;
        const to = text.lastIndexOf('|') - 1;

        expect(pastedChipsIn(text, from, to, [{ from: text.indexOf('`'), to: text.lastIndexOf('`') + 1 }], choices)).toEqual({
            text: text.slice(from, to),
            mentions: [],
            skills: ['review'],
            references: [{ id: 'view-admin', name: 'Admin' }]
        });
    });

    test('a paste that spells no chip of its own is left to the editor', () => {
        expect(mayHoldChips('price $20, heading # Title')).toBe(false);
        expect(mayHoldChips('see (#Admin)')).toBe(true);
        expect(mayHoldChips('$review it')).toBe(true);
    });

    test('a model token pastes as text, which draws its chip by itself', () => {
        const text = 'run on @model:claude/claude-opus-5-5';

        expect(pastedChipsIn(text, 0, text.length, [], choices)).toEqual({ text, mentions: [], skills: [], references: [] });
    });
});

describe('withPastedChips', () => {
    test('adds what is new, a chat apart from a view, under the name the text spells', () => {
        const draft = { ...EMPTY_DRAFT, mentions: ['a.ts'], references: ['view-admin'] };

        const next = withPastedChips(
            draft,
            {
                text: '',
                mentions: ['a.ts', 'b.ts'],
                skills: ['review'],
                references: [
                    { id: 'view-admin', name: 'Admin' },
                    { id: 'chat-plan', name: 'Plan' }
                ]
            },
            choices
        );

        expect(next).toMatchObject({
            mentions: ['a.ts', 'b.ts'],
            skills: ['review'],
            chats: ['chat-plan'],
            references: ['view-admin'],
            referenceNames: { 'view-admin': 'Admin', 'chat-plan': 'Plan' }
        });
    });

    test('a CLI that does not read @path keeps the paths as text', () => {
        const next = withPastedChips(EMPTY_DRAFT, { text: '', mentions: ['a.ts'], skills: [], references: [] }, { ...choices, mentions: false });
        expect(next.mentions).toEqual([]);
    });
});

describe('pills on the clipboard', () => {
    /* A clipboard that holds what was written to it. */
    const clipboard = () => {
        const items = new Map<string, string>();

        return { items, setData: (type: string, value: string) => void items.set(type, value), getData: (type: string) => items.get(type) ?? '' };
    };

    const NO_CHIPS = { mentions: [], skills: [] };

    /* Copies the selection of `draft` the way the editor does. */
    const copy = (draft: Draft, from: number, to: number) => {
        const data = clipboard();
        draft.apply({ selection: EditorSelection.single(from, to) });
        writeClipboardPills(data, copiedFromEditor(draft.state, NO_CHIPS, [])!.pills);

        return data;
    };

    test('a copy reads as the labels anywhere outside the draft, never as the placeholder', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('like {b} and {a}!', { a, b });
        const data = copy(draft, 0, draft.state.doc.length);

        expect(data.getData('text/plain')).toBe('like [Image #1] and [Image #2]!');
        expect(data.getData(CHIPS_CLIPBOARD_TYPE)).toBe('');
    });

    test('a paste in the same draft names the picture once more, as one step', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('compare {a} with {b}. ', { a, b });
        const data = copy(draft, draft.at(0).from, draft.at(0).to);

        draft.apply({ selection: { anchor: draft.state.doc.length } });
        draft.apply(pastePills(draft.state, readClipboardPills(data)!)!);

        expect(draft.read()).toBe('compare {a1} with {b2}. {a1}');
        expect(draft.files()).toEqual(['a.png', 'b.png']);
        draft.undo();
        expect(draft.read()).toBe('compare {a1} with {b2}. ');
    });

    test('a cut and a paste move the pill, and the picture comes back with it', () => {
        const a = upload('a.png');
        const draft = new Draft('{a} first, then text', { a });
        const data = copy(draft, 0, draft.at(0).to);

        draft.remove(0, draft.at(0).to);
        expect(draft.files()).toEqual([]);

        draft.apply({ selection: { anchor: draft.state.doc.length } });
        draft.apply(pastePills(draft.state, readClipboardPills(data)!)!);
        expect(draft.read()).toBe(' first, then text{a1}');
        expect(draft.files()).toEqual(['a.png']);
    });

    test('a paste of text with pills keeps the words between them', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const draft = new Draft('{a} over {b}', { a, b });
        const data = copy(draft, 0, draft.state.doc.length);

        draft.apply({ selection: { anchor: draft.state.doc.length } });
        draft.apply(pastePills(draft.state, readClipboardPills(data)!)!);
        expect(draft.read()).toBe('{a1} over {b2}{a1} over {b2}');
    });

    test('in another draft the keys name nothing, so the paste is the plain labels', () => {
        const a = upload('a.png');
        const data = copy(new Draft('see {a}', { a }), 0, 11);
        const other = new Draft('', {}, [upload('other.png')]);

        expect(readClipboardPills(data)).not.toBeNull();
        expect(pastePills(other.state, readClipboardPills(data)!)).toBeNull();
        expect(data.getData('text/plain')).toBe('see [Image #1]');
    });

    test('a copy from another window is not trusted, whatever keys it carries', () => {
        const a = upload('a.png');
        const draft = new Draft('see {a}', { a });
        const data = copy(draft, 0, 11);
        const foreign = JSON.parse(data.getData(IMAGE_PILLS_CLIPBOARD_TYPE));

        data.setData(IMAGE_PILLS_CLIPBOARD_TYPE, JSON.stringify({ ...foreign, origin: 'another-window' }));
        expect(readClipboardPills(data)).toBeNull();
    });

    test('pills whose plain text was changed on the way are not trusted', () => {
        const a = upload('a.png');
        const data = copy(new Draft('see {a}', { a }), 0, 11);
        data.setData('text/plain', 'see [Image #1] and more');
        expect(readClipboardPills(data)).toBeNull();
    });

    test('nonsense on the clipboard is no pill', () => {
        const data = clipboard();
        expect(readClipboardPills(data)).toBeNull();
        data.setData(IMAGE_PILLS_CLIPBOARD_TYPE, '{not json');
        expect(readClipboardPills(data)).toBeNull();
    });

    test('a selection with a chip and a pill carries both, over the same text', () => {
        const a = upload('a.png');
        const draft = new Draft('read @src/a.ts and {a}', { a });
        draft.apply({ selection: EditorSelection.single(0, draft.state.doc.length) });
        const copied = copiedFromEditor(draft.state, { mentions: ['src/a.ts'], skills: [] }, [])!;

        expect(copied.chips).toEqual({ text: 'read @src/a.ts and [Image #1]', mentions: ['src/a.ts'], skills: [], references: [] });
        expect(copied.pills).toEqual({ text: 'read @src/a.ts and [Image #1]', pills: [{ from: 19, to: 29, key: uploadKey(a) }] });
    });

    test('a selection with neither is left to the editor', () => {
        const draft = new Draft('plain words', {});
        draft.apply({ selection: EditorSelection.single(0, 5) });
        expect(copiedFromEditor(draft.state, NO_CHIPS, [])).toBeNull();
    });
});
