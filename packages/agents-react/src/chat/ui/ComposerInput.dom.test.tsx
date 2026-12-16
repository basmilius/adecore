import { afterEach, describe, expect, test } from 'bun:test';
import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatHostProvider } from '../../host/host';
import type { DraftImages } from '../image-refs';
import { pillsOf } from './composer/image-field';
import { insertFiles } from './composer/insert';
import { ComposerInput, type ComposerInputHandle } from './ComposerInput';

const mounted: Array<{ root: Root; host: HTMLElement }> = [];

afterEach(async () => {
    for (const { root, host } of mounted.splice(0)) {
        await act(async () => root.unmount());
        host.remove();
    }
});

/* The editor beside a button that takes the focus the way the button of a file picker does. */
async function mount(text: string) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const input = createRef<ComposerInputHandle>();
    let images: DraftImages = { attachments: [], refs: [] };
    let value = text;

    const draw = (): Promise<void> =>
        act(async () =>
            root.render(
                <ChatHostProvider host={{}}>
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

    return { input: input.current!, picker: host.querySelector('button')!, editable: host.querySelector('.cm-content') as HTMLElement };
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
