import { describe, expect, jest, test } from 'bun:test';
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

/* A thread that lost its session before `turnId`, as the chat keeps it: the handoff stands in the turn that heard it. */
function lostBefore(items: ChatItem[], turnId: string): ChatItem[] {
    const text = lostConversationHandoff(items, turnId)!;

    return [...items, { id: `told-${turnId}`, kind: 'note', createdAt: 1, turnId, level: 'info', text, said: true }];
}

test('a second lost session of a long chat hands over the turns before the first one too', () => {
    const turns = (from: number, count: number, size: number): ChatItem[] =>
        Array.from({ length: count }, (_, index) => [
            user(`t${from + index}`, `question ${from + index}`),
            reply(`t${from + index}`, `answer ${from + index} ${'a'.repeat(size)}`)
        ]).flat();

    const thread = [...lostBefore(turns(0, 12, 3000), 't12'), ...turns(12, 2, 10)];
    const text = lostConversationHandoff(thread, null)!;

    expect(Buffer.byteLength(text)).toBeGreaterThan(HANDOFF_BYTES / 2);
    expect(Buffer.byteLength(text)).toBeLessThan(HANDOFF_BYTES + FRAME_BYTES);
    expect(text).toContain('answer 11');
    expect(text).toContain('answer 13');
    expect(text.split('could not be resumed')).toHaveLength(2);
});

test('a short chat that loses its session before every turn hands each turn over once', () => {
    let thread: ChatItem[] = [user('t0', 'question 0'), reply('t0', 'a'.repeat(400))];

    for (let i = 1; i < 10; i++) {
        thread = [...lostBefore(thread, `t${i}`), user(`t${i}`, `question ${i}`), reply(`t${i}`, 'a'.repeat(400))];
    }

    const text = lostConversationHandoff(thread, null)!;

    expect(text).toContain('What follows is all of it');
    expect(text.split('question 0')).toHaveLength(2);
    expect(text).toContain('question 9');
});

test('a thread without anything to read hands nothing over', () => {
    expect(lostConversationHandoff([], null)).toBeNull();
    expect(lostConversationHandoff([user('t1', 'hello')], 't1')).toBeNull();
});

type Refusal = { code: number; message: string };

const NO_ROLLOUT: Refusal = { code: -32600, message: 'no rollout found for thread id thread-1' };
const ARCHIVED: Refusal = { code: -32600, message: 'session thread-1 is archived. Run `codex unarchive thread-1` to unarchive it first.' };
const BUSY: Refusal = { code: -32603, message: 'failed to read thread: resource temporarily unavailable' };
const NO_SESSION: Refusal = { code: -32002, message: 'Session not found: thread-1' };

const THREAD = [user('t1', 'the lexer reads tabs wrong'), reply('t1', 'Fixed in lexer.ts.')];

