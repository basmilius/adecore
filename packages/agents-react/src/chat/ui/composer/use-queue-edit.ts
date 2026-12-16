import type { ChatAttachmentUpload, ChatQueuedMessage } from '@adecore/agent-contracts';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatSendExtras } from '../../../chat-client';
import { useChatHost } from '../../../host/host';
import { useHostCanEditQueued } from '../../../host/host-hooks';
import { useChatScope } from '../../../scope';
import { errorMessage } from '../../../transport';
import { useChatActions } from '../../actions';
import { fromWire } from '../../image-refs';
import { returnMessage } from '../../returned-messages';
import type { ComposerDraft } from './use-composer-draft';
import { useQueuedFiles } from './use-take-back';

interface QueueEditInput {
    chatId: string;
    draft: ComposerDraft;
    onStarted(): void;
}

/*
 * Edits a queued message in the composer while it keeps its place in the queue, so it goes out in its
 * turn with the new text. Null where the chat's machine cannot change a queued message; Edit then takes
 * the message back into the draft instead.
 */
export function useQueueEdit({ chatId, draft: { editing, queuedStamp, openQueued, closeQueued }, onStarted }: QueueEditInput) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const scope = useChatScope();
    const actions = useChatActions();
    const editQueued = actions.editQueued;
    const can = useHostCanEditQueued(scope.id, chatId) && editQueued !== undefined;
    const readFiles = useQueuedFiles(chatId);
    const [starting, setStarting] = useState(false);

    // A machine that stops changing queued messages while one is open leaves nothing to save it with. The edit ends as
    // Escape ends it, so the box is the chat's draft again and a message that waited for the edit can be put back.
    useEffect(() => {
        if (!can && editing !== null) {
            closeQueued('cancel');
        }
    }, [can, editing, closeQueued]);

    if (!can || editQueued === undefined) {
        return null;
    }

    const start = async (message: ChatQueuedMessage): Promise<void> => {
        if (starting) {
            return;
        }

        setStarting(true);
        // The files take a while. The message opens only in the box as it is now, not over an edit that began since.
        const stamp = queuedStamp();

        try {
            let uploads: ChatAttachmentUpload[];

            try {
                uploads = await readFiles(message);
            } catch (e) {
                host.notify({ kind: 'error', title: t('composer.queue.editFailed'), description: errorMessage(e) });

                return;
            }

            // Another draft in the box: a file still being read for the one before does not land in this message.
            const opened = openQueued(
                message.id,
                {
                    ...fromWire(message.text, uploads),
                    mentions: message.mentions ?? [],
                    skills: message.skills ?? [],
                    chats: message.chats ?? [],
                    attachments: uploads,
                    quote: '',
                    quoteSource: null,
                    references: message.references ?? []
                },
                stamp
            );

            if (opened) {
                onStarted();
            }
        } finally {
            setStarting(false);
        }
    };

    const cancel = (): boolean => {
        if (editing === null) {
            return false;
        }

        closeQueued('cancel');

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

        closeQueued('save');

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
