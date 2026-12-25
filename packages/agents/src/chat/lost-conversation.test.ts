import { describe, expect, test } from 'bun:test';
import type { ChatItem } from '@adecore/agent-contracts';
import { createAcpBackend } from '../backends/acp-backend.ts';
import { CodexBackend } from '../backends/codex-backend.ts';
import { DEFAULT_CODEX_CLIENT } from '../backends/codex-transport.ts';
import { fakeAcpWith } from '../testing/fake-acp.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { fakeCodexWith } from '../testing/fake-codex.ts';
import { codexProvider } from '../testing/providers.ts';
import { flush, info } from './chat-session.fixture.test.ts';
import { ChatSession } from './chat-session.ts';
import { lostConversationHandoff } from './lost-conversation.ts';

const HANDOFF_BYTES = 24 * 1024;

// The lines around the transcript, which the budget leaves out.
const FRAME_BYTES = 1024;

function user(turnId: string, text: string): ChatItem {
    return { id: `user-${turnId}`, kind: 'user', createdAt: 1, turnId, text };
}

function reply(turnId: string, text: string): ChatItem {
    return { id: `reply-${turnId}`, kind: 'assistant', createdAt: 3, turnId, text, streaming: false };
}

function tool(turnId: string, index: number): ChatItem {
    return {
        id: `tool-${turnId}-${index}`,
        kind: 'tool',
        createdAt: 2,
        turnId,
        toolUseId: `tool-${turnId}-${index}`,
        name: 'Bash',
        input: { command: `step ${index}` },
        output: 'o'.repeat(2000),
        state: 'done',
        parentToolUseId: null
    };
}

test('a last turn of hundreds of tool calls stays within the budget, with its prompt, its answer and its newest calls', () => {
    const steps = Array.from({ length: 300 }, (_, index) => tool('t1', index));
    const text = lostConversationHandoff([user('t1', 'fix the lexer'), ...steps, reply('t1', 'The lexer reads tabs now.')], null)!;

    expect(Buffer.byteLength(text)).toBeLessThan(HANDOFF_BYTES + FRAME_BYTES);
    expect(text).toContain('fix the lexer');
    expect(text).toContain('The lexer reads tabs now.');
    expect(text).toContain('"step 299"');
    expect(text).not.toContain('"step 0"');
});

test('the send the CLI never read stays out, and a turn it had worked in goes along', () => {
    const earlier = [user('t1', 'fix the lexer'), reply('t1', 'Fixed.')];
    const unread = lostConversationHandoff([...earlier, user('t2', 'now the parser')], 't2')!;
    const begun = lostConversationHandoff([...earlier, user('t2', 'now the parser'), tool('t2', 7)], 't2')!;

    expect(unread).not.toContain('now the parser');
    expect(begun).toContain('now the parser');
    expect(begun).toContain('"step 7"');
});

test('a thread without anything to read hands nothing over', () => {
    expect(lostConversationHandoff([], null)).toBeNull();
    expect(lostConversationHandoff([user('t1', 'hello')], 't1')).toBeNull();
});

type Refusal = { code: number; message: string };

const NO_ROLLOUT: Refusal = { code: -32600, message: 'no rollout found for thread id gone' };
const NO_SESSION: Refusal = { code: -32002, message: 'Session not found: gone' };

const THREAD = [user('t1', 'the lexer reads tabs wrong'), reply('t1', 'Fixed in lexer.ts.')];

/* A chat that resumes the session `gone`, which the CLI answers with `refusal` as long as the test leaves it set. */
function resuming(kind: 'codex' | 'acp', refusal: Refusal | null, items: ChatItem[] = THREAD, activeTurnId: string | null = null) {
    const state = { refusal };
    const methods: string[] = [];
    const prompts: string[] = [];

    const fake = inProcess((io) => {
        const program = (kind === 'codex' ? fakeCodexWith({}) : fakeAcpWith({}))(io);

        return {
            onLine: (line) => {
                const frame = JSON.parse(line);
                methods.push(frame.method);

                if (state.refusal !== null && (frame.method === 'thread/resume' || frame.method === 'session/load')) {
                    io.out({ jsonrpc: '2.0', id: frame.id, error: state.refusal });

                    return;
                }

                if (frame.method === 'turn/start' || frame.method === 'session/prompt') {
                    prompts.push((frame.params.input ?? frame.params.prompt)[0].text);
                }

                program.onLine(line);
            }
        };
    });

    const session = new ChatSession({
        info: {
            ...info(),
            provider: 'codex',
            selection: codexProvider.catalog.normalize(undefined),
            agentSessionId: 'gone',
            activeTurnId,
            status: activeTurnId === null ? 'idle' : 'running'
        },
        items,
        provider: {
            ...codexProvider,
            createBackend: (launch, host) =>
                kind === 'codex'
                    ? new CodexBackend({ ...launch, spawn: fake.spawn }, host, { client: DEFAULT_CODEX_CLIENT })
                    : createAcpBackend({ name: 'Agent' })({ ...launch, spawn: fake.spawn }, host)
        },
        env: () => ({}),
        emit: () => undefined,
        persist: () => undefined,
        persistSoon: () => undefined
    });

    const notes = () => session.thread.list().flatMap((item) => (item.kind === 'note' ? [item] : []));
    const turns = () => session.thread.list().flatMap((item) => (item.kind === 'turn' ? [item.state] : []));

    return { session, state, methods, prompts, notes, turns };
}

