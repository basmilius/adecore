import type { ChatSubagentItem } from '@adecore/agent-contracts';
import type { ChatThreadItem } from '../chat-sink';

export function subagent(id: string, patch: Partial<ChatSubagentItem> = {}): ChatSubagentItem {
    return {
        id,
        kind: 'subagent',
        createdAt: 0,
        turnId: null,
        toolUseId: `toolu_${id}`,
        description: `Agent ${id}`,
        subagentType: null,
        prompt: null,
        background: false,
        status: 'running',
        startedAt: 0,
        finishedAt: null,
        summary: null,
        result: null,
        usage: null,
        lastTool: null,
        itemsTruncated: false,
        ...patch
    };
}

export function note(id: string): ChatThreadItem {
    return { id, kind: 'note', createdAt: 0, turnId: null, level: 'info', text: id };
}
