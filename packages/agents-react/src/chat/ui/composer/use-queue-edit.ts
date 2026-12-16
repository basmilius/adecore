import type { ChatAttachmentUpload, ChatQueuedMessage } from '@adecore/agent-contracts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatSendExtras } from '../../../chat-client';
import { useChatHost } from '../../../host/host';
import { useHostCanEditQueued } from '../../../host/host-hooks';
import { useChatScope } from '../../../scope';
import { errorMessage } from '../../../transport';
import { useChatActions } from '../../actions';
import type { ChatDraft } from '../../drafts';
import { fromWire } from '../../image-refs';
import { returnMessage } from '../../returned-messages';
import type { ComposerDraft } from './use-composer-draft';
import { useQueuedFiles } from './use-take-back';

interface QueueEditInput {
    chatId: string;
    draft: ComposerDraft;
    onStarted(): void;
}

interface Editing {
    messageId: string;
    // What the composer held before, which it holds again once the edit is saved or cancelled.
    before: ChatDraft;
}

/*
 * Edits a queued message in the composer while it keeps its place in the queue, so it goes out in its
 * turn with the new text. Null where the chat's machine cannot change a queued message; Edit then takes
 * the message back into the draft instead.
 */
export function useQueueEdit({ chatId, draft: { latest, replace, noteBusy }, onStarted }: QueueEditInput) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const scope = useChatScope();
    const actions = useChatActions();
    const editQueued = actions.editQueued;
    const can = useHostCanEditQueued(scope.id, chatId);
    const readFiles = useQueuedFiles(chatId);
    const [editing, setEditingState] = useState<Editing | null>(null);

    /* Opens or closes the edit, and says so where a message that comes back reads it: the box is the queued message meanwhile. */
    const setEditing = (next: Editing | null): void => {
        noteBusy({ editsQueued: next !== null });
        setEditingState(next);
    };
    const [starting, setStarting] = useState(false);

    if (!can || editQueued === undefined) {
        return null;
    }

    const start = async (message: ChatQueuedMessage): Promise<void> => {
        if (starting) {
            return;
        }

        setStarting(true);

        try {
            let uploads: ChatAttachmentUpload[];

            try {
                uploads = await readFiles(message);
            } catch (e) {
                host.notify({ kind: 'error', title: t('composer.queue.editFailed'), description: errorMessage(e) });

                return;
            }

            // Going from one queued message to another keeps what the composer held before the first.
            setEditing({ messageId: message.id, before: editing?.before ?? latest.current });
            // Another draft in the box: a file still being read for the one before does not land in this message.
            replace({
                ...fromWire(message.text, uploads),
                mentions: message.mentions ?? [],
                skills: message.skills ?? [],
                chats: message.chats ?? [],
                attachments: uploads,
                quote: '',
                quoteSource: null,
                references: message.references ?? []
            });
            onStarted();
        } finally {
            setStarting(false);
        }
    };

    const cancel = (): boolean => {
        if (editing === null) {
            return false;
        }

        replace(editing.before);
        setEditing(null);

        return true;
    };

    /* The composer clears itself on a send, so what it held before comes back once the machine answered. */
    const save = async (text: string, extras: ChatSendExtras): Promise<void> => {
        if (editing === null) {
            return;
        }

        const { messageId, before } = editing;

        const edit = {
            text,
            mentions: extras.mentions ?? [],
            skills: extras.skills ?? [],
            chats: extras.chats ?? [],
            attachments: extras.attachments ?? [],
            references: extras.references ?? []
        };

        const key = scope.keyOf(chatId);

        // What the composer held before comes back above what was typed while the save was on its way. It goes through the
        // chat like any message that comes back: the answer may come after this composer is gone, and it waits beside a
        // box that is in the middle of something or has no room for its files.
        const restore = (): void => returnMessage(key, before, 'taken');

        // The new text stays when it could not be saved, above what the composer held before, with its pills on its own files.
        const keep = (): void => {
            restore();
            returnMessage(key, { ...edit, ...fromWire(edit.text, edit.attachments), quote: '', quoteSource: null }, 'taken');
        };

        setEditing(null);

        try {
            const saved = await editQueued(chatId, messageId, edit);

            if (saved === null) {
                host.notify({ kind: 'error', title: t('composer.queue.alreadySent') });
                keep();

                return;
            }

            restore();
        } catch (e) {
            host.notify({ kind: 'error', title: t('composer.queue.editFailed'), description: errorMessage(e) });
            keep();
        }
    };

    return { editingId: editing?.messageId ?? null, starting, start, cancel, save };
}
