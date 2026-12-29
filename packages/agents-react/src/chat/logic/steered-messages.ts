import { steeredItemId } from '@adecore/agent-contracts';
import type { ChatThreadInfo } from '../../chat-sink';
import type { TimelineRow } from '../../host/timeline-row';

/*
 * The messages a person sent into the running turn that the agent does not have yet, as rows for the end of the thread
 * in the order they go out. Each has the id its item gets once the agent has it, so the row stays the same one, and is
 * left out where `items` already holds that item.
 */
export function steeredRows(queue: ChatThreadInfo['queue'], items: Readonly<Record<string, unknown>> | undefined): TimelineRow[] {
    return (queue ?? []).flatMap((message): TimelineRow[] => {
        const id = steeredItemId(message.id);

        if (message.steering !== true || (items !== undefined && Object.hasOwn(items, id))) {
            return [];
        }

        const { text, createdAt, mentions, skills, chats, attachments, references, quoteSource, uiChoice } = message;

        return [
            {
                kind: 'user',
                id,
                item: { id, kind: 'user', turnId: null, text, createdAt, mentions, skills, chats, attachments, references, quoteSource, uiChoice },
                delivery: { messageId: message.id, state: message.undelivered ?? 'waiting' }
            }
        ];
    });
}
