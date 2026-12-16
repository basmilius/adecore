import { describe, expect, test } from 'bun:test';
import { CHAT_ATTACHMENTS_MAX_BYTES, CHAT_ATTACHMENTS_MAX_COUNT } from '@adecore/agent-contracts';
import { EditorSelection, EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { uploadBytes } from '../../attachments';
import { EMPTY_DRAFT } from '../../drafts';
import { uploadKey } from '../../image-refs';
import { CHIPS_CLIPBOARD_TYPE } from '../../mentions';
import {
    copiedFromEditor,
    copyWithChipsFromEditor,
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
import { addImages, roomTaken } from './image-field';
import { insertAtPlaceHeld, reservePlace } from './insert';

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

    test('a copy of a file and a picture reads as the label of each kind, and pastes as pills of the same two', () => {
        const a = upload('a.png');
        const pdf = upload('spec.pdf', 'application/pdf');
        const draft = new Draft('put {a} in {pdf}. ', { a, pdf });
        const data = copy(draft, 0, draft.at(1).to);

        expect(data.getData('text/plain')).toBe('put [Image #1] in [File #1]');
        expect(readClipboardPills(data)!.pills).toEqual([
            { from: 4, to: 14, key: uploadKey(a) },
            { from: 18, to: 27, key: uploadKey(pdf) }
        ]);

        draft.apply({ selection: { anchor: draft.state.doc.length } });
        draft.apply(pastePills(draft.state, readClipboardPills(data)!)!);
        expect(draft.read()).toBe('put {a1} in {pdf1}. put {a1} in {pdf1}');
        expect(draft.state.doc.toString()).toBe('put [image] in [file]. put [image] in [file]');
        expect(draft.files()).toEqual(['a.png', 'spec.pdf']);
    });

    test('a cut and a paste move the pill of a file, and the file comes back with it', () => {
        const pdf = upload('spec.pdf', 'application/pdf');
        const draft = new Draft('{pdf} first, then text', { pdf });
        const data = copy(draft, 0, draft.at(0).to);

        expect(data.getData('text/plain')).toBe('[File #1]');
        draft.remove(0, draft.at(0).to);
        expect(draft.files()).toEqual([]);

        draft.apply({ selection: { anchor: draft.state.doc.length } });
        draft.apply(pastePills(draft.state, readClipboardPills(data)!)!);
        expect(draft.read()).toBe(' first, then text{pdf1}');
        expect(draft.files()).toEqual(['spec.pdf']);
    });

    /* A file of about this many mebibytes. */
    const heavy = (name: string, mebibytes: number, mime = 'image/png') => ({ name, mime, data: 'A'.repeat(4 * Math.ceil((mebibytes * 1024 * 1024) / 3)) });

    test('a file cut out does not come back into the room promised to files that are still being read', () => {
        // The proof of the review: eight files, the only pill of one is cut, a ninth is being read, and the cut one is pasted back.
        const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
        const files = Object.fromEntries(names.map((name) => [name, upload(`${name}.png`)]));
        const ninth = upload('ninth.png');
        const draft = new Draft(names.map((name) => `{${name}}`).join(' '), files);
        const data = copy(draft, 0, draft.at(0).to);

        draft.remove(0, draft.at(0).to);
        expect(draft.files()).toHaveLength(CHAT_ATTACHMENTS_MAX_COUNT - 1);

        draft.apply(reservePlace(draft.state, 'r1', draft.state.doc.length, { count: 1, bytes: uploadBytes(ninth) }));

        // No label of the paste is a pill here, so it goes in as the plain text it is.
        draft.apply({ selection: { anchor: 0 } });
        expect(pastePills(draft.state, readClipboardPills(data)!)).toBeNull();

        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [ninth])!);
        expect(draft.files()).toHaveLength(CHAT_ATTACHMENTS_MAX_COUNT);
        expect(draft.files()).toContain('ninth.png');
        expect(draft.files()).not.toContain('a.png');
    });

    test('with no file being read the cut one comes back into the room it left', () => {
        const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
        const files = Object.fromEntries(names.map((name) => [name, upload(`${name}.png`)]));
        const draft = new Draft(names.map((name) => `{${name}}`).join(' '), files);
        const data = copy(draft, 0, draft.at(0).to);

        draft.remove(0, draft.at(0).to);
        draft.apply({ selection: { anchor: 0 } });
        draft.apply(pastePills(draft.state, readClipboardPills(data)!)!);
        expect(draft.files()).toHaveLength(CHAT_ATTACHMENTS_MAX_COUNT);
        expect(draft.files()).toContain('a.png');
    });

    test('a heavy file cut out does not come back over the bytes promised to a file that is still being read', () => {
        const a = heavy('a.png', 4);
        const b = heavy('b.png', 4);
        const late = heavy('late.pdf', 5, 'application/pdf');
        const draft = new Draft('{a} beside {b}', { a, b });
        const data = copy(draft, 0, draft.at(0).to);

        draft.remove(0, draft.at(0).to);
        draft.apply(reservePlace(draft.state, 'r1', draft.state.doc.length, { count: 1, bytes: uploadBytes(late) }));

        // Four and five are promised; four more would make thirteen where ten fit.
        draft.apply({ selection: { anchor: 0 } });
        expect(pastePills(draft.state, readClipboardPills(data)!)).toBeNull();

        draft.apply(insertAtPlaceHeld(draft.state, 'r1', [late])!);
        expect(draft.files()).toEqual(['b.png', 'late.pdf']);
        expect(roomTaken(draft.state).bytes).toBeLessThanOrEqual(CHAT_ATTACHMENTS_MAX_BYTES);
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

    test('a copy from another window is not trusted, whatever it carries', () => {
        const a = upload('a.png');
        const draft = new Draft('see {a}', { a });
        const data = copy(draft, 0, 11);

        data.setData(IMAGE_PILLS_CLIPBOARD_TYPE, 'another-window:1');
        expect(readClipboardPills(data)).toBeNull();
        data.setData(IMAGE_PILLS_CLIPBOARD_TYPE, JSON.stringify({ text: 'see [Image #1]', pills: [{ from: 4, to: 14, key: uploadKey(a) }] }));
        expect(readClipboardPills(data)).toBeNull();
    });

    test('the clipboard carries a token for the copy, never a key of an upload or a range', () => {
        const a = upload('a.png');
        const data = copy(new Draft('see {a}', { a }), 0, 11);
        const carried = [...data.items.values()].join('\n');

        expect(carried).not.toContain(uploadKey(a));
        expect(carried).not.toContain('"from"');
        expect(data.getData('text/plain')).toBe('see [Image #1]');
    });

    test('a label a person typed before a pill keeps being text, and the pill is the pill', () => {
        const a = upload('a.png');
        const draft = new Draft('typed [Image #1] vs {a}', { a });
        draft.apply({ selection: EditorSelection.single(0, draft.state.doc.length) });
        const copied = copiedFromEditor(draft.state, NO_CHIPS, [])!;

        expect(copied.pills).toEqual({ text: 'typed [Image #1] vs [Image #1]', pills: [{ from: 20, to: 30, key: uploadKey(a) }] });

        const data = clipboard();
        writeClipboardPills(data, copied.pills);
        draft.apply({ selection: { anchor: draft.state.doc.length } });
        draft.type(draft.state.doc.length, ' | ');
        draft.apply({ selection: { anchor: draft.state.doc.length } });
        draft.apply(pastePills(draft.state, readClipboardPills(data)!)!);
        expect(draft.read()).toBe('typed [Image #1] vs {a1} | typed [Image #1] vs {a1}');
    });

    test('labels longer than the placeholder move the pills after them by as much', () => {
        const files = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`p${i}`, upload(`p${i}.png`)]));
        const draft = new Draft(
            Object.keys(files)
                .map((name) => `{${name}}`)
                .join(' '),
            files
        );
        draft.apply({ selection: EditorSelection.single(0, draft.state.doc.length) });
        const { pills } = copiedFromEditor(draft.state, NO_CHIPS, [])!;

        expect(pills.pills.map((pill) => pills.text.slice(pill.from, pill.to))).toEqual(Array.from({ length: 10 }, (_, i) => `[Image #${i + 1}]`));
    });

    test('a picture a cut took does not come back past the limit of a message', () => {
        const a = upload('a.png');
        const draft = new Draft('{a} text', { a });
        const data = copy(draft, 0, draft.at(0).to);
        draft.remove(0, draft.at(0).to);

        const more = Array.from({ length: CHAT_ATTACHMENTS_MAX_COUNT }, (_, i) => upload(`more-${i}.pdf`, 'application/pdf'));
        draft.apply({ effects: addImages.of({ uploads: more, refs: [] }) });

        expect(pastePills(draft.state, readClipboardPills(data)!)).toBeNull();
        expect(draft.files()).toHaveLength(CHAT_ATTACHMENTS_MAX_COUNT);
    });

    test('a cut on a draft that cannot be written to copies and takes nothing out', () => {
        const a = upload('a.png');
        const draft = new Draft('see {a}', { a }, [], EditorState.readOnly.of(true));
        draft.apply({ selection: EditorSelection.single(0, draft.state.doc.length) });
        const data = clipboard();
        const dispatched: unknown[] = [];
        const view = { state: draft.state, dispatch: (spec: unknown) => void dispatched.push(spec) } as unknown as EditorView;
        const event = { type: 'cut', clipboardData: data, preventDefault: () => undefined } as unknown as ClipboardEvent;

        expect(copyWithChipsFromEditor(event, view, NO_CHIPS, [])).toBe(true);
        expect(data.getData('text/plain')).toBe('see [Image #1]');
        expect(dispatched).toEqual([]);

        const writable = new Draft('see {a}', { a });
        writable.apply({ selection: EditorSelection.single(0, writable.state.doc.length) });
        copyWithChipsFromEditor(
            event,
            { state: writable.state, dispatch: (spec: unknown) => void dispatched.push(spec) } as unknown as EditorView,
            NO_CHIPS,
            []
        );
        expect(dispatched).toHaveLength(1);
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
