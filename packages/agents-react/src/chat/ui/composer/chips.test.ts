import { describe, expect, test } from 'bun:test';
import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, type DecorationSet, type WidgetType } from '@codemirror/view';
import { IMAGE_PLACEHOLDER, uploadKey, type ImageRef } from '../../image-refs';
import { chipDecorations } from './chips';
import { composerEditorExtensions, markdownLanguage } from './editor';
import { stateWith } from './image-draft.fixture.test';

function chipsOf(state: EditorState): string[] {
    const found: string[] = [];

    for (const source of state.facet(EditorView.decorations)) {
        // A plugin's decorations need a view; the chips are a field's.
        if (typeof source === 'function') {
            continue;
        }

        source.between(0, state.doc.length, (from, to) => {
            found.push(state.doc.sliceString(from, to));
        });
    }

    return found;
}

describe('chipDecorations', () => {
    test('marks the chosen mentions and skills in the text', () => {
        const state = EditorState.create({ doc: 'run $unslop over @a.ts', extensions: chipDecorations({ mentions: ['a.ts'], skills: ['unslop'] }) });
        expect(chipsOf(state)).toEqual(['$unslop', '@a.ts']);
    });

    test('draws a model token with no list as one chip over the whole token', () => {
        const state = EditorState.create({ doc: 'start @model:claude/claude-opus-5-5 now', extensions: chipDecorations({ mentions: [], skills: [] }) });

        expect(chipsOf(state)).toEqual(['@model:claude/claude-opus-5-5']);
    });

    test('marks a reference by the whole of its name and puts the mark of its kind over the #', () => {
        const references = [
            { id: 'view-q3', name: 'Research Q3', kind: 'chat' as const },
            { id: 'node-gone', name: 'Gone', kind: null }
        ];

        const state = EditorState.create({ doc: 'compare #Research Q3 with #Gone', extensions: chipDecorations({ mentions: [], skills: [], references }) });
        // The chip of a known kind is the pill and, inside it, the `#` the mark stands in for.
        expect(chipsOf(state).sort()).toEqual(['#', '#Gone', '#Research Q3']);
    });

    test('drops a chip an edit breaks and draws one an edit completes', () => {
        const state = EditorState.create({ doc: 'see @a.ts', extensions: chipDecorations({ mentions: ['a.ts'], skills: [] }) });
        const broken = state.update({ changes: { from: 8, to: 9 } }).state;
        expect(broken.doc.toString()).toBe('see @a.t');
        expect(chipsOf(broken)).toEqual([]);
        const mended = broken.update({ changes: { from: 8, insert: 's' } }).state;
        expect(chipsOf(mended)).toEqual(['@a.ts']);
    });

    test('leaves a token inside a code span or a fence as text', () => {
        const doc = 'see `@a.ts` and @a.ts\n```\n@a.ts\n```';
        const state = EditorState.create({ doc, extensions: [markdownLanguage, chipDecorations({ mentions: ['a.ts'], skills: [] })] });
        const ranges: number[] = [];

        for (const source of state.facet(EditorView.decorations)) {
            (source as DecorationSet).between(0, state.doc.length, (from) => {
                ranges.push(from);
            });
        }

        expect(ranges).toEqual([16]);
    });

    test('redraws when the choices change without an edit', () => {
        const slot = new Compartment();
        const state = EditorState.create({ doc: '@a.ts and @b.ts', extensions: slot.of(chipDecorations({ mentions: ['a.ts'], skills: [] })) });
        expect(chipsOf(state)).toEqual(['@a.ts']);
        const next = state.update({ effects: slot.reconfigure(chipDecorations({ mentions: ['a.ts', 'b.ts'], skills: [] })) }).state;
        expect(chipsOf(next)).toEqual(['@a.ts', '@b.ts']);
    });
});

