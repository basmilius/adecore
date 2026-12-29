import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { ChatAttachResultSchema, ChatEventEnvelopeSchema, ChatItemSchema, ChatListResultSchema, ChatSubagentResultSchema, type ChatInfo } from './chat.ts';
import * as contracts from './index.ts';
import { openValues, readTolerant, wireStampsIn, type OpenUnions, type OpenWords } from './tolerance.ts';
import { EMPTY_TOTALS, UsageSummaryResultSchema } from './usage.ts';

const info: ChatInfo = {
    chatId: 'chat-1',
    provider: 'claude',
    cwd: '/work',
    agentSessionId: null,
    model: null,
    selection: { model: 'claude-sonnet-5', options: {} },
    runtimeMode: 'supervised',
    status: 'idle',
    running: true,
    activeTurnId: null,
    slashCommands: [],
    usage: { contextTokens: 0, contextWindow: 200000, costUsd: 0, turns: 0 },
    createdAt: 0
};

const user = { id: 'user-1', kind: 'user', createdAt: 1, turnId: null, text: 'Hello' };
const approval = {
    id: 'approval-1',
    kind: 'approval',
    createdAt: 2,
    turnId: 'turn-1',
    requestId: 'request-1',
    toolUseId: null,
    toolName: 'Bash',
    input: { command: 'ls' },
    description: null,
    canAllowAlways: false,
    decision: 'pending'
};

function readable<S extends z.core.$ZodType>(schema: S, input: unknown) {
    const read = readTolerant(schema, input);

    if (!read.success) {
        throw new Error(`Refused: ${read.error.message}`);
    }

    return read;
}

