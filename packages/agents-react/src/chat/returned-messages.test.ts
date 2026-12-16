import { afterEach, describe, expect, test } from 'bun:test';
import { EMPTY_DRAFT, type ChatDraft } from './drafts';
import { forgetReturnedMessages, returnMessage, takeReturnedMessages } from './returned-messages';

const KEY = 'scope/chat';
const message = (text: string): ChatDraft => ({ ...EMPTY_DRAFT, text });

afterEach(() => forgetReturnedMessages(KEY));

describe('a message on its way back to a chat', () => {
    test('goes to the composer on screen at once, and only the one of that chat', () => {
        const taken: string[] = [];
        const stop = takeReturnedMessages(KEY, (back) => taken.push(back.text));
        const other = takeReturnedMessages('scope/other', () => taken.push('wrong'));

        returnMessage(KEY, message('first'));
        expect(taken).toEqual(['first']);
        stop();
        other();
    });

    test('waits for the next composer when none is on screen, in the order it came back', () => {
        returnMessage(KEY, message('first'));
        returnMessage(KEY, message('second'));
        const taken: string[] = [];
        const stop = takeReturnedMessages(KEY, (back) => taken.push(back.text));

        expect(taken).toEqual(['first', 'second']);
        stop();

        // Handed over once: a third composer finds nothing left.
        takeReturnedMessages(KEY, (back) => taken.push(back.text))();
        expect(taken).toEqual(['first', 'second']);
    });

    test('keeps saying what it is: a send that was not taken, or a message that left the queue', () => {
        returnMessage(KEY, message('refused'));
        returnMessage(KEY, message('from the queue'), 'taken');
        const taken: string[] = [];

        takeReturnedMessages(KEY, (back, kind) => taken.push(`${back.text}: ${kind}`))();
        expect(taken).toEqual(['refused: unsent', 'from the queue: taken']);
    });

    test('keeps saying whether a person asked for it in the box', () => {
        returnMessage(KEY, message('by itself'), 'taken');
        returnMessage(KEY, message('asked for'), 'taken', true);
        const taken: Array<[string, boolean]> = [];

        takeReturnedMessages(KEY, (back, _kind, asked) => taken.push([back.text, asked]))();
        expect(taken).toEqual([
            ['by itself', false],
            ['asked for', true]
        ]);
    });

    test('is kept once, however often it is handed back', () => {
        const same = message('once');
        returnMessage(KEY, same);
        returnMessage(KEY, same);
        const taken: string[] = [];

        takeReturnedMessages(KEY, (back) => taken.push(back.text))();
        expect(taken).toEqual(['once']);
    });

    test('a composer that left no longer takes what comes back', () => {
        const taken: string[] = [];
        takeReturnedMessages(KEY, (back) => taken.push(back.text))();
        returnMessage(KEY, message('late'));
        expect(taken).toEqual([]);

        takeReturnedMessages(KEY, (back) => taken.push(back.text))();
        expect(taken).toEqual(['late']);
    });
});
