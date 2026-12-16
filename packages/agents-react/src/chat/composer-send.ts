import { errorCode } from '../transport';

/* `alternate` sends with the delivery a running turn does not get by default; `and-new` also opens a new chat once it went. */
export type ComposerSend = 'default' | 'alternate' | 'and-new';

/*
 * A command outside the composer, such as a menu row, sends what a composer on screen holds the way its
 * keys do. Keyed with the scope's `keyOf`, the way the app's shortcuts name the chat that has the focus.
 */
const senders = new Map<string, (how: ComposerSend) => void>();

export function registerComposerSender(key: string, send: (how: ComposerSend) => void): () => void {
    senders.set(key, send);

    return () => {
        if (senders.get(key) === send) {
            senders.delete(key);
        }
    };
}

/* False when that chat has no composer on screen. An empty or unsendable draft sends nothing, as with the keys. */
export function sendFromComposer(key: string, how: ComposerSend = 'default'): boolean {
    const send = senders.get(key);

    if (send === undefined) {
        return false;
    }

    send(how);

    return true;
}

/*
 * What became of a message handed to the host. `sent`: the host took it. `refused`: the host said no,
 * or the message never left, so it did not arrive. `uncertain`: the request went out and no answer
 * came back, so the message may have arrived all the same. The last is never treated as a refusal:
 * the message is neither put back in the box as if nothing happened nor sent again by itself.
 */
export type ChatSendOutcome = 'sent' | 'refused' | 'uncertain';

/* What a send may answer with: the outcome, or the older `true` for taken and `false` for refused. Nothing counts as taken. */
export type ChatSendAnswer = void | boolean | ChatSendOutcome;

export function sendOutcome(answer: ChatSendAnswer): ChatSendOutcome {
    if (answer === false) {
        return 'refused';
    }

    return answer === 'refused' || answer === 'uncertain' ? answer : 'sent';
}

/*
 * Codes that say the request went out and no answer was read: the link dropped, the transport stopped
 * waiting, or the answer that came could not be read. The host may have acted on it all the same.
 */
const UNANSWERED = new Set(['disconnected', 'timeout', 'bad-reply']);

/*
 * The outcome of a request that failed, read from the code every transport puts on a refusal. A link
 * that was down never carried the request, and a host that answers with a code refused it. A request
 * that went out without an answer anyone read, or a failure that says nothing about itself, leaves it
 * open whether the host acted on the request.
 */
export function failedSendOutcome(error: unknown): Exclude<ChatSendOutcome, 'sent'> {
    const code = errorCode(error);

    return code === null || UNANSWERED.has(code) ? 'uncertain' : 'refused';
}
