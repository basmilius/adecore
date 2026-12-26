import type { ChatAttachmentUpload, ChatQueuedMessage } from '@adecore/agent-contracts';
import { messageOf } from '@adecore/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../../host/host';
import { useChatScope } from '../../../scope';
import { errorCode } from '../../../transport';
import { useChatActions } from '../../actions';
import { readStoredAttachments } from '../../attachments';
import { failedSendOutcome } from '../../composer-send';
import { takeBackIntoDraft, type ChatDraft } from '../../drafts';
import { fromWire } from '../../image-refs';
import { returnMessage } from '../../returned-messages';
import type { ComposerDraft } from './use-composer-draft';

interface TakeBackInput {
    chatId: string;
    draft: ComposerDraft;
    setNotice(notice: string): void;
    onTaken(): void;
}

/* The files of a queued message, read back from the machine, which serves a file only while some message holds it. */
export function useQueuedFiles(chatId: string): (message: ChatQueuedMessage) => Promise<ChatAttachmentUpload[]> {
    const host = useChatHost();
    const scope = useChatScope();

    return (message) => readStoredAttachments((attachment) => host.attachments.read(scope.id, chatId, attachment.id), message.attachments ?? []);
}

/* A queued message as a draft; its labels become pills of its own files again. */
export function queuedDraft(message: ChatQueuedMessage, uploads: ChatAttachmentUpload[]): ChatDraft {
    return {
        ...fromWire(message.text, uploads),
        mentions: message.mentions ?? [],
        skills: message.skills ?? [],
        chats: message.chats ?? [],
        attachments: uploads,
        quote: '',
        quoteSource: null,
        references: message.references ?? []
    };
}

export function useTakeBack({ chatId, draft: { latest }, setNotice, onTaken }: TakeBackInput) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const scope = useChatScope();
    const actions = useChatActions();
    const readFiles = useQueuedFiles(chatId);
    const [takingBack, setTakingBack] = useState<string | null>(null);

    /*
     * The files come back from the machine before the message leaves the queue, since the machine only
     * serves a file some message still holds. The machine's refusal is what says it already went out.
     */
    const takeBack = async (message: ChatQueuedMessage): Promise<void> => {
        if (takingBack !== null) {
            return;
        }

        const failed = (e: unknown): void => {
            host.notify({ kind: 'error', title: t('composer.queue.editFailed'), description: messageOf(e) });
        };

        setTakingBack(message.id);

        try {
            let uploads: ChatAttachmentUpload[];

            try {
                uploads = await readFiles(message);
            } catch (e) {
                failed(e);

                return;
            }

            const taken = queuedDraft(message, uploads);

            // A file that would not fit is refused here, while the message still holds it on the machine.
            const wouldReject = takeBackIntoDraft(latest.current, taken).rejected[0];

            if (wouldReject) {
                setNotice(t('composer.notice.queuedDoesNotFit', { name: wouldReject.name || t('composer.notice.thatFile'), reason: wouldReject.reason }));

                return;
            }

            try {
                await actions.unqueue(chatId, message.id);
            } catch (e) {
                if (errorCode(e) === 'request-not-found') {
                    host.notify({ kind: 'error', title: t('composer.queue.alreadySent') });
                } else if (failedSendOutcome(e) === 'uncertain') {
                    // The request went out and no answer came back, so the machine may have let go of the message and of its
                    // files with it. This copy may be the only one left: it waits beside the box, where a person sees whether
                    // the queue still holds the message before putting it back.
                    returnMessage(scope.keyOf(chatId), taken, 'maybe-queued');
                } else {
                    failed(e);
                }

                return;
            }

            // It left the queue, so from here it must not be lost. It goes through the chat rather than this composer, which
            // may be gone by now, and joins the draft the composer on screen holds: a person asked for it there. Should it
            // no longer fit, it waits beside the box whole.
            returnMessage(scope.keyOf(chatId), taken, 'taken', true);
            onTaken();
        } finally {
            setTakingBack(null);
        }
    };

    return { takingBack, takeBack };
}