describe('reading what a newer host sent', () => {
    test('reads a reply this version fully knows exactly as the strict parse does', () => {
        const input = { info, items: [user, approval], seq: 3 };

        expect(readTolerant(ChatAttachResultSchema, input)).toEqual({ success: true, data: ChatAttachResultSchema.parse(input), degraded: [] });
    });

    test('keeps a turn whose answer in a schema has a state it does not know', () => {
        const turn = { id: 'turn-1', kind: 'turn', createdAt: 1, turnId: 'turn-1', state: 'done', endedAt: 2, costUsd: 0 };
        const answered = { ...turn, outputSchema: { type: 'object' }, structuredOutput: { state: 'valid', value: { count: 1 } } };
        const partial = { state: 'partial', value: null };
        const future = { ...answered, structuredOutput: partial };

        expect<unknown>(ChatItemSchema.parse(turn)).toEqual(turn);
        expect<unknown>(ChatItemSchema.parse(answered)).toEqual(answered);
        expect<unknown>(readable(ChatItemSchema, future).data).toEqual({ ...answered, structuredOutput: { state: 'unknown', raw: partial } });

        for (const structuredOutput of [{ state: 'valid' }, { state: 'invalid', value: 1 }, partial]) {
            expect(ChatItemSchema.safeParse({ ...answered, structuredOutput }).success).toBe(false);
        }
    });

    test('keeps a turn that failed for a reason it does not know', () => {
        const failed = {
            id: 'turn-1',
            kind: 'turn',
            createdAt: 1,
            turnId: 'turn-1',
            state: 'error',
            endedAt: 2,
            costUsd: 0,
            errorCode: 'output-schema-refused'
        };
        const future = { ...failed, errorCode: 'something-new' };

        expect<unknown>(ChatItemSchema.parse(failed)).toEqual(failed);
        expect<unknown>(readable(ChatItemSchema, future).data).toEqual(future);
    });

    test('keeps an item of an unknown kind in its place with the fields every item has and the item as it came', () => {
        const future = { id: 'future-1', kind: 'future-kind', createdAt: 3, turnId: 'turn-1', shape: { nested: [1] } };
        const { data, degraded } = readable(ChatAttachResultSchema, { info, items: [user, future, approval] });

        expect<unknown>(data.items).toEqual([user, { kind: 'unknown', id: 'future-1', createdAt: 3, turnId: 'turn-1', raw: future }, approval]);
        expect(degraded).toEqual([{ kind: 'unknown-member', path: ['items', 1], name: 'ChatItem', tag: 'future-kind' }]);
    });

    test('turns a pending approval with a decision it does not know into an unknown item, never a waiting approval', () => {
        const escalated = { ...approval, decision: 'escalated' };
        const { data } = readable(ChatAttachResultSchema, { info, items: [], pending: [escalated] });

        expect<unknown>(data.pending).toEqual([{ kind: 'unknown', id: 'approval-1', createdAt: 2, turnId: 'turn-1', raw: escalated }]);
    });

    test('degrades a pending request of a subagent the same way', () => {
        const { data } = readable(ChatSubagentResultSchema, {
            items: [],
            history: { cursor: null },
            source: 'claude-transcript',
            live: false,
            pending: [{ ...approval, allowAlways: { label: 'Always' } }]
        });

        expect(data.pending?.map((item) => item.kind)).toEqual(['unknown']);
    });

    test('leaves out an item without the fields every item has, since it has no place to keep', () => {
        const { data, degraded } = readable(ChatAttachResultSchema, { info, items: [user, { kind: 'future-kind', createdAt: 3, turnId: null }] });

        expect<unknown>(data.items).toEqual([user]);
        expect(degraded).toEqual([{ kind: 'dropped-element', path: ['items', 1] }]);
    });

    test('keeps a word it does not know where the vocabulary is open, inside an item that still reads', () => {
        const { data, degraded } = readable(ChatAttachResultSchema, {
            info: { ...info, status: 'future-status', goal: { objective: 'Ship', status: 'future-goal' } },
            items: []
        });

        expect<unknown>(data.info.status).toBe('future-status');
        expect<unknown>(data.info.goal?.status).toBe('future-goal');
        expect(degraded.map((entry) => entry.kind)).toEqual(['unknown-word', 'unknown-word']);
    });

    test('keeps an event of an unknown type, and an unknown item inside a known event', () => {
        const future = { type: 'future-event', itemId: 'user-1' };
        const event = readable(ChatEventEnvelopeSchema, { chatId: 'chat-1', seq: 4, event: future });
        const item = readable(ChatEventEnvelopeSchema, { chatId: 'chat-1', event: { type: 'item', item: { ...user, kind: 'future-kind' } } });

        expect<unknown>(event.data.event).toEqual({ type: 'unknown', raw: future });
        expect(item.data.event.type === 'item' && item.data.event.item.kind).toBe('unknown');
    });

    test('leaves a chat it cannot read out of the list and keeps the others', () => {
        const { cwd: _cwd, ...withoutCwd } = info;
        const { data } = readable(ChatListResultSchema, { chats: [info, { ...withoutCwd, chatId: 'chat-2' }] });

        expect(data.chats.map((chat) => chat.chatId)).toEqual(['chat-1']);
    });

    test('holds a string that names its known words to its own rules, since any word it takes is already readable', () => {
        const schema = z.object({ kind: openValues(z.string().regex(/^[a-z]+$/), 'TestKind', { known: ['known'] }), items: z.array(ChatItemSchema) });
        const future = { ...user, kind: 'future-kind' };

        expect(readable(schema, { kind: 'newer', items: [future] }).degraded.map((entry) => entry.kind)).toEqual(['unknown-member']);
        expect(readTolerant(schema, { kind: 'Not A Kind', items: [future] }).success).toBe(false);
    });

    test('keeps a word it does not know as the key of a record, and still refuses a value it cannot read', () => {
        const reply = (byProvider: Record<string, unknown>) => ({
            from: '2026-12-01',
            to: '2026-12-01',
            resolution: 'day',
            timeZone: 'UTC',
            buckets: [],
            models: [],
            projects: [{ folder: '/work', name: 'work', projectId: null, byProvider, totals: EMPTY_TOTALS, costUsd: 3 }],
            sessions: 1,
            scan: { at: 0, files: 1, changedFiles: 1, durationMs: 1, running: false, failed: false },
            pricing: { source: 'none', fetchedAt: null, models: 0 },
            rate: null,
            roots: []
        });

        const byProvider = { claude: { costUsd: 1, tokens: 10 }, future: { costUsd: 2, tokens: 20 } };
        const { data, degraded } = readable(UsageSummaryResultSchema, reply(byProvider));

        expect<unknown>(data.projects[0]?.byProvider).toEqual(byProvider);
        expect(degraded).toEqual([{ kind: 'unknown-word', path: ['projects', 0, 'byProvider', 'future'], name: 'UsageProvider', word: 'future' }]);
        expect(readTolerant(UsageSummaryResultSchema, reply({ future: { costUsd: 2 } })).success).toBe(false);
    });

    test('refuses a record over every word of a vocabulary that misses one, as the strict parse does', () => {
        const schema = z.record(openValues(z.enum(['one', 'two']), 'TestWord'), z.number());

        expect<unknown>(readable(schema, { one: 1, two: 2, three: 3 }).data).toEqual({ one: 1, two: 2, three: 3 });
        expect(readTolerant(schema, { one: 1, three: 3 }).success).toBe(false);
    });

    test('refuses a reply that fails where nothing around it is open, as the strict parse does', () => {
        expect(readTolerant(ChatAttachResultSchema, { info: { ...info, running: 'yes' }, items: [{ ...user, kind: 'future-kind' }] }).success).toBe(false);
    });

    test('leaves the strict parse a host does on what it receives as it was', () => {
        expect(ChatItemSchema.safeParse({ ...user, kind: 'future-kind' }).success).toBe(false);
        expect(ChatItemSchema.safeParse({ ...approval, decision: 'escalated' }).success).toBe(false);
    });
});

describe('the tables that type a tolerant read', () => {
    test('name exactly the open unions and vocabularies these contracts stamp', () => {
        const unions = { ChatItem: true, ChatEvent: true, ChatPendingRequest: true, ChatStructuredOutput: true } satisfies Record<keyof OpenUnions, true>;
        const words = {
            AgentStatus: true,
            ChatBackgroundTaskKind: true,
            ChatFailureKind: true,
            ChatGoalStatus: true,
            ChatRequestKind: true,
            ChatTurnErrorCode: true,
            ChatTurnLimitKind: true,
            RuntimeMode: true,
            TaskPauseKind: true,
            TaskResultSource: true,
            TaskStatus: true,
            TaskWake: true,
            UsageProvider: true
        } satisfies Record<keyof OpenWords, true>;
        const schemas: z.core.$ZodType[] = Object.values(contracts as Record<string, unknown>).filter((value) => value instanceof z.ZodType);
        const stamped = schemas.flatMap((schema) => wireStampsIn(schema).map(({ stamp }) => stamp));
        const names = (open: string) => [...new Set(stamped.flatMap((stamp) => (stamp.open === open && 'name' in stamp ? [stamp.name] : [])))].sort();

        expect(names('union')).toEqual(Object.keys(unions).sort());
        expect(names('values')).toEqual(Object.keys(words).sort());
    });
});
