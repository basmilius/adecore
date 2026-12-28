import { describe, expect, test } from 'bun:test';
import { CHAT_SUBAGENT_LIMITS, ChatSubagentSummarySchema, HOST_TASK_ORIGIN, type ChatSubagentItem } from '@adecore/agent-contracts';
import { subagentSummaries } from './subagent-summary.ts';

function subagent(id: string, patch: Partial<ChatSubagentItem> = {}): ChatSubagentItem {
    return {
        id,
        kind: 'subagent',
        createdAt: 1,
        turnId: 'turn',
        toolUseId: `call-${id}`,
        description: `Work ${id}`,
        subagentType: null,
        prompt: null,
        background: true,
        status: 'running',
        startedAt: 1,
        finishedAt: null,
        summary: null,
        result: null,
        usage: null,
        lastTool: null,
        itemsTruncated: false,
        ...patch
    };
}

describe('subagent summaries', () => {
    test('name a task of the host and the parent of a nested subagent', () => {
        const summaries = subagentSummaries([
            subagent('task-1', { origin: HOST_TASK_ORIGIN, childId: 'chat-2' }),
            subagent('nested', { parentToolUseId: 'call-outer', description: '', subagentType: 'Explore' })
        ]);

        expect(summaries).toEqual([
            { id: 'task-1', toolUseId: 'call-task-1', title: 'Work task-1', status: 'running', origin: HOST_TASK_ORIGIN, childId: 'chat-2' },
            { id: 'nested', toolUseId: 'call-nested', title: 'Explore', status: 'running', parentToolUseId: 'call-outer' }
        ]);
        expect(summaries.map((summary) => ChatSubagentSummarySchema.parse(summary))).toEqual(summaries);
    });

    test('say how to stop one the CLI named, as long as it runs', () => {
        const native = { agentId: 'a-one', threadId: 'thread' };
        const summaries = subagentSummaries([subagent('a', { native }), subagent('b', { native, status: 'done' })]);

        expect(summaries.map((summary) => summary.native)).toEqual([{ agentId: 'a-one' }, undefined]);
    });

    test('tell one that was stopped from one that failed', () => {
        const summaries = subagentSummaries([subagent('a', { status: 'failed', stopped: true }), subagent('b', { status: 'failed' })]);

        expect(summaries.map((summary) => summary.stopped)).toEqual([true, undefined]);
    });

    test('stay the same while a subagent moves on', () => {
        expect(subagentSummaries([subagent('a', { lastTool: 'Grep', summary: 'Searching' })])).toEqual(subagentSummaries([subagent('a')]));
    });

    test('keep the newest and cut a long title', () => {
        const items = Array.from({ length: CHAT_SUBAGENT_LIMITS.perChat + 1 }, (_, i) => subagent(`${i}`, { description: 'x'.repeat(500) }));
        const summaries = subagentSummaries(items);

        expect(summaries).toHaveLength(CHAT_SUBAGENT_LIMITS.perChat);
        expect(summaries[0]!.id).toBe('1');
        expect(summaries[0]!.title).toHaveLength(CHAT_SUBAGENT_LIMITS.title);
    });

    test('keep an old one that still runs before newer ones that settled', () => {
        const settled = Array.from({ length: CHAT_SUBAGENT_LIMITS.perChat }, (_, i) => subagent(`${i}`, { status: 'done' }));
        const summaries = subagentSummaries([subagent('old'), ...settled]);

        expect(summaries).toHaveLength(CHAT_SUBAGENT_LIMITS.perChat);
        expect(summaries.slice(0, 2).map((summary) => summary.id)).toEqual(['old', '1']);
    });
});
