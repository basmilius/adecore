import { chatActivity } from '@adecore/agent-contracts';
import type { ChatThreadInfo } from '../../chat-sink';

/* What a list of chats sorts by, the most urgent first. */
export type ChatState = 'needs-you' | 'failed' | 'paused' | 'working' | 'finished';

type ChatStateInfo = Parameters<typeof chatActivity>[0] & Pick<ChatThreadInfo, 'failure' | 'limit' | 'resumeAt'>;

/*
 * The one state a chat is in, from its info alone, so every list says the same about it. How the last turn
 * ended comes before work the chat left running beside its turns, such as a dev server.
 */
export function chatStateOf(info: ChatStateInfo): ChatState {
    const activity = chatActivity(info);

    if (activity === 'waiting') {
        return 'needs-you';
    }

    if (activity === 'working') {
        return 'working';
    }

    // An overload nobody tries again is an error like any other, while a plan's limit always lifts.
    if (info.limit !== undefined && (info.limit.kind !== 'overload' || info.resumeAt !== undefined)) {
        return 'paused';
    }

    if (info.failure !== undefined || info.limit !== undefined || info.status === 'error' || info.status === 'exited') {
        return 'failed';
    }

    return activity === 'delegating' || activity === 'background' ? 'working' : 'finished';
}
