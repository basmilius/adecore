import type { ChatDraft } from './drafts';

/*
 * The queued message that is open in a chat's box, as it is being changed. It is no draft of the chat:
 * storage keeps the chat's own unsent prompt, which waits under it. So the edit is kept here, outside
 * any composer, and the next composer of the chat goes on with it where the last one left. Keyed with
 * the scope's `keyOf`. Nothing here is stored: after a reload the queued message stands as the machine
 * has it, and the box holds the chat's own draft.
 */
export interface QueuedEdit {
    messageId: string;
    /* The message as the box holds it now. */
    now: ChatDraft;
}

const open = new Map<string, QueuedEdit>();

export function queuedEditOf(key: string): QueuedEdit | undefined {
    return open.get(key);
}

export function openQueuedEdit(key: string, messageId: string, now: ChatDraft): void {
    open.set(key, { messageId, now });
}

/* Follows the edit as it is typed. A change that reports late, for an edit that is closed by now, opens nothing again. */
export function noteQueuedEdit(key: string, messageId: string, now: ChatDraft): void {
    if (open.get(key)?.messageId === messageId) {
        open.set(key, { messageId, now });
    }
}

export function closeQueuedEdit(key: string): void {
    open.delete(key);
}
