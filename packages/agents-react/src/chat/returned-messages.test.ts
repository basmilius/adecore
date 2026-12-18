import { afterEach, describe, expect, test } from 'bun:test';
import { EMPTY_DRAFT, type ChatDraft } from './drafts';
import {
    askForReturned,
    forgetReturnedMessages,
    heldMessages,
    holdReturned,
    mayHaveArrived,
    openTickets,
    returnMessage,
    settleReturned,
    subscribeHeldMessages,
    takeReturnedMessages
} from './returned-messages';

const KEY = 'scope/chat';

function message(text: string): ChatDraft {
    return { ...EMPTY_DRAFT, text };
}

/* A composer that writes down what it is offered and does nothing with it. */
function watching(key = KEY) {
    const offered: Array<{ ticket: number; text: string; kind: string; asked: boolean }> = [];
    const stop = takeReturnedMessages(key, (ticket, back, kind, asked) => void offered.push({ ticket, text: back.text, kind, asked }));

    return { offered, texts: () => offered.map((offer) => offer.text), stop };
}

afterEach(() => {
    forgetReturnedMessages(KEY);
    forgetReturnedMessages('scope/other');
});

describe('a message on its way back to a chat', () => {
    test('goes to the composer on screen at once, and only the one of that chat', () => {
        const composer = watching();
        const other = watching('scope/other');

        returnMessage(KEY, message('first'));
        expect(composer.texts()).toEqual(['first']);
        expect(other.texts()).toEqual([]);
        composer.stop();
        other.stop();
    });

    test('waits for the next composer when none is on screen, in the order it came back', () => {
        returnMessage(KEY, message('first'));
        returnMessage(KEY, message('second'));
        const composer = watching();

        expect(composer.texts()).toEqual(['first', 'second']);
        composer.stop();
    });

    test('is offered to the next composer too when the one it reached left without settling it', () => {
        returnMessage(KEY, message('never drawn'));
        watching().stop();
        const next = watching();

        expect(next.texts()).toEqual(['never drawn']);
        next.stop();
    });

    test('is on its way no longer once a composer settled it in its draft', () => {
        const composer = watching();
        returnMessage(KEY, message('joined'));
        settleReturned(KEY, composer.offered[0]!.ticket);
        composer.stop();
        const next = watching();

        expect(next.texts()).toEqual([]);
        expect(openTickets(KEY)).toEqual([]);
        next.stop();
    });

    test('keeps saying what it is: a send that was not taken, or a message that left the queue', () => {
        returnMessage(KEY, message('refused'));
        returnMessage(KEY, message('from the queue'), 'taken');
        const composer = watching();

        expect(composer.offered.map((offer) => `${offer.text}: ${offer.kind}`)).toEqual(['refused: unsent', 'from the queue: taken']);
        composer.stop();
    });

    test('keeps saying whether a person asked for it in the box', () => {
        returnMessage(KEY, message('by itself'), 'taken');
        returnMessage(KEY, message('asked for'), 'taken', true);
        const composer = watching();

        expect(composer.offered.map((offer) => [offer.text, offer.asked])).toEqual([
            ['by itself', false],
            ['asked for', true]
        ]);
        composer.stop();
    });

    test('is kept once, however often it is handed back', () => {
        const same = message('once');
        returnMessage(KEY, same);
        returnMessage(KEY, same);
        const composer = watching();

        expect(composer.texts()).toEqual(['once']);
        composer.stop();
    });

    test('comes back again once it was settled, sent again and not taken again', () => {
        const same = message('twice');
        const composer = watching();
        returnMessage(KEY, same);
        settleReturned(KEY, composer.offered[0]!.ticket);
        returnMessage(KEY, same);

        expect(composer.texts()).toEqual(['twice', 'twice']);
        expect(composer.offered[1]!.ticket).not.toBe(composer.offered[0]!.ticket);
        composer.stop();
    });

    test('a composer that left no longer takes what comes back', () => {
        const gone = watching();
        gone.stop();
        returnMessage(KEY, message('late'));
        expect(gone.texts()).toEqual([]);

        const next = watching();
        expect(next.texts()).toEqual(['late']);
        next.stop();
    });

    test('an empty draft is nothing to hand back', () => {
        const composer = watching();
        returnMessage(KEY, EMPTY_DRAFT, 'taken');
        returnMessage(KEY, message('  \n'), 'taken');

        expect(composer.offered).toEqual([]);
        expect(openTickets(KEY)).toEqual([]);
        composer.stop();
    });
});

