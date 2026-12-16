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
export function useQueueEdit({ chatId, draft: { latest, replace, giveBack }, onStarted }: QueueEditInput) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const scope = useChatScope();
    const actions = useChatActions();
    const editQueued = actions.editQueued;
    const can = useHostCanEditQueued(scope.id, chatId);
    const readFiles = useQueuedFiles(chatId);
    const [editing, setEditing] = useState<Editing | null>(null);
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

        // What the composer held before comes back above what was typed while the save was on its way. Like any message
        // that comes back, it waits beside the box when its files do not fit rather than lose some of them.
        const restore = (): void => giveBack(before, 'taken');

        // The new text stays when it could not be saved, above what the composer held before, with its pills on its own files.
        const keep = (): void => {
            restore();
            giveBack({ ...edit, ...fromWire(edit.text, edit.attachments), quote: '', quoteSource: null }, 'taken');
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
