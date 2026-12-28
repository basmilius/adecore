import { describe, expect, test } from 'bun:test';
import type { ProviderInfo } from '@adecore/agent-contracts';
import type { ChatThreadInfo, ChatThreadItem } from '../../chat-sink';
import {
    branchRefusal,
    forkedTurnIds,
    forkIdsAfter,
    summaryRefusal,
    forkPayload,
    forkPointLabel,
    forkPointOf,
    forkRefusal,
    forkShapes,
    forkTargets,
    lastSettledTurn,
    turnIdOfRow
} from './fork';
import { deriveTimelineRows } from './timeline';

function info(patch: Partial<ChatThreadInfo> = {}): ChatThreadInfo {
    return {
        chatId: 'chat-1',
        provider: 'claude',
        cwd: '/work',
        agentSessionId: 'session-1',
        model: null,
        selection: { model: 'm', options: {} },
        runtimeMode: 'full-access',
        status: 'idle',
        running: false,
        activeTurnId: null,
        slashCommands: [],
        usage: { contextTokens: 0, contextWindow: null, costUsd: 0, turns: 3 },
        createdAt: 0,
        ...patch
    };
}

const thread: ChatThreadItem[] = [
    { id: 't1', kind: 'turn', createdAt: 0, turnId: 't1', state: 'done', endedAt: 1, costUsd: 0 },
    { id: 'u1', kind: 'user', createdAt: 0, turnId: 't1', text: '\nMake the lexer handle unicode identifiers everywhere it reads a name\nand test it' },
    { id: 't2', kind: 'turn', createdAt: 2, turnId: 't2', state: 'aborted', endedAt: 3, costUsd: 0, origin: 'agent', label: 'Woken by 2 tasks' },
    { id: 't3', kind: 'turn', createdAt: 4, turnId: 't3', state: 'running', endedAt: null, costUsd: 0 }
];

const CAPABILITIES = {
    chat: true,
    terminal: false,
    hooks: false,
    streamsToolOutput: false,
    diffs: 'unified',
    attachments: false,
    mentions: false,
    denyReason: false,
    allowAlways: false,
    asyncQuestions: false,
    compaction: 'none',
    reportsCost: false,
    reportsContextWindow: false,
    reportsThinking: false,
    slashCommands: false
} as const;

const host = {
    loaded: true,
    providers: [
        { kind: 'claude', installed: true, capabilities: { ...CAPABILITIES, fork: true } },
        { kind: 'plain', installed: true, capabilities: CAPABILITIES }
    ] as unknown as ProviderInfo[]
};

const items = Object.fromEntries(thread.map((item) => [item.id, item]));
const order = thread.map((item) => item.id);

