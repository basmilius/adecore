import { describe, expect, test } from 'bun:test';
import i18next from 'i18next';
import { EMPTY_DRAFT } from '../../drafts';
import type { HeldMessage } from '../../returned-messages';
import { heldMessageNotice } from './use-notice';

const t = i18next.getFixedT('en', 'agent-chat');
const held = (patch: Partial<HeldMessage>): HeldMessage => ({ ticket: 1, draft: EMPTY_DRAFT, kind: 'unsent', asked: false, why: 'busy', count: 0, ...patch });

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