describe('the pill of a picture', () => {
    const upload = (name: string): ChatAttachmentUpload => ({ name, mime: 'image/png', data: 'AAAA' });
    const pill = (from: number, file: ChatAttachmentUpload): ImageRef => ({ from, to: from + IMAGE_PLACEHOLDER.length, key: uploadKey(file) });

    interface Drawn {
        from: number;
        to: number;
        widget: WidgetType & { n?: number; key?: string; lit?: boolean };
    }

    const stateOf = (doc: string, files: ChatAttachmentUpload[], refs: ImageRef[], lit: string | null = null): EditorState =>
        stateWith(doc, files, refs, chipDecorations({ mentions: ['image'], skills: [], images: { lit, onLit: () => undefined } }));

    const widgetsOf = (state: EditorState): Drawn[] => {
        const found: Drawn[] = [];

        for (const source of state.facet(EditorView.decorations)) {
            if (typeof source !== 'function') {
                source.between(0, state.doc.length, (from, to, value) => {
                    if (value.spec.widget !== undefined) {
                        found.push({ from, to, widget: value.spec.widget });
                    }
                });
            }
        }

        return found;
    };

    const atomsOf = (state: EditorState): Array<[number, number]> => {
        const found: Array<[number, number]> = [];

        for (const source of state.facet(EditorView.atomicRanges)) {
            source({ state } as EditorView).between(0, state.doc.length, (from, to) => void found.push([from, to]));
        }

        return found;
    };

    test('is one atom over its placeholder, under the number of its first mention', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const state = stateOf('like [image] and [image]', [a, b], [pill(5, b), pill(17, a)]);
        const drawn = widgetsOf(state);

        expect(drawn.map((entry) => [entry.from, entry.to, entry.widget.n, entry.widget.key])).toEqual([
            [5, 12, 1, uploadKey(b)],
            [17, 24, 2, uploadKey(a)]
        ]);

        expect(atomsOf(state)).toEqual([
            [5, 12],
            [17, 24]
        ]);
    });

    test('is the same widget while a person types around it, and another one under another number', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const state = stateOf('see [image]', [a, b], [pill(4, a)]);
        const [before] = widgetsOf(state);
        const typed = state.update({ changes: { from: 0, insert: 'Now ' }, userEvent: 'input.type' }).state;
        const [after] = widgetsOf(typed);

        expect(after!.from).toBe(8);
        expect(after!.widget.eq(before!.widget)).toBe(true);

        const renumbered = stateOf('[image] see [image]', [a, b], [pill(0, b), pill(12, a)]);
        expect(widgetsOf(renumbered)[1]!.widget.eq(before!.widget)).toBe(false);
    });

    test('lights up with its picture, and only then', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const state = stateOf('[image] [image] [image]', [a, b], [pill(0, a), pill(8, b), pill(16, a)], uploadKey(a));
        expect(widgetsOf(state).map((entry) => entry.widget.lit)).toEqual([true, false, true]);
    });

    test('typed text that reads like the placeholder is no pill', () => {
        const a = upload('a.png');
        expect(widgetsOf(stateOf('see [image]', [a], []))).toEqual([]);
    });

    test('in code or a quote it reads as the label it is sent as, still as one atom', () => {
        const a = upload('a.png');
        const b = upload('b.png');
        const state = stateOf('> [image]\n\nsee [image]', [a, b], [pill(2, a), pill(15, b)]);
        const drawn = widgetsOf(state);
        const holder = { textContent: '' };
        const own = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', { value: { createElement: () => holder }, configurable: true });

        try {
            drawn[0]!.widget.toDOM({} as EditorView);
        } finally {
            if (own === undefined) {
                Reflect.deleteProperty(globalThis, 'document');
            } else {
                Object.defineProperty(globalThis, 'document', own);
            }
        }

        // The quoted picture is no mention, so it counts after the one the sentence names.
        expect(holder.textContent).toBe('[Image #2]');
        expect(drawn[0]!.widget.key).toBeUndefined();
        expect(drawn[1]!.widget.key).toBe(uploadKey(b));
        expect(atomsOf(state)).toEqual([
            [2, 9],
            [15, 22]
        ]);
    });

    test('a file that is no picture is one atom over its own placeholder, under a count of its own', () => {
        const a = upload('a.png');
        const pdf: ChatAttachmentUpload = { name: 'spec.pdf', mime: 'application/pdf', data: 'AAAA' };
        const txt: ChatAttachmentUpload = { name: 'notes.txt', mime: 'text/plain', data: 'AAAA' };
        const refs = [
            { from: 0, to: 6, key: uploadKey(txt) },
            { from: 7, to: 14, key: uploadKey(a) },
            { from: 15, to: 21, key: uploadKey(pdf) }
        ];
        const state = stateOf('[file] [image] [file]', [pdf, a, txt], refs, uploadKey(pdf));
        const drawn = widgetsOf(state);

        expect(drawn.map((entry) => [entry.from, entry.to, entry.widget.n, entry.widget.key, entry.widget.lit])).toEqual([
            [0, 6, 1, uploadKey(txt), false],
            [7, 14, 1, uploadKey(a), false],
            [15, 21, 2, uploadKey(pdf), true]
        ]);

        expect(atomsOf(state)).toEqual([
            [0, 6],
            [7, 14],
            [15, 21]
        ]);
    });

    test('a file in code reads as the label of a file', () => {
        const pdf: ChatAttachmentUpload = { name: 'spec.pdf', mime: 'application/pdf', data: 'AAAA' };
        const state = stateOf('`[file]`', [pdf], [{ from: 1, to: 7, key: uploadKey(pdf) }]);
        const [drawn] = widgetsOf(state);

        expect((drawn!.widget as WidgetType & { label?: string }).label).toBe('[File #1]');
        expect(atomsOf(state)).toEqual([[1, 7]]);
    });

    test('typed text that reads like the placeholder of a file is no pill', () => {
        const pdf: ChatAttachmentUpload = { name: 'spec.pdf', mime: 'application/pdf', data: 'AAAA' };
        expect(widgetsOf(stateOf('see [file]', [pdf], []))).toEqual([]);
    });

    test('no token reaches into it', () => {
        const a = upload('a.png');
        // A mention named like the placeholder would otherwise claim the characters under the pill.
        const state = stateWith('@[image] and @image', [a], [pill(1, a)], chipDecorations({ mentions: ['[image]', 'image'], skills: [] }));

        expect(chipsOf(state).sort()).toEqual(['@image', '[image]']);
    });

    test('an editor that was handed no picture draws as it always did', () => {
        const state = EditorState.create({
            doc: 'run $unslop over [image]',
            extensions: [composerEditorExtensions(), chipDecorations({ mentions: [], skills: ['unslop'] })]
        });
        expect(chipsOf(state)).toEqual(['$unslop']);
        expect(atomsOf(state)).toEqual([]);
    });
});