describe('a message that waits beside the box', () => {
    test('waits with the chat, with why, also after the composer that held it left', () => {
        const composer = watching();
        returnMessage(KEY, message('busy box'));
        returnMessage(KEY, message('no room'), 'taken');
        holdReturned(KEY, composer.offered[0]!.ticket, 'busy');
        holdReturned(KEY, composer.offered[1]!.ticket, 'full', 2);
        composer.stop();

        expect(heldMessages(KEY).map((held) => [held.draft.text, held.kind, held.why, held.count])).toEqual([
            ['busy box', 'unsent', 'busy', 0],
            ['no room', 'taken', 'full', 2]
        ]);
    });

    test('is not offered to the next composer by itself: it waits for a person', () => {
        const composer = watching();
        returnMessage(KEY, message('waits'));
        holdReturned(KEY, composer.offered[0]!.ticket, 'busy');
        composer.stop();
        const next = watching();

        expect(next.texts()).toEqual([]);
        expect(heldMessages(KEY)).toHaveLength(1);
        next.stop();
    });

    test('is offered again as asked for when a person asks, and waits on until the composer answers', () => {
        const composer = watching();
        returnMessage(KEY, message('waits'));
        const first = composer.offered[0]!.ticket;
        holdReturned(KEY, first, 'full', 1);
        askForReturned(KEY, heldMessages(KEY)[0]!.ticket);

        expect(composer.offered.map((offer) => [offer.text, offer.asked])).toEqual([
            ['waits', false],
            ['waits', true]
        ]);

        const again = composer.offered[1]!.ticket;
        expect(again).not.toBe(first);
        expect(heldMessages(KEY).map((held) => [held.ticket, held.asked, held.why])).toEqual([[again, true, 'full']]);

        // The answer to the offer before it says nothing about this one.
        settleReturned(KEY, first);
        expect(heldMessages(KEY)).toHaveLength(1);

        settleReturned(KEY, again);
        expect(heldMessages(KEY)).toEqual([]);
        composer.stop();
    });

    test('asking for one that is gone offers nothing', () => {
        const composer = watching();
        returnMessage(KEY, message('gone'));
        const ticket = composer.offered[0]!.ticket;
        holdReturned(KEY, ticket, 'busy');
        settleReturned(KEY, ticket);
        askForReturned(KEY, ticket);

        expect(composer.texts()).toEqual(['gone']);
        composer.stop();
    });

    test('tells whoever reads the list when it changes, and hands out the same list until then', () => {
        const composer = watching();
        let told = 0;
        const stop = subscribeHeldMessages(KEY, () => (told += 1));
        const empty = heldMessages(KEY);

        returnMessage(KEY, message('waits'));
        expect(told).toBe(0);
        expect(heldMessages(KEY)).toBe(empty);

        const ticket = composer.offered[0]!.ticket;
        holdReturned(KEY, ticket, 'busy');
        const list = heldMessages(KEY);
        expect(told).toBe(1);

        holdReturned(KEY, ticket, 'busy');
        returnMessage(KEY, message('another, not looked at yet'));
        expect(told).toBe(1);
        expect(heldMessages(KEY)).toBe(list);

        settleReturned(KEY, ticket);
        expect(told).toBe(2);
        stop();
        composer.stop();
    });
});

describe('a message nobody knows the fate of', () => {
    test('is offered as what it is, and waits beside the box under that reason until a person asks', () => {
        const composer = watching();
        returnMessage(KEY, message('lost answer'), 'maybe-sent');
        const [offer] = composer.offered;

        expect(offer).toMatchObject({ text: 'lost answer', kind: 'maybe-sent', asked: false });
        holdReturned(KEY, offer!.ticket, 'unsure');
        expect(heldMessages(KEY).map((held) => [held.draft.text, held.kind, held.why, held.asked])).toEqual([['lost answer', 'maybe-sent', 'unsure', false]]);

        askForReturned(KEY, heldMessages(KEY)[0]!.ticket);
        expect(composer.offered.at(-1)).toMatchObject({ text: 'lost answer', kind: 'maybe-sent', asked: true });
        composer.stop();
    });

    test('only the two kinds without an answer may have arrived', () => {
        expect(mayHaveArrived('maybe-sent')).toBe(true);
        expect(mayHaveArrived('maybe-queued')).toBe(true);
        expect(mayHaveArrived('unsent')).toBe(false);
        expect(mayHaveArrived('taken')).toBe(false);
    });
});
