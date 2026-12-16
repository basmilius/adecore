import { describe, expect, it } from 'bun:test';
import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import { draftFiles, draftPills, imageNumbers, placeholderOf, toWire, uploadKey, type ImageRef } from './image-refs';

describe('the files a draft names', () => {
    it('are read once for a long line of code and pills, however often a key asks for them', () => {
        const uploads: ChatAttachmentUpload[] = Array.from({ length: 8 }, (_, i) => ({ name: `shot-${i}.png`, mime: 'image/png', data: 'AAAA' }));
        const refs: ImageRef[] = [];
        let text = '';

        // One line of 4,000 pills between code spans, as a paste of a long log with pictures named all through it.
        for (let i = 0; i < 4000; i++) {
            const upload = uploads[i % uploads.length]!;
            const placeholder = placeholderOf(upload);

            text += '`code` ';
            refs.push({ from: text.length, to: text.length + placeholder.length, key: uploadKey(upload) });
            text += `${placeholder} `;
        }

        const start = performance.now();
        let pills = 0;

        // What one key asks: the editor for its pills, the strip for its files, the history for its numbers, the send for its text.
        for (let asked = 0; asked < 200; asked++) {
            pills += draftPills(text, refs, uploads).length;
            draftFiles(text, refs, uploads);
            imageNumbers(text, refs, uploads);
        }

        const wire = toWire({ text, attachments: uploads, imageRefs: refs });

        // Reading the draft anew for each of these took about 2 ms a time here, 1.2 s in all; one reading and its copies stay far under this bound.
        expect(performance.now() - start).toBeLessThan(150);
        expect(pills).toBe(200 * 4000);
        expect(wire.text.startsWith('`code` [Image #1] `code` [Image #2] ')).toBe(true);
    });
});