/* A chat that resumes the session `thread-1`, which the CLI answers with `refusal` as long as the test leaves it set. */
function resuming(kind: 'codex' | 'acp', refusal: Refusal | 'exit' | 'silence' | null, items: ChatItem[] = THREAD, activeTurnId: string | null = null) {
    // `unarchives` lets `thread/unarchive` lift the refusal, and `starts` false refuses a new session as well.
    const state = { refusal, unarchives: false, starts: true };
    const methods: string[] = [];
    const prompts: string[] = [];

    const fake = inProcess((io) => {
        const program = (kind === 'codex' ? fakeCodexWith({}) : fakeAcpWith({}))(io);

        return {
            onLine: (line) => {
                const frame = JSON.parse(line);
                methods.push(frame.method);

                if (frame.method === 'thread/unarchive' && state.unarchives) {
                    state.refusal = null;
                    io.out({ id: frame.id, result: {} });

                    return;
                }

                if (frame.method === 'thread/start' && !state.starts) {
                    io.out({ id: frame.id, error: { code: -32603, message: 'no new threads now' } });

                    return;
                }

                if (state.refusal !== null && (frame.method === 'thread/resume' || frame.method === 'session/load')) {
                    if (state.refusal === 'exit') {
                        io.err('the session store crashed\n');
                        io.exit(1);
                    } else if (state.refusal !== 'silence') {
                        io.out({ jsonrpc: '2.0', id: frame.id, error: state.refusal });
                    }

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
            agentSessionId: 'thread-1',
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
        ['codex', ARCHIVED, 'Codex could not resume its thread'],
        ['codex', { code: -32603, message: 'rollout at /home/sessions/thread-1.jsonl is empty' }, 'Codex could not resume its thread'],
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
        expect(run.session.info.agentSessionId).not.toBe('thread-1');
        expect(run.session.historyOwed).toBe(false);
        expect(run.turns()).toEqual(['done']);

        run.session.send('thanks');
        await flush();
        expect(run.prompts[1]).toBe('thanks');
        await run.session.dispose();
    });

    test.each([
        ['codex', BUSY, BUSY.message],
        ['codex', 'exit', 'the session store crashed'],
        ['acp', { code: -32603, message: 'Internal error' }, 'Internal error'],
        ['acp', 'exit', 'the session store crashed']
    ] as const)('a %s that refuses for a reason that may pass (%j) fails one message, and the next goes on in a new session', async (kind, refusal, said) => {
        const run = resuming(kind, refusal);
        run.session.send('now the parser');
        await flush();
        await flush();

        expect(run.turns()).toEqual(['error']);
        expect(run.notes().filter((note) => note.text.includes(said))).toHaveLength(1);
        expect(run.session.running).toBe(false);
        expect(run.methods).not.toContain('thread/start');
        expect(run.methods).not.toContain('session/new');
        expect(run.session.info.agentSessionId).toBe('thread-1');
        expect(run.prompts).toEqual([]);

        run.session.send('try again');
        await flush();
        await flush();
        expect(run.turns()).toEqual(['error', 'done']);
        expect(run.prompts).toHaveLength(1);
        expect(run.prompts[0]).toContain('the lexer reads tabs wrong');
        expect(run.prompts[0]).toContain('now the parser');
        expect(run.prompts[0]).toEndWith('try again');
        expect(run.session.info.agentSessionId).not.toBe('thread-1');
        expect(run.session.historyOwed).toBe(false);
        await run.session.dispose();
    });

    test('a refusal that passed resumes the session on the next message', async () => {
        const run = resuming('codex', BUSY);
        run.session.send('now the parser');
        await flush();
        run.state.refusal = null;
        run.session.send('try again');
        await flush();

        expect(run.prompts).toEqual(['try again']);
        expect(run.session.info.agentSessionId).toBe('thread-1');
        await run.session.dispose();
    });

    test('a CLI that starts no new session either keeps the old one for a later message', async () => {
        const run = resuming('codex', BUSY);
        run.state.starts = false;

        for (const text of ['now the parser', 'try again']) {
            run.session.send(text);
            await flush();
            await flush();
        }

        expect(run.turns()).toEqual(['error', 'error']);
        expect(run.session.info.agentSessionId).toBe('thread-1');
        expect(run.session.historyOwed).toBe(false);
        await run.session.dispose();
    });

    test('a resume Codex leaves unanswered starts once more, and the next message that meets it goes on in a new session', async () => {
        jest.useFakeTimers();

        try {
            const run = resuming('codex', 'silence');

            const waitOut = async (): Promise<void> => {
                await flush();
                jest.advanceTimersByTime(60_000);
                await flush();
            };

            run.session.send('now the parser');
            await waitOut();
            await waitOut();
            expect(run.turns()).toEqual(['error']);
            expect(run.session.info.agentSessionId).toBe('thread-1');

            run.session.send('try again');
            await waitOut();
            expect(run.turns()).toEqual(['error', 'done']);
            expect(run.prompts[0]).toContain('the lexer reads tabs wrong');
            await run.session.dispose();
        } finally {
            jest.useRealTimers();
        }
    });

    test('an archived thread is taken out of the archive and goes on as it was', async () => {
        const run = resuming('codex', ARCHIVED);
        run.state.unarchives = true;
        run.session.send('now the parser');
        await flush();
        await flush();

        expect(run.methods.filter((method) => method.startsWith('thread/') && !method.includes('goal'))).toEqual([
            'thread/resume',
            'thread/unarchive',
            'thread/resume'
        ]);
        expect(run.prompts).toEqual(['now the parser']);
        expect(run.session.info.agentSessionId).toBe('thread-1');
        await run.session.dispose();
    });

    test.each([
        ['codex', NO_ROLLOUT],
        ['acp', NO_SESSION]
    ] as const)('a %s message that starts with a path hears the thread like any other', async (kind, refusal) => {
        const run = resuming(kind, refusal);
        run.session.send('/src/app.ts explain this');
        await flush();
        await flush();

        expect(run.prompts).toHaveLength(1);
        expect(run.prompts[0]).toContain('the lexer reads tabs wrong');
        expect(run.prompts[0]).toEndWith('/src/app.ts explain this');
        expect(run.session.historyOwed).toBe(false);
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
            info: { ...info(), agentSessionId: 'thread-1' },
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

        expect(resumes).toEqual(['thread-1', null]);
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

    test('a turn taken up after a restart whose message goes out again leaves that message out of the text', async () => {
        const turn: ChatItem = {
            id: 't2',
            kind: 'turn',
            createdAt: 1,
            turnId: 't2',
            state: 'running',
            origin: 'user',
            endedAt: null,
            costUsd: 0,
            deliveryPending: true
        };

        const run = resuming('codex', NO_ROLLOUT, [...THREAD, turn, user('t2', 'now the parser')], 't2');
        await run.session.resume('t2', 2, { prompt: 'Go on where you were.', note: 'Resumed.', preamble: null });
        await flush();

        const [handoff] = run.prompts[0]!.split('Continue from here.');
        expect(handoff).toContain('Fixed in lexer.ts.');
        expect(handoff).not.toContain('now the parser');
        await run.session.dispose();
    });
});
