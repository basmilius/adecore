import { createComposerRegistry } from './composer-registry';
import { isEmptyDraft, type ChatDraft } from './drafts';

/*
 * Messages on their way back to a chat's box: one the host did not take, or one that left the queue.
 * From the moment it comes back until it is in a draft, a message is kept here and nowhere else,
 * outside any composer: the answer to a send can come after the composer that sent it is gone, and a
 * composer can leave before it drew what it did with one. That goes for a message that waits beside
 * the box too, with why it waits, so the next composer shows it as the last one did. Keyed with the
 * scope's `keyOf`. Nothing here is stored: a message that was not taken does not outlive the page any
 * more than the send itself did.
 */
export type ReturnedKind = 'unsent' | 'taken' | 'maybe-sent' | 'maybe-queued';

/*
 * A message whose request went out without an answer coming back: a send that may have arrived
 * (`maybe-sent`), or one taken out of the queue or saved there that may still be in it
 * (`maybe-queued`). It is kept, since it may be the only copy, and it never joins the box by itself,
 * where the next Enter would send it a second time.
 */
export function mayHaveArrived(kind: ReturnedKind): boolean {
    return kind === 'maybe-sent' || kind === 'maybe-queued';
}

/* A message that came back and waits beside the box, whole, until a person puts it back. */
export interface HeldMessage {
    /* Names this offer of it to the composer; asking for it again makes a new one. */
    ticket: number;
    draft: ChatDraft;
    /* A send the host did not take, a message taken out of the queue, or one of either whose answer never came. */
    kind: ReturnedKind;
    /* A person asked for it in the box, and it waits all the same. */
    asked: boolean;
    /* Why it waits: the box was in the middle of something when it came back, its files do not fit, or nobody knows whether it arrived. */
    why: 'busy' | 'full' | 'unsure';
    /* How many of its files stand in the way, for one that does not fit. */
    count: number;
}

interface Returned {
    ticket: number;
    message: ChatDraft;
    kind: ReturnedKind;
    asked: boolean;
    /* Null until a composer said what it did with it. */
    waits: { why: HeldMessage['why']; count: number } | null;
}

/* Answers one offer of a message: by putting it in its draft and settling it, or by holding it. */
type Taker = (ticket: number, message: ChatDraft, kind: ReturnedKind, asked: boolean) => void;

const NONE: readonly HeldMessage[] = [];
const takers = createComposerRegistry<Taker>();
const returned = new Map<string, Returned[]>();
const held = new Map<string, readonly HeldMessage[]>();
const listeners = new Map<string, Set<() => void>>();
let tickets = 0;

function update(key: string, next: Returned[]): void {
    if (next.length === 0) {
        returned.delete(key);
    } else {
        returned.set(key, next);
    }

    const before = held.get(key) ?? NONE;

    const waiting = next.flatMap((entry) =>
        entry.waits === null ? [] : [{ ticket: entry.ticket, draft: entry.message, kind: entry.kind, asked: entry.asked, ...entry.waits }]
    );

    const same =
        waiting.length === before.length &&
        waiting.every((entry, index) => {
            const was = before[index]!;

            return entry.ticket === was.ticket && entry.asked === was.asked && entry.why === was.why && entry.count === was.count;
        });

    // Whoever reads the list gets the same one until a message in it changes.
    if (same) {
        return;
    }

    if (waiting.length === 0) {
        held.delete(key);
    } else {
        held.set(key, waiting);
    }

    for (const listener of [...(listeners.get(key) ?? [])]) {
        listener();
    }
}

/*
 * A composer on screen takes what comes back for its chat, starting with what came back while none
 * was there or while the last one left before it settled it. A message that already waits beside the
 * box is not offered again: it waits for a person.
 */
export function takeReturnedMessages(key: string, take: Taker): () => void {
    const stop = takers.register(key, take);

    for (const entry of returned.get(key) ?? []) {
        if (entry.waits === null) {
            take(entry.ticket, entry.message, entry.kind, entry.asked);
        }
    }

    return stop;
}

/*
 * Hands a message back to the chat it was written in: to its composer when one is on screen, and else
 * to the next one that is. `unsent` is a send the host did not take, `taken` a message that left the
 * queue, and `maybe-sent` and `maybe-queued` are those two without an answer (`mayHaveArrived`), which
 * wait beside the box until a person asks for them. `asked` says a person asked for it in the box just now, such as by taking it out of the
 * queue; a message that comes back by itself waits beside a box that is in the middle of something.
 * An empty draft is nothing to hand back.
 */
export function returnMessage(key: string, message: ChatDraft, kind: ReturnedKind = 'unsent', asked = false): void {
    const entries = returned.get(key) ?? [];

    if (isEmptyDraft(message) || entries.some((entry) => entry.message === message)) {
        return;
    }

    tickets += 1;
    const ticket = tickets;
    update(key, [...entries, { ticket, message, kind, asked, waits: null }]);
    takers.latest(key)?.(ticket, message, kind, asked);
}

/* A person asks for a message that waits beside the box: it is offered to the composer once more, and waits on until that answers. */
export function askForReturned(key: string, ticket: number): void {
    const entries = returned.get(key) ?? [];
    const entry = entries.find((candidate) => candidate.ticket === ticket);

    if (entry === undefined) {
        return;
    }

    tickets += 1;
    const again = { ...entry, ticket: tickets, asked: true };
    update(
        key,
        entries.map((candidate) => (candidate === entry ? again : candidate))
    );
    takers.latest(key)?.(again.ticket, again.message, again.kind, true);
}

/* The composer's answer to an offer it does not take: the message waits beside the box, and this is why. */
export function holdReturned(key: string, ticket: number, why: HeldMessage['why'], count = 0): void {
    const entries = returned.get(key) ?? [];
    const entry = entries.find((candidate) => candidate.ticket === ticket);

    if (entry === undefined || (entry.waits?.why === why && entry.waits.count === count)) {
        return;
    }

    update(
        key,
        entries.map((candidate) => (candidate === entry ? { ...entry, waits: { why, count } } : candidate))
    );
}

/* The composer's answer to an offer it took: the message is in its draft, so it is on its way no longer. */
export function settleReturned(key: string, ticket: number): void {
    const entries = returned.get(key) ?? [];

    if (entries.some((entry) => entry.ticket === ticket)) {
        update(
            key,
            entries.filter((entry) => entry.ticket !== ticket)
        );
    }
}

/* The offers of a chat that no composer settled yet, for one that keeps count of what it answered. */
export function openTickets(key: string): number[] {
    return (returned.get(key) ?? []).map((entry) => entry.ticket);
}

/* The messages that wait beside a chat's box, oldest first. The same list until one of them changes. */
export function heldMessages(key: string): readonly HeldMessage[] {
    return held.get(key) ?? NONE;
}

export function subscribeHeldMessages(key: string, listener: () => void): () => void {
    const own = listeners.get(key) ?? new Set();
    listeners.set(key, own);
    own.add(listener);

    return () => {
        own.delete(listener);

        if (own.size === 0 && listeners.get(key) === own) {
            listeners.delete(key);
        }
    };
}

/* Forgets what is on its way back to a chat, for a test that starts clean. */
export function forgetReturnedMessages(key: string): void {
    update(key, []);
}
