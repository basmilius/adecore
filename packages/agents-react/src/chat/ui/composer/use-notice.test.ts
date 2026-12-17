import { describe, expect, test } from 'bun:test';
import type { ChatAttachmentUpload } from '@adecore/agent-contracts';
import i18next from 'i18next';
import { EMPTY_DRAFT } from '../../drafts';
import type { HeldMessage } from '../../returned-messages';
import type { ImagesChange } from './image-field';
import { heldMessageNotice, imagesChangeNotice } from './use-notice';

const t = i18next.getFixedT('en', 'agent-chat');

function held(patch: Partial<HeldMessage>): HeldMessage {
    return { ticket: 1, draft: EMPTY_DRAFT, kind: 'unsent', asked: false, why: 'busy', count: 0, ...patch };
}

describe('what is said about a message that waits beside the box', () => {
    const cases: Array<{ name: string; message: HeldMessage; editing: boolean; text: string; restorable: boolean }> = [
        {
            name: 'a refused send that came back to a box in the middle of something',
            message: held({}),
            editing: false,
            text: 'Not sent. Your message waits here until you put it back.',
            restorable: true
        },
        {
            name: 'a message from the queue that came back to a box in the middle of something',
            message: held({ kind: 'taken' }),
            editing: false,
            text: 'This message waits here until you put it back.',
            restorable: true
        },
        {
            name: 'a send whose answer never came, which is never called unsent',
            message: held({ kind: 'maybe-sent', why: 'unsure' }),
            editing: false,
            text: 'The answer never came, so this message may have been sent. Check the conversation before you put it back.',
            restorable: true
        },
        {
            name: 'a message taken out of the queue whose answer never came',
            message: held({ kind: 'maybe-queued', why: 'unsure' }),
            editing: false,
            text: 'The answer never came, so this message may still be in the queue. Check the queue before you put it back.',
            restorable: true
        },
        {
            name: 'one of those a person asked for that does not fit',
            message: held({ kind: 'maybe-sent', why: 'full', asked: true, count: 1 }),
            editing: false,
            text: 'Take 1 file out first to put the message back',
            restorable: true
        },
        {
            name: 'a refused send whose files do not fit',
            message: held({ why: 'full', count: 2 }),
            editing: false,
            text: 'Not sent. Its files do not fit beside the ones added since.',
            restorable: true
        },
        {
            name: 'a message from the queue whose files do not fit',
            message: held({ kind: 'taken', why: 'full', count: 1 }),
            editing: false,
            text: 'This message waits here: its files do not fit beside the ones in the box.',
            restorable: true
        },
        {
            name: 'one a person asked for that still does not fit',
            message: held({ why: 'full', asked: true, count: 2 }),
            editing: false,
            text: 'Take 2 files out first to put the message back',
            restorable: true
        },
        {
            name: 'any of them while a queued message is open, which nothing is put back into',
            message: held({ why: 'full', asked: true, count: 2 }),
            editing: true,
            text: 'A message waits here until you are done with the queued one.',
            restorable: false
        }
    ];

    for (const entry of cases) {
        test(entry.name, () => {
            expect(heldMessageNotice(entry.message, entry.editing, t)).toEqual({ text: entry.text, restorable: entry.restorable });
        });
    }
});

describe('what is said about a step that took files or pills out of the draft', () => {
    const png: ChatAttachmentUpload = { name: 'a.png', mime: 'image/png', data: 'AAAA' };
    const pdf: ChatAttachmentUpload = { name: 'spec.pdf', mime: 'application/pdf', data: 'AAAA' };
    const image = { upload: png, kind: 'image' as const, n: 2 };
    const file = { upload: pdf, kind: 'file' as const, n: 1 };

    const cases: Array<{ name: string; change: ImagesChange; text: string | null; undoable?: boolean }> = [
        { name: 'nothing', change: { removed: [], stillNamed: [], by: 'edit' }, text: null },
        { name: 'a picture deleted from the text', change: { removed: [{ ...image, places: 1 }], stillNamed: [], by: 'edit' }, text: 'Removed image 2' },
        { name: 'a file deleted from the text', change: { removed: [{ ...file, places: 1 }], stillNamed: [], by: 'edit' }, text: 'Removed file 1' },
        {
            name: 'a picture taken out by its cross with two places',
            change: { removed: [{ ...image, places: 2 }], stillNamed: [], by: 'file' },
            text: 'Removed image 2 and its 2 places in the text'
        },
        {
            name: 'a file taken out by its cross with one place',
            change: { removed: [{ ...file, places: 1 }], stillNamed: [], by: 'file' },
            text: 'Removed file 1 and its place in the text'
        },
        {
            name: 'a file nothing named taken out by its cross',
            change: { removed: [{ ...file, places: 0 }], stillNamed: [], by: 'file' },
            text: 'Removed file 1'
        },
        {
            name: 'two pictures at once',
            change: {
                removed: [
                    { ...image, places: 1 },
                    { ...image, n: 1, places: 1 }
                ],
                stillNamed: [],
                by: 'edit'
            },
            text: 'Removed 2 images'
        },
        {
            name: 'a picture and a file at once, which are files together',
            change: {
                removed: [
                    { ...image, places: 1 },
                    { ...file, places: 1 }
                ],
                stillNamed: [],
                by: 'edit'
            },
            text: 'Removed 2 files'
        },
        {
            name: 'a picture that lost one of its places',
            change: { removed: [], stillNamed: [{ ...image, left: 2 }], by: 'edit' },
            text: 'Image 2 is still named 2 times in the text',
            undoable: false
        },
        {
            name: 'a file that lost one of its places',
            change: { removed: [], stillNamed: [{ ...file, left: 1 }], by: 'edit' },
            text: 'File 1 is still named once in the text',
            undoable: false
        }
    ];

    for (const entry of cases) {
        test(entry.name, () => {
            expect(imagesChangeNotice(entry.change, t)).toEqual(entry.text === null ? null : { text: entry.text, undoable: entry.undoable ?? true });
        });
    }
});
