import type { ChatThreadInfo, ChatThreadItem } from '../../../chat-sink';
import { useChatRow } from '../../../state/chats';
import { continuableTurn } from '../../logic/continue-after-stop';

function canContinue(info: ChatThreadInfo): boolean {
    return (
        info.activeTurnId === null &&
        info.status !== 'needs-you' &&
        (info.queue ?? []).length === 0 &&
        info.limit === undefined &&
        info.goal?.status !== 'paused'
    );
}

export function useContinuableTurn(chatId: string, info: ChatThreadInfo): string | null {
    const eligible = canContinue(info);

    return useChatRow(chatId, (row) => {
        if (!eligible || row === undefined) {
            return null;
        }

        const items = row.order.map((id) => row.structure[id]).filter((item): item is ChatThreadItem => item !== undefined);

        return continuableTurn(info, items);
    });
}