describe('fork', () => {
    test('a settled turn of a chat with a conversation forks; a running one or no session says why not', () => {
        expect(forkRefusal(info(), items.t1, host)).toBeNull();
        expect(forkRefusal(info(), items.t3, host)).toBe('Wait for the turn to end');
        expect(forkRefusal(info({ activeTurnId: 't3' }), items.t1, host)).toBe('Wait for the turn to end');
        expect(forkRefusal(info({ agentSessionId: null }), items.t1, host)).not.toBeNull();
        expect(forkRefusal(info(), items.u1, host)).not.toBeNull();
    });

    test('a chat whose own provider cannot fork goes on with another one that can, as text, so it needs no session', () => {
        for (const provider of ['plain', 'gone']) {
            expect(forkRefusal(info({ provider }), items.t1, host)).toBeNull();
            expect(forkRefusal(info({ provider, agentSessionId: null }), items.t1, host)).toBeNull();
            expect(forkRefusal(info({ provider }), items.t3, host)).toBe('Wait for the turn to end');
        }

        expect(forkTargets(host.providers).map((entry) => entry.kind)).toEqual(['claude']);
    });

    test('a chat whose own provider cannot fork is refused while no other one that can is installed as a chat', () => {
        const [claude, plain] = host.providers as [ProviderInfo, ProviderInfo];

        for (const other of [
            { ...claude, installed: false },
            { ...claude, capabilities: { ...claude.capabilities, chat: false } }
        ]) {
            expect(forkRefusal(info({ provider: 'plain' }), items.t1, { loaded: true, providers: [other, plain] })).toBe(
                'This agent cannot fork its conversation'
            );
        }
    });

    test('a chat whose own provider is no longer installed goes on in another one, or not at all', () => {
        const [claude] = host.providers as [ProviderInfo];
        const gone = { ...claude, installed: false };
        const other = { ...claude, kind: 'codex' } as ProviderInfo;
        const noChat = { ...claude, capabilities: { ...claude.capabilities, chat: false } };

        expect(forkRefusal(info(), items.t1, { loaded: true, providers: [gone] })).toBe('This agent cannot fork its conversation');
        expect(forkRefusal(info({ agentSessionId: null }), items.t1, { loaded: true, providers: [gone, other] })).toBeNull();
        expect(forkRefusal(info(), items.t1, { loaded: true, providers: [noChat] })).toBe('This agent cannot fork its conversation');
        expect(forkRefusal(info({ agentSessionId: null }), items.t1, { loaded: true, providers: [noChat, other] })).toBeNull();
    });

    test('a chat without a conversation at its own provider goes on in another one', () => {
        const [claude] = host.providers as [ProviderInfo];
        const other = { ...claude, kind: 'codex' } as ProviderInfo;
        const source = info({ agentSessionId: null });

        expect(forkRefusal(source, items.t1, { loaded: true, providers: [claude, other] })).toBeNull();
        expect(forkTargets([claude, other], source)).toEqual([other]);
        expect(forkTargets([claude, other], info())).toEqual([claude, other]);
    });

    test('before the host named its CLIs, a settled turn is refused until it did, also of a CLI that forks', () => {
        expect(forkRefusal(info(), items.t1, { providers: [], loaded: false })).toBe('Wait for the agents to load');
        expect(forkRefusal(info(), items.t1, { ...host, loaded: false })).toBe('Wait for the agents to load');
    });

    test('a row of the thread names the turn it belongs to, and a row outside every turn names none', () => {
        const rows = deriveTimelineRows(thread, { expandedGroups: new Set(), expandedTurns: new Set(), expandedSubagents: new Set(), activeTurnId: 't3' });
        expect(rows.find((row) => row.id === 'u1')).toBeDefined();
        expect(turnIdOfRow(rows.find((row) => row.id === 'u1')!)).toBe('t1');
        expect(turnIdOfRow({ kind: 'note', id: 'n1', level: 'info', text: 'x' })).toBeNull();
    });

    test('the menu of a node forks after the last turn that ended', () => {
        expect(lastSettledTurn(items, order)).toBe('t2');
    });

    test('the point names the turn by its place and the first line of what was asked, or the label of a wake', () => {
        const first = forkPointOf(items, order, 't1', true)!;

        expect(first).toEqual({
            turnId: 't1',
            number: 1,
            total: 3,
            counted: true,
            last: false,
            prompt: 'Make the lexer handle unicode identifiers everywhere it reads a name'
        });

        expect(forkPointLabel(first)).toBe('After turn 1 of 3: "Make the lexer handle unicode identifiers everywhere it rea…"');
        expect(forkPointLabel(forkPointOf(items, order, 't3', true)!)).toBe('After the last turn');
        expect(forkPointOf(items, order, 't2', true)!.prompt).toBe('Woken by 2 tasks');
        expect(forkPointOf(items, order, 'missing', true)).toBeNull();
    });

    test('a thread held only from its newest page names the turn without a number', () => {
        expect(forkPointLabel(forkPointOf(items, order, 't2', false)!)).toBe('After this turn: "Woken by 2 tasks"');
    });
});

