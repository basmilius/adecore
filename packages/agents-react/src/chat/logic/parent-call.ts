import type { ChatThreadItem } from '../../chat-sink';

// A subagent's own work, and an agent it opened, belong to its row, not to the thread; an old record has no row for it.
export function parentOf(item: ChatThreadItem): string | null {
    return item.kind === 'tool' || item.kind === 'assistant' || item.kind === 'subagent' ? (item.parentToolUseId ?? null) : null;
}
