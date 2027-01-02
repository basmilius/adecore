import { activeSubagents, CHAT_SUBAGENT_LIMITS, clipText, type ChatItem, type ChatSubagentItem, type ChatSubagentSummary } from '@adecore/agent-contracts';

/* The newest that fit. One at work stays before any that settled, since a list without it would say nothing of it goes on. */
function withinLimit(active: readonly ChatSubagentItem[]): readonly ChatSubagentItem[] {
    if (active.length <= CHAT_SUBAGENT_LIMITS.perChat) {
        return active;
    }

    const running = active.filter((item) => item.status === 'running');
    const settled = active.filter((item) => item.status !== 'running');
    const kept = new Set([...settled, ...running].slice(-CHAT_SUBAGENT_LIMITS.perChat));

    return active.filter((item) => kept.has(item));
}

/* What a chat's info says of its subagents. Nothing in it moves while one works, so a step of a subagent is no news to every client. */
export function subagentSummaries(items: readonly ChatItem[]): ChatSubagentSummary[] {
    return withinLimit(activeSubagents(items)).map((item) => ({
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