describe('the shape of a fork', () => {
    test('a view forks only into a view, and a node into a node unless a view is picked', () => {
        expect(forkShapes('view')).toEqual(['view']);
        expect(forkShapes('node')).toEqual(['node', 'view']);
    });

    test('only a view asks the machine for one', () => {
        const base = { chatId: 'chat-1', turnId: 't1', title: 'Lexer (fork)' };
        expect(forkPayload({ ...base, shape: 'node' })).toEqual(base);
        expect(forkPayload({ ...base, shape: 'view' })).toEqual({ ...base, asView: true });

        expect(forkPayload({ ...base, shape: 'node', worktree: { branch: 'lexer-fork', filesAfterTurn: true } })).toEqual({
            ...base,
            worktree: { branch: 'lexer-fork' },
            filesAfterTurn: true
        });

        expect(forkPayload({ ...base, shape: 'node', worktree: { branch: 'lexer-fork', filesAfterTurn: false } })).toEqual({
            ...base,
            worktree: { branch: 'lexer-fork' }
        });

        expect(forkPayload({ ...base, shape: 'node', worktree: null })).toEqual(base);
        const original = { provider: 'claude' as const, selection: { model: 'opus', options: { effort: 'high' } } };
        expect(forkPayload({ ...base, shape: 'node', cli: { original, chosen: original } })).toEqual(base);

        expect(forkPayload({ ...base, shape: 'node', cli: { original, chosen: { provider: 'claude', selection: { model: 'sonnet', options: {} } } } })).toEqual(
            {
                ...base,
                selection: { model: 'sonnet', options: {} }
            }
        );

        expect(forkPayload({ ...base, shape: 'node', cli: { original, chosen: { provider: 'codex', selection: { model: 'gpt-5.5', options: {} } } } })).toEqual(
            {
                ...base,
                provider: 'codex',
                selection: { model: 'gpt-5.5', options: {} }
            }
        );
    });

    test('sends a selection that differs from the original in an option alone', () => {
        const base = { chatId: 'chat-1', turnId: 't1', title: 'Lexer (fork)' };
        const cli = (effort: string) => ({ provider: 'claude' as const, selection: { model: 'opus', options: { effort } } });

        expect(forkPayload({ ...base, shape: 'node', cli: { original: cli('high'), chosen: cli('low') } })).toEqual({
            ...base,
            selection: { model: 'opus', options: { effort: 'low' } }
        });
        expect(forkPayload({ ...base, shape: 'node', cli: { original: cli('high'), chosen: cli('high') } })).toEqual(base);
    });

    test('names an account only when it is not the one the fork would go on under anyway', () => {
        const base = { chatId: 'chat-1', turnId: 't1', title: 'Lexer (fork)', shape: 'node' as const };
        const original = { provider: 'claude' as const, selection: { model: 'opus', options: {} }, account: 'claude' };
        expect(forkPayload({ ...base, cli: { original, chosen: original } }).account).toBeUndefined();
        expect(forkPayload({ ...base, cli: { original, chosen: { ...original, account: 'claude_work' } } }).account).toBe('claude_work');
        const codex = { provider: 'codex' as const, selection: { model: 'gpt-5.5', options: {} }, account: 'codex' };
        expect(forkPayload({ ...base, cli: { original, chosen: codex } }).account).toBe('codex');
    });

    test('a summary waits for the fork to end its turn and needs its original', () => {
        expect(summaryRefusal({ busy: false, originalPresent: true })).toBeNull();
        expect(summaryRefusal({ busy: true, originalPresent: true })).toBe('Wait for the turn to end');
        expect(summaryRefusal({ busy: true, originalPresent: false })).toBe('Original no longer in this project');
    });

    test('the forks after a turn are found among the chats this client knows', () => {
        const at = { chatId: 'chat-1', turnId: 't1', at: 0 };

        const infos = [
            info({ chatId: 'fork-1', forkOf: at }),
            info({ chatId: 'fork-2', forkOf: at }),
            info({ chatId: 'fork-3', forkOf: { ...at, turnId: 't2' } }),
            info()
        ];

        expect(forkIdsAfter(infos, 'chat-1', 't1')).toEqual(['fork-1', 'fork-2']);
        expect(forkIdsAfter(infos, 'chat-1', 't3')).toEqual([]);
        expect(forkedTurnIds(infos, 'chat-1')).toEqual(new Set(['t1', 't2']));
        expect(forkedTurnIds(infos, 'fork-1')).toEqual(new Set());
    });

    test('a branch has to be named and free', () => {
        expect(branchRefusal(' ', ['main'])).toBe('Name the branch');
        expect(branchRefusal('main ', ['main'])).toBe('Name already taken');
        expect(branchRefusal('lexer-fork', ['main'])).toBeNull();
    });
});
