import { activeSubagents, CHAT_SUBAGENT_LIMITS, clipText, type ChatItem, type ChatSubagentSummary } from '@adecore/agent-contracts';

/* What a chat's info says of its subagents. Nothing in it moves while one works, so a step of a subagent is no news to every client. */
export function subagentSummaries(items: readonly ChatItem[]): ChatSubagentSummary[] {
    return activeSubagents(items)
        .slice(-CHAT_SUBAGENT_LIMITS.perChat)
        .map((item) => ({
            id: item.id,
            toolUseId: item.toolUseId,
            title: clipText(item.description || item.subagentType || '', CHAT_SUBAGENT_LIMITS.title),
            status: item.status,
            ...(item.stopped === undefined ? {} : { stopped: item.stopped }),
            ...(item.origin === undefined ? {} : { origin: item.origin }),
            ...(item.childId === undefined ? {} : { childId: item.childId }),
            ...(item.parentToolUseId === undefined ? {} : { parentToolUseId: item.parentToolUseId }),
            ...(item.status !== 'running' || item.native?.agentId === undefined ? {} : { native: { agentId: item.native.agentId } })
        }));
}
