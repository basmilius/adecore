import type { ChatSubagentItem } from '@adecore/agent-contracts';
import type { ChatThreadInfo } from '../../../chat-sink';
import { useChatScope } from '../../../scope';
import { useChats } from '../../../state/chats';

/* What this client knows of the chat a task was given to; undefined for a terminal or a node that is gone. */
export function useTaskChild(item: ChatSubagentItem): ChatThreadInfo | undefined {
    const { keyOf } = useChatScope();

    return useChats((s) => (item.childId === undefined ? undefined : s.statusByKey[keyOf(item.childId)]?.info));
}
