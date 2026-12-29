import { Button, messageOf } from '@adecore/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../../host/host';
import type { TimelineRow } from '../../../host/timeline-row';
import { errorCode } from '../../../transport';
import { useChatActions } from '../../actions';

type SteeredRow = Extract<TimelineRow, { kind: 'user' }>;

/*
 * How a message stands that the agent does not have yet, in the place and at the height of the actions it gets
 * afterwards, so the thread does not move once the agent takes it.
 */
export function SteeredMessageState({ chatId, delivery }: { chatId: string; delivery: NonNullable<SteeredRow['delivery']> }) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const actions = useChatActions();
    const { messageId, state } = delivery;
    const [busy, setBusy] = useState(false);

    const run = (action: Promise<unknown>, failed: string): void => {
        setBusy(true);

        void action
            .catch((error: unknown) => {
                const gone = errorCode(error) === 'request-not-found';
                host.notify({ kind: 'error', title: gone ? t('composer.queue.alreadySent') : failed, ...(gone ? {} : { description: messageOf(error) }) });
            })
            .finally(() => setBusy(false));
    };

    return (
        <div className="mt-1.5 flex min-h-7 flex-wrap items-center justify-end gap-2 text-xs text-text-muted select-none">
            <span role="status">{t(`rows.user.delivery.${state}`)}</span>
            {state !== 'waiting' && (
                <span className="flex items-center gap-1">
                    <Button
                        size="xs"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => run(actions.sendNow(chatId, messageId), t('composer.queue.sendNowFailed'))}
                    >
                        {t('rows.user.delivery.send')}
                    </Button>
                    <Button size="xs" disabled={busy} onClick={() => run(actions.unqueue(chatId, messageId), t('composer.queue.removeFailed'))}>
                        {t('common.action.remove')}
                    </Button>
                </span>
            )}
        </div>
    );
}
