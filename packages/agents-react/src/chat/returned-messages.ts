import type { ChatDraft } from './drafts';

/*
 * Messages on their way back to a chat's box: one the host did not take, or one that waits there
 * because its files do not fit. They are kept here, outside any composer, since the answer to a send
 * can come after the composer that sent it is gone. Keyed with the scope's `keyOf`. Nothing here is
 * stored: a message that was not taken does not outlive the page any more than the send itself did.
 */
export type ReturnedKind = 'unsent' | 'taken';

type Taker = (message: ChatDraft, kind: ReturnedKind, asked: boolean) => void;

const takers = new Map<string, Taker>();
const waiting = new Map<string, Array<{ message: ChatDraft; kind: ReturnedKind; asked: boolean }>>();

/* A composer on screen takes what comes back for its chat, starting with what came back while none was there. */
export function takeReturnedMessages(key: string, take: Taker): () => void {
    takers.set(key, take);
    const held = waiting.get(key) ?? [];
    waiting.delete(key);

    for (const { message, kind, asked } of held) {
        take(message, kind, asked);
    }

    return () => {
        if (takers.get(key) === take) {
            takers.delete(key);
        }
    };
}

/*
 * Hands a message back to the chat it was written in: to its composer when one is on screen, and else
 * to the next one that is. `unsent` is a send the host did not take, `taken` a message that left the
 * queue. `asked` says a person asked for it in the box just now, such as by taking it out of the
 * queue; a message that comes back by itself waits beside a box that is in the middle of something.
 */
export function returnMessage(key: string, message: ChatDraft, kind: ReturnedKind = 'unsent', asked = false): void {
    const take = takers.get(key);

    if (take !== undefined) {
        take(message, kind, asked);

        return;
    }

    const held = waiting.get(key) ?? [];

    if (!held.some((entry) => entry.message === message)) {
        waiting.set(key, [...held, { message, kind, asked }]);
    }
}

/* Forgets what waits for a chat, for a test that starts clean. */
export function forgetReturnedMessages(key: string): void {
    waiting.delete(key);
}