describe('a session the CLI no longer has', () => {
    test.each([
        ['codex', NO_ROLLOUT, 'Codex could not resume its thread'],
        ['acp', NO_SESSION, 'Agent could not continue its session']
    ] as const)('a %s message goes on in a new session that hears the thread first', async (kind, refusal, said) => {
        const run = resuming(kind, refusal);
        run.session.send('now the parser');
        await flush();
        await flush();

        expect(run.prompts).toHaveLength(1);
        expect(run.prompts[0]).toContain('the lexer reads tabs wrong');
        expect(run.prompts[0]).toContain('Fixed in lexer.ts.');
        expect(run.prompts[0]).toEndWith('now the parser');
        expect(run.prompts[0]!.split('now the parser')).toHaveLength(2);
        expect(run.notes()[0]).toMatchObject({ level: 'warning', text: expect.stringContaining(said) });
        expect(run.notes()[0]!.text).toEndWith('It reads this conversation as text first.');
        expect(run.notes()[1]).toMatchObject({ said: true, text: expect.stringContaining('the lexer reads tabs wrong') });
        expect(run.session.info.agentSessionId).not.toBe('gone');
        expect(run.session.historyOwed).toBe(false);
        expect(run.turns()).toEqual(['done']);

        run.session.send('thanks');
        await flush();
        expect(run.prompts[1]).toBe('thanks');
        await run.session.dispose();
    });

    test.each([
        ['codex', { code: -32600, message: 'session gone is archived. Run `codex unarchive gone` to unarchive it first.' }],
        ['codex', { code: -32603, message: 'failed to read thread: resource temporarily unavailable' }],
        ['acp', { code: -32603, message: 'Internal error' }]
    ] as const)('a %s that refuses the resume for another reason fails the turn and keeps the session', async (kind, refusal) => {
        const run = resuming(kind, refusal);
        run.session.send('now the parser');
        await flush();
        await flush();

        expect(run.turns()).toEqual(['error']);
        expect(run.notes().some((note) => note.text.includes(refusal.message))).toBe(true);
        expect(run.methods).not.toContain('thread/start');
        expect(run.methods).not.toContain('session/new');
        expect(run.session.info.agentSessionId).toBe('gone');
        expect(run.prompts).toEqual([]);
        await run.session.dispose();
    });

    test('a slash command goes out as it is, and the next message carries the thread', async () => {
        const run = resuming('acp', NO_SESSION);
        run.session.send('/status');
        await flush();
        await flush();
        expect(run.prompts).toEqual(['/status']);
        expect(run.session.historyOwed).toBe(true);

        run.session.send('now the parser');
        await flush();
        expect(run.prompts[1]).toContain('the lexer reads tabs wrong');
        expect(run.prompts[1]).toEndWith('now the parser');
        expect(run.session.historyOwed).toBe(false);
        await run.session.dispose();
    });

    test('a new session that fails to start leaves the thread to the next message, once', async () => {
        const resumes: Array<string | null> = [];
        const prompts: string[] = [];

        const session = new ChatSession({
            info: { ...info(), agentSessionId: 'gone' },
            items: THREAD,
            provider: {
                ...codexProvider,
                createBackend: (launch, host) => ({
                    running: true,
                    pid: null,
                    start: async () => {
                        resumes.push(launch.resume);

                        if (launch.resume !== null) {
                            host.onEvent({ type: 'session.lost', text: 'The session is gone. Started a new one.' });

                            throw new Error('the mode was refused');
                        }
                    },
                    sendTurn: (input) => {
                        prompts.push(input.preamble ?? '');
                    },
                    compact: () => undefined,
                    interrupt: () => undefined,
                    respondApproval: () => false,
                    respondQuestion: () => false,
                    stop: () => undefined,
                    dispose: async () => undefined
                })
            },
            env: () => ({}),
            emit: () => undefined,
            persist: () => undefined,
            persistSoon: () => undefined
        });

        session.send('now the parser');
        await flush();
        expect(session.historyOwed).toBe(true);
        session.send('now the parser');
        await flush();

        expect(resumes).toEqual(['gone', null]);
        expect(prompts).toHaveLength(1);
        expect(prompts[0]!.split('the lexer reads tabs wrong')).toHaveLength(2);
        await session.dispose();
    });

    test('a turn taken up after a restart hears what it had already done', async () => {
        const turn: ChatItem = { id: 't2', kind: 'turn', createdAt: 1, turnId: 't2', state: 'running', origin: 'user', endedAt: null, costUsd: 0 };
        const run = resuming('codex', NO_ROLLOUT, [...THREAD, turn, user('t2', 'now the parser'), tool('t2', 7)], 't2');
        await run.session.resume('t2', 2, { prompt: 'Go on where you were.', note: 'Resumed.', preamble: null });
        await flush();

        expect(run.prompts).toHaveLength(1);
        expect(run.prompts[0]).toContain('now the parser');
        expect(run.prompts[0]).toContain('"step 7"');
        expect(run.prompts[0]).toEndWith('Go on where you were.');
        await run.session.dispose();
    });
});
