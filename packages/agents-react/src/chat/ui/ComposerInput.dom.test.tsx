import { afterEach, describe, expect, test } from 'bun:test';
import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatHostProvider } from '../../host/host';
import { fromWire, toWire, uploadKey, type DraftImages } from '../image-refs';
import { pillsOf } from './composer/image-field';
import { insertFiles } from './composer/insert';
import { ComposerInput, type ComposerInputHandle } from './ComposerInput';

const mounted: Array<{ root: Root; host: HTMLElement }> = [];

// One object for every draw: the provider reads its host once.
const HOST = {};

afterEach(async () => {
    for (const { root, host } of mounted.splice(0)) {
        await act(async () => root.unmount());
        host.remove();
    }
});

/* The editor beside a button that takes the focus the way the button of a file picker does. */
async function mount(text: string, files: DraftImages = { attachments: [], refs: [] }) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const input = createRef<ComposerInputHandle>();
    let images: DraftImages = files;
    let value = text;

    const draw = (): Promise<void> =>
        act(async () =>
            root.render(
                <ChatHostProvider host={HOST}>
                    <ComposerInput
                        ref={input}
                        value={value}
                        images={images}
                        placeholder=""
                        disabled={false}
                        tabbable
                        onChange={(next) => {
                            value = next;
                        }}
                        onImagesChange={(next) => {
                            images = next;
                        }}
                    />
                    <button type="button">Attach files</button>
                </ChatHostProvider>
            )
        );

    await draw();
    mounted.push({ root, host });

    return {
        input: input.current!,
        picker: host.querySelector('button')!,
        editable: host.querySelector('.cm-content') as HTMLElement,
        /* The draft as its owner holds it, and a draft set from outside the editor. */
        draft: () => ({ value, images }),
        set: (next: string, files: DraftImages): Promise<void> => {
            value = next;
            images = files;

            return draw();
        }
    };
}

describe('the caret an editor keeps while the focus is elsewhere', () => {
    test('is where a picked picture goes, after the picker took the focus and gave it back', async () => {
        const { input, picker, editable } = await mount('see  here');
        const picked: ChatAttachmentUpload = { name: 'picked.png', mime: 'image/png', data: 'AAAA' };

        // Puts the caret in the middle of the sentence and gives the editor the focus.
        await act(async () => input.setCaret(4));

        expect(document.activeElement).toBe(editable);

        // Opening the picker: its button takes the focus, and the page's own selection leaves the editor.
        await act(async () => {
            picker.focus();
            document.getSelection()?.removeAllRanges();
        });

        expect(document.activeElement).toBe(picker);
        expect(input.state()!.selection.main.head).toBe(4);

        // The picker answers only now, long after the editor lost the focus.
        await act(async () => {
            input.edit((state) => insertFiles(state, [picked]));
        });

        const state = input.state()!;
        expect(state.doc.toString()).toBe('see [image] here');
        expect(pillsOf(state).map((pill) => [pill.from, pill.upload.name])).toEqual([[4, 'picked.png']]);
    });
});

describe('a draft with the line ends of another machine', () => {
    const a: ChatAttachmentUpload = { name: 'a.png', mime: 'image/png', data: 'AAAA' };
    const spec: ChatAttachmentUpload = { name: 'spec.pdf', mime: 'application/pdf', data: 'AAAA' };
    const read = (input: ComposerInputHandle) => pillsOf(input.state()!).map((pill) => [pill.from, pill.to, pill.upload.name]);

    test('a message that comes back with a pill after such a line end opens in the editor', async () => {
        const { input, set, draft } = await mount('');
        // A caret counted over the text as given would stand at 10 in a document of nine characters.
        const back = fromWire('a\r\n[Image #1]', [a]);

        await set(back.text, { attachments: [a], refs: back.imageRefs });

        const state = input.state()!;
        expect(state.doc.toString()).toBe('a\n[image]');
        expect(state.selection.main.head).toBe(state.doc.length);
        expect(read(input)).toEqual([[2, 9, 'a.png']]);
        expect(toWire({ text: draft().value, attachments: [...draft().images.attachments], imageRefs: [...draft().images.refs] }).text).toBe('a\n[Image #1]');
    });

    test('a draft that still holds such line ends, with ranges counted over them, is drawn with every pill in place', async () => {
        const { input, set, draft } = await mount('');
        const text = 'see [image]\r\n\r\nand [file]\r\nthen [image]';
        const refs = [
            { from: 4, to: 11, key: uploadKey(a) },
            { from: 19, to: 25, key: uploadKey(spec) },
            { from: 32, to: 39, key: uploadKey(a) }
        ];

        await set(text, { attachments: [a, spec], refs });

        const state = input.state()!;
        expect(state.doc.toString()).toBe('see [image]\n\nand [file]\nthen [image]');
        expect(state.selection.main.head).toBe(state.doc.length);
        expect(read(input)).toEqual([
            [4, 11, 'a.png'],
            [17, 23, 'spec.pdf'],
            [29, 36, 'a.png']
        ]);
        // The owner of the draft hears where the editor holds them.
        expect(draft().images.refs.map((ref) => ref.from)).toEqual([4, 17, 29]);
    });

    test('a restored draft with such line ends is on screen from the first draw', async () => {
        const { input, draft } = await mount('one\r\n[image]\r\ntwo', { attachments: [a], refs: [{ from: 5, to: 12, key: uploadKey(a) }] });
        const state = input.state()!;

        expect(state.doc.toString()).toBe('one\n[image]\ntwo');
        expect(state.selection.main.head).toBe(state.doc.length);
        expect(read(input)).toEqual([[4, 11, 'a.png']]);

        // Typing goes on from there, and the editor's own text is what the owner hears.
        await act(async () => {
            input.edit((now) => ({ changes: { from: now.doc.length, insert: '!' }, userEvent: 'input.type' }));
        });
        expect(draft().value).toBe('one\n[image]\ntwo!');
        expect(read(input)).toEqual([[4, 11, 'a.png']]);
    });
});
