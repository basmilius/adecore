import { describe, expect, test } from 'bun:test';
import { CHAT_ATTACHMENTS_MAX_BYTES, CHAT_ATTACHMENTS_MAX_COUNT } from '@adecore/agent-contracts';
import { EditorSelection, EditorState, type Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { uploadBytes } from '../../attachments';
import { EMPTY_DRAFT, outgoingMessage } from '../../drafts';
import { uploadKey } from '../../image-refs';
import { CHIPS_CLIPBOARD_TYPE, type ReferenceToken } from '../../mentions';
import {
    copiedFromEditor,
    copyWithChipsFromEditor,
    dispatchPaste,
    IMAGE_PILLS_CLIPBOARD_TYPE,
    mayHoldChips,
    pastedChipsIn,
    pastePills,
    pasteWithChips,
    readClipboardPills,
    withPastedChips,
    writeClipboardPills,
    type PasteChoices
} from './chip-paste';
import { Draft, upload } from './image-draft.fixture.test';
import { addImages, roomTaken } from './image-field';
import { insertAtPlaceHeld, reservePlace } from './insert';
import { quotesOf, setQuotes } from './quote-field';

const choices: PasteChoices = {
    skills: ['review'],
    referables: [
        { id: 'view-admin', name: 'Admin', kind: 'canvas', group: 'views' },
        { id: 'chat-plan', name: 'Plan', kind: 'chat', group: 'views' }
    ],
    referenced: [],
    held: { mentions: [], skills: [], references: [] },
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

/* A view over a draft, for a paste that dispatches one transaction. */
const viewOf = (draft: Draft) =>
    ({
        get state() {
            return draft.state;
        },
        dispatch: (tr: Transaction) => void (draft.state = tr.state)
    }) as unknown as EditorView;

describe('the names a paste gets beside the ones the draft holds', () => {
    const referables: PasteChoices['referables'] = [
        { id: 'view-a', name: 'Plan', kind: 'canvas', group: 'views' },
        { id: 'view-b', name: 'Plan B', kind: 'canvas', group: 'views' }
    ];

    const pasteInto = (text: string, held: ReferenceToken[], clip: string, copied: ReferenceToken[] | null, behind = '') => {
        const draft = new Draft(text + behind, {});
        draft.apply({ selection: { anchor: text.length } });
        const chips = copied === null ? null : { text: clip, mentions: [], skills: [], references: copied };
        const pasted = pasteWithChips(viewOf(draft), clip, chips, { ...choices, referables, held: { mentions: [], skills: [], references: held } });

        return { text: draft.state.doc.toString(), references: pasted?.references, caret: draft.state.selection.main.head };
    };

    const copy = [{ id: 'view-c', name: 'Plan' }];
    const plan = [{ id: 'view-a', name: 'Plan' }];

    test.each([
        ['', 'needs work', '#Plan needs work'],
        ['and', '', 'and #Plan'],
        ['a', 'b', 'a #Plan b'],
        ['[image]', '[image]', '[image] #Plan [image]'],
        ['#Other', '#Other', '#Other #Plan #Other'],
        ['(', '(', '( #Plan ('],
        ['-', '-', '- #Plan -'],
        ['/', '/', '/ #Plan /'],
        ['', '', '#Plan'],
        ['see ', ' now', 'see #Plan now'],
        ['see\n', '\nnow', 'see\n#Plan\nnow'],
        ['see ', ')', 'see #Plan)'],
        ['see ', '. Now', 'see #Plan. Now'],
        ['`a', 'b`', '`a#Planb`']
    ])('a copy between %j and %j leaves %j', (before, behind, text) => {
        const pasted = pasteInto(before, [], '#Plan', copy, behind);
        expect(pasted).toEqual({ text, references: copy, caret: text.indexOf('#Plan') + '#Plan'.length });

        const numbered = pasteInto(before, plan, '#Plan', copy, behind);
        expect(numbered.text).toBe(before.startsWith('`') ? text : text.replace('#Plan', '#Plan 2'));
    });

    test('only a reference at the edge of a copy gets a space', () => {
        expect(pasteInto('a', [], 'x #Plan y', copy, 'b').text).toBe('ax #Plan yb');
    });

    test('a copy in code brings no name that words of the draft would read as', () => {
        const pasted = pasteInto('#Plan now `', [{ id: 'view-a', name: 'Plan 2' }], '#Plan', copy, '`');
        expect(pasted).toMatchObject({ text: '#Plan now `#Plan`', references: [] });
    });

    test('a space, a paste and a number are one step', () => {
        const draft = new Draft('andthen', {});
        draft.apply({ selection: { anchor: 3 } });
        const chips = { text: '#Plan', mentions: [], skills: [], references: copy };
        pasteWithChips(viewOf(draft), '#Plan', chips, { ...choices, held: { mentions: [], skills: [], references: plan } });
        expect(draft.state.doc.toString()).toBe('and #Plan 2 then');
        expect(draft.undo()).toBe(true);
        expect(draft.state.doc.toString()).toBe('andthen');
        expect(draft.redo()).toBe(true);
        expect(draft.state.doc.toString()).toBe('and #Plan 2 then');
    });

    test('plain text gets no space, and a name that goes on in the words behind it stays as typed', () => {
        const roadmap = [{ id: 'view-a', name: 'Roadmap' }];
        expect(pasteInto('', roadmap, '#Plan and #Plan', null, 'ning').text).toBe('#Roadmap and #Planning');
        expect(pasteInto('', plan, '#Plan B and #Plan', null, 'ning').text).toBe('#Plan B and #Planning');
    });

    test.each([
        ['a longer name first', '#Plan B and #Plan', [{ id: 'view-b', name: 'Plan B' }], '#Plan B and #Plan', { id: 'view-a', name: 'Plan' }],
        ['a longer name last', '#Plan and #Plan B', [{ id: 'view-b', name: 'Plan B' }], '#Plan and #Plan B', { id: 'view-a', name: 'Plan' }],
        ['one view under both its names', '#Plan 2 and #Plan', [{ id: 'view-a', name: 'Plan 2' }], '#Plan 2 and #Plan 2', { id: 'view-a', name: 'Plan 2' }]
    ])('plain text keeps what it spells: %s', (_name, clip, held, text, reference) => {
        expect(pasteInto('', held, clip, null)).toMatchObject({ text, references: [reference] });
    });

    test('a name the draft holds stays as typed in plain text, whatever the words behind it make of it', () => {
        const held = [
            { id: 'view-c', name: 'Old' },
            { id: 'view-d', name: 'Old 2' }
        ];

        expect(pasteInto('', held, '#Plan #Old', null, ' 2 weeks')).toMatchObject({
            text: '#Plan #Old 2 weeks',
            references: [{ id: 'view-a', name: 'Plan' }]
        });
    });

    test('a paste that joins on to the chip before it does not take its place', () => {
        const pasted = pasteInto('#Plan', [{ id: 'view-a', name: 'Plan' }], 'ning and #Planning', [{ id: 'view-c', name: 'Planning' }]);
        expect(pasted).toMatchObject({ text: '#Planning and #Planning 2', references: [{ id: 'view-c', name: 'Planning 2' }] });
    });
});

describe('a paste of quotes whose names change', () => {
    test.each([
        ['longer, before the quote', 'see #Plan\n', '', 'Plan', { 'view-a': 'Plan' }, 'Plan 2'],
        ['longer, in the answer', '', 'use #Plan', 'Plan', { 'view-a': 'Plan' }, 'Plan 2'],
        ['shorter, before the quote', 'see #Roadmap for the year\n', '', 'Roadmap for the year', { 'view-b': 'Plan' }, 'Plan'],
        ['shorter, in the answer', '', 'use #Roadmap for the year', 'Roadmap for the year', { 'view-b': 'Plan' }, 'Plan']
    ])('%s', (_name, lead, reply, name, held, given) => {
        const question = 'Which port?';
        const answer = reply === '' ? 'yes' : reply;
        const text = `${lead}${question}\n${answer}`;
        const from = lead.length;
        const to = from + question.length;
        const source = new Draft(text, {}).apply({ effects: setQuotes.of([{ from, to, answer: { from: to + 1, to: text.length } }]) });
        source.apply({ selection: EditorSelection.single(0, text.length) });
        const copied = copiedFromEditor(source.state, { mentions: [], skills: [] }, [{ id: 'view-b', name }])!;

        const draft = new Draft('on', {});
        draft.apply({ selection: { anchor: 2 } });
        const references = Object.entries(held).map(([id, spelled]) => ({ id, name: spelled }));

        const chips = dispatchPaste(viewOf(draft), pastePills(draft.state, copied.pills)!, copied.chips, {
            ...choices,
            held: { mentions: [], skills: [], references }
        });

        const parts = () => quotesOf(draft.state).map((quote) => [quote, quote.answer].map((part) => draft.state.sliceDoc(part.from, part.to)));
        const expected = [[question, answer.replace(name, given)]];
        expect(chips.references).toEqual([{ id: 'view-b', name: given }]);
        expect(parts()).toEqual(expected);

        const sent = outgoingMessage({ ...EMPTY_DRAFT, text: draft.state.doc.toString(), quotes: [...quotesOf(draft.state)] });
        expect(sent.text).toBe(`on\n${lead === '' ? '' : `see #${given}\n`}\n> ${question}\n\n${expected[0]![1]}`);

        const pasted = draft.state.doc.toString();
        expect(draft.undo()).toBe(true);
        expect(draft.state.doc.toString()).toBe('on');
        expect(parts()).toEqual([]);
        expect(draft.redo()).toBe(true);
        expect(draft.state.doc.toString()).toBe(pasted);
        expect(parts()).toEqual(expected);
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
