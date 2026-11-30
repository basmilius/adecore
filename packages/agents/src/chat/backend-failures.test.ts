import { afterEach, describe, expect, jest, test } from 'bun:test';
import type { BackendEvent, BackendLaunch } from '../backends/backend.ts';
import { CodexBackend } from '../backends/codex-backend.ts';
import { DEFAULT_CODEX_CLIENT } from '../backends/codex-transport.ts';
import { CodexTransport } from '../backends/codex-transport.ts';
import { MAX_LINE_LENGTH, type ChatProcess, type ChatSpawnOptions } from '../chat-process.ts';
import { createAcpProvider } from '../providers/acp-provider.ts';
import { ModelCatalog } from '../providers/catalog.ts';
import { fakeAcp } from '../testing/fake-acp.ts';
import { inProcess, type FakeIo, type FakeCli } from '../testing/fake-cli.ts';
import { fakeCodexWith } from '../testing/fake-codex.ts';
import { ManualClock } from '../testing/manual-clock.ts';
import { claudeProvider, codexProvider } from '../testing/providers.ts';
import { info } from './chat-session.fixture.test.ts';
import { ChatSession } from './chat-session.ts';

// The in-process transport only reads memory streams; one event-loop turn drains their readers.
async function flush(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
}

const launch: BackendLaunch = {
    command: ['unused'],
    cwd: '/tmp',
    env: {},
    selection: claudeProvider.catalog.normalize(undefined),
    modelName: 'Claude',
    runtimeMode: 'supervised',
    resume: null,
    generation: 1,
    instructions: null,
    resumeNote: null
};

const acpCatalog = new ModelCatalog({
    defaultModel: 'fake-small',
    profiles: { standard: { options: [], contextWindowTokens: {} } },
    models: [{ slug: 'fake-small', name: 'Fake small', profile: 'standard' }]
});

afterEach(() => {
    jest.useRealTimers();
});

function pipe(program?: FakeCli) {
    let io: FakeIo;
    let options: ChatSpawnOptions;
    let broken = false;
    // Every chunk that reached the pipe, a refused one included.
    const writes: string[] = [];

    const fake = inProcess((madeIo) => {
        io = madeIo;

        return program?.(madeIo) ?? { onLine: () => undefined };
    });

    return {
        spawn: (madeOptions: ChatSpawnOptions): ChatProcess => {
            options = madeOptions;
            const process = fake.spawn(madeOptions);

            return {
                ...process,
                stdin: {
                    ...process.stdin,
                    write: (chunk) => {
                        writes.push(chunk);

                        if (broken) {
                            throw new Error('broken pipe');
                        }

                        return process.stdin.write(chunk);
                    }
                }
            };
        },
        writes,
        out: (frame: unknown) => io.out(frame),
        break: () => {
            broken = true;
        },
        error: () => options.onError?.(new Error('asynchronous pipe failure')),
        exit: async () => {
            fake.started[0]!.crash(0);
            await fake.started[0]!.exited;
        }
    };
}

test('Codex keeps reading after a frame consumer throws, and its outstanding RPC fails visibly', async () => {
    const fake = pipe();
    const failures: Error[] = [];
    const frames: unknown[] = [];

    const transport = new CodexTransport({
        ...launch,
        spawn: fake.spawn,
        onFrame: (frame) => {
            if (frame.method === 'broken') {
                throw new Error('consumer failed');
            }

            frames.push(frame);
        },
        onError: (error) => failures.push(error),
        onExit: () => undefined
    });

    const first = transport.request('turn/start', {}).catch((error: unknown) => error);
    fake.out({ method: 'broken', params: {} });
    fake.out({ method: 'later', params: {} });
    await flush();
    expect(await first).toBeInstanceOf(Error);
    expect(failures[0]?.message).toContain('consumer failed');
    expect(frames).toContainEqual({ method: 'later', params: {} });
    const next = transport.request('thread/read', {});
    fake.out({ id: 2, result: { okay: true } });
    await expect(next).resolves.toEqual({ okay: true });
    expect(transport.alive).toBe(true);
    await fake.exit();
});

test('Codex write and asynchronous pipe failures settle requests immediately without assuming an exit', async () => {
    const fake = pipe();
    const failures: Error[] = [];

    const transport = new CodexTransport({
        ...launch,
        spawn: fake.spawn,
        onFrame: () => undefined,
        onError: (error) => failures.push(error),
        onExit: () => undefined
    });

    const pending = transport.request('initialize', {}).catch((error: unknown) => error);
    fake.error();
    expect(await pending).toBeInstanceOf(Error);
    expect(failures[0]?.message).toContain('asynchronous pipe failure');
    const written = fake.writes.length;
    await expect(transport.request('turn/start', {})).rejects.toThrow('Codex stdin is closed');
    expect(() => transport.respond('approval', {})).toThrow('Codex stdin is closed');
    expect(() => transport.notify('initialized', {})).toThrow('Codex stdin is closed');
    expect(fake.writes.length).toBe(written);
    expect(transport.alive).toBe(true);
    await fake.exit();
});

test('a Codex write that fails is the last one that reaches the pipe', async () => {
    const fake = pipe();
    const transport = new CodexTransport({ ...launch, spawn: fake.spawn, onFrame: () => undefined, onExit: () => undefined });
    fake.break();
    await expect(transport.request('initialize', {})).rejects.toThrow('broken pipe');
    await expect(transport.request('initialize', {})).rejects.toThrow('Codex stdin is closed');
    expect(() => transport.respondError(1, -32601, 'no')).toThrow('Codex stdin is closed');
    expect(fake.writes).toHaveLength(1);
    await fake.exit();
});

test('Codex acknowledges its submitted prompt and rejects an undelivered approval answer without killing native work', async () => {
    const fake = pipe(fakeCodexWith({}));
    const events: BackendEvent[] = [];

    const backend = new CodexBackend(
        { ...launch, selection: codexProvider.catalog.normalize(undefined), spawn: fake.spawn },
        { onEvent: (event) => events.push(event) },
        { client: DEFAULT_CODEX_CLIENT }
    );

    await backend.start();
    backend.sendTurn({ promptId: 'codex-prompt', text: 'tool: true', preamble: null, attachments: [], mentions: [], skills: [] });
    await flush();
    expect(events).toContainEqual({ type: 'turn.accepted', promptId: 'codex-prompt' });
    const approval = events.find((event) => event.type === 'approval.requested');
    expect(approval?.type).toBe('approval.requested');

    if (approval?.type !== 'approval.requested') {
        throw new Error('The fake did not request approval');
    }

    fake.break();
    expect(backend.respondApproval(approval.requestId, 'allow')).toBe(false);
    expect(events).toContainEqual({ type: 'request.withdrawn', requestId: approval.requestId });
    expect(events).toContainEqual({ type: 'failed', message: 'broken pipe', processAlive: true });
    expect(backend.respondApproval(approval.requestId, 'allow')).toBe(false);
    expect(backend.running).toBe(true);
    await fake.exit();
});

test('Codex sends native steering with the exact active turn id', async () => {
    const frames: Array<{ method: string; params: Record<string, unknown> }> = [];

    const fake = inProcess((io) => {
        const program = fakeCodexWith({})(io);

        return {
            onLine: (line) => {
                const frame = JSON.parse(line);

                if (frame.method) {
                    frames.push(frame);
                }

                program.onLine(line);
            }
        };
    });

    const backend = new CodexBackend(
        { ...launch, selection: codexProvider.catalog.normalize(undefined), spawn: fake.spawn },
        { onEvent: () => undefined },
        { client: DEFAULT_CODEX_CLIENT }
    );
    await backend.start();
    backend.sendTurn({ text: 'slow', preamble: null, attachments: [], mentions: [], skills: [] });
    await flush();
    expect(await backend.steerTurn({ text: 'change direction', preamble: 'Read notes.md', attachments: [], mentions: ['notes.md'], skills: [] })).toBe(true);
    const steer = frames.find((frame) => frame.method === 'turn/steer')!;
    expect(steer.params.expectedTurnId).toBeString();
    expect(steer.params.input).toMatchObject([{ type: 'text', text: 'Read notes.md\n\nchange direction' }]);
    backend.interrupt();
    await flush();
    await backend.dispose();
});

test('Codex leaves a steer it refuses during a compact turn to wait, instead of failing the send', async () => {
    const fake = inProcess((io) => {
        const program = fakeCodexWith({})(io);

        return {
            onLine: (line) => {
                const frame = JSON.parse(line);

                if (frame.method === 'turn/steer') {
                    io.out({ id: frame.id, error: { code: -32600, message: 'cannot steer a compact turn' } });

                    return;
                }

                program.onLine(line);
            }
        };
    });

    const backend = new CodexBackend(
        { ...launch, selection: codexProvider.catalog.normalize(undefined), spawn: fake.spawn },
        { onEvent: () => undefined },
        { client: DEFAULT_CODEX_CLIENT }
    );
    await backend.start();
    backend.sendTurn({ text: 'slow', preamble: null, attachments: [], mentions: [], skills: [] });
    await flush();
    expect(await backend.steerTurn({ text: 'after the fold', preamble: null, attachments: [], mentions: [], skills: [] })).toBe(false);
    backend.interrupt();
    await flush();
    await backend.dispose();
});

test('Codex gives up on an app-server that never answers its handshake, and ends it', async () => {
    jest.useFakeTimers();
    const fake = inProcess(() => ({ onLine: () => undefined }));
    const backend = new CodexBackend(
        { ...launch, selection: codexProvider.catalog.normalize(undefined), spawn: fake.spawn },
        { onEvent: () => undefined },
        { client: DEFAULT_CODEX_CLIENT }
    );
    const started = backend.start().catch((error: Error) => error);
    jest.advanceTimersByTime(59_999);
    expect(backend.running).toBe(true);
    jest.advanceTimersByTime(1);
    expect((await started) as Error).toMatchObject({ message: 'initialize failed: Codex did not answer in 60 seconds' });
    expect(backend.running).toBe(false);
    expect(await fake.started[0]!.exited).toBeNull();
});

test('a Codex chat whose app-server never answers starts it once more, then fails its turn', async () => {
    jest.useFakeTimers();
    const fake = inProcess(() => ({ onLine: () => undefined }));

    const session = new ChatSession({
        info: { ...info(), provider: 'codex', selection: codexProvider.catalog.normalize(undefined) },
        provider: codexProvider,
        env: () => ({}),
        spawn: fake.spawn,
        emit: () => undefined,
        persist: () => undefined,
        persistSoon: () => undefined
    });

    const { turnId } = session.send('hello');
    await flush();
    jest.advanceTimersByTime(60_000);
    await flush();
    expect(fake.started).toHaveLength(2);
    expect(session.thread.get(turnId)).toMatchObject({ kind: 'turn', state: 'running' });
    expect(session.thread.list().at(-1)).toMatchObject({
        kind: 'note',
        level: 'warning',
        text: 'Codex did not finish starting in time, so it starts once more.'
    });

    jest.advanceTimersByTime(60_000);
    await flush();
    expect(fake.started).toHaveLength(2);
    expect(session.thread.get(turnId)).toMatchObject({ kind: 'turn', state: 'error' });
    expect(session.thread.list().at(-1)).toMatchObject({ kind: 'note', level: 'error', text: 'initialize failed: Codex did not answer in 60 seconds' });
    expect(session.running).toBe(false);
    expect(await fake.started[1]!.exited).toBeNull();
    await session.dispose();
});

test('a Codex chat whose app-server answers on its second start runs the send there', async () => {
    jest.useFakeTimers();
    const answering = fakeCodexWith({});
    let launches = 0;
    const fake = inProcess((io) => (++launches === 1 ? { onLine: () => undefined } : answering(io)));

    const session = new ChatSession({
        info: { ...info(), provider: 'codex', selection: codexProvider.catalog.normalize(undefined) },
        provider: codexProvider,
        env: () => ({}),
        spawn: fake.spawn,
        emit: () => undefined,
        persist: () => undefined,
        persistSoon: () => undefined
    });

    const { turnId } = session.send('hello');
    await flush();
    jest.advanceTimersByTime(60_000);
    await flush();
    expect(fake.started).toHaveLength(2);
    expect(session.thread.get(turnId)).toMatchObject({ kind: 'turn', state: 'done' });
    expect(session.thread.list().filter((item) => item.kind === 'user')).toHaveLength(1);
    expect(session.thread.list().findLast((item) => item.kind === 'assistant')).toMatchObject({ text: expect.stringContaining('hello') });
    await session.dispose();
});

test('a Codex app-server that exits before it starts shows what it said on stderr once', async () => {
    const fake = inProcess(fakeCodexWith({ exitBeforeInit: 'error: unknown flag --listen' }));

    const session = new ChatSession({
        info: { ...info(), provider: 'codex', selection: codexProvider.catalog.normalize(undefined) },
        provider: codexProvider,
        env: () => ({}),
        spawn: fake.spawn,
        emit: () => undefined,
        persist: () => undefined,
        persistSoon: () => undefined
    });

    const { turnId } = session.send('hello');
    await fake.started[0]!.exited;
    await flush();
    expect(fake.started).toHaveLength(1);
    expect(session.thread.get(turnId)).toMatchObject({ kind: 'turn', state: 'error' });
    expect(session.thread.list().filter((item) => item.kind === 'note')).toEqual([
        expect.objectContaining({ level: 'error', text: 'Codex exited with code 1\n\n```\nerror: unknown flag --listen\n```' })
    ]);
    expect(session.info.status).toBe('error');
    expect(session.running).toBe(false);
    await session.dispose();
});

test('Codex keeps a thread it could not resume in time instead of starting another', async () => {
    jest.useFakeTimers();
    const methods: string[] = [];

    const fake = inProcess((io) => ({
        onLine: (line) => {
            const frame = JSON.parse(line);
            methods.push(frame.method);

            if (frame.method === 'initialize') {
                io.out({ id: frame.id, result: {} });
            }
        }
    }));

    const events: BackendEvent[] = [];

    const backend = new CodexBackend(
        { ...launch, resume: 'thread-1', selection: codexProvider.catalog.normalize(undefined), spawn: fake.spawn },
        { onEvent: (event) => events.push(event) },
        { client: DEFAULT_CODEX_CLIENT }
    );

    const started = backend.start().catch((error: Error) => error);
    await flush();
    jest.advanceTimersByTime(60_000);
    expect((await started) as Error).toMatchObject({ message: 'thread/resume failed: Codex did not answer in 60 seconds' });
    expect(methods).toEqual(['initialize', 'initialized', 'thread/resume']);
    expect(events).toEqual([]);
});

/* A process whose stdout the test writes in raw chunks, cut wherever it likes. */
function rawStdout() {
    let stdout: ReadableStreamDefaultController<Uint8Array> | null = null;

    let exit: (code: number | null) => void = () => undefined;

    const spawn = (options: ChatSpawnOptions): ChatProcess => {
        exit = options.onExit;

        return {
            pid: 4242,
            stdin: { write: () => 0, flush: () => 0, end: () => 0 },
            stdout: new ReadableStream<Uint8Array>({
                start: (controller) => {
                    stdout = controller;
                }
            }),
            kill: () => undefined
        };
    };

    return {
        spawn,
        chunk: (bytes: Uint8Array) => stdout?.enqueue(bytes),
        end: () => {
            stdout?.close();
            exit(0);
        }
    };
}

test('a frame cut over several chunks, in the middle of a character, reads as one frame', async () => {
    const frame = `${JSON.stringify({ method: 'item/agentMessage/delta', params: { delta: 'héllo 😀 wörld' } })}\n`;
    const bytes = new TextEncoder().encode(`${frame}${frame}`);
    const emoji = bytes.indexOf(0xf0);
    const cli = rawStdout();
    const frames: unknown[] = [];
    const transport = new CodexTransport({ ...launch, spawn: cli.spawn, onFrame: (received) => frames.push(received), onExit: () => undefined });

    for (const [start, end] of [
        [0, 5],
        [5, emoji + 2],
        [emoji + 2, bytes.length - 3],
        [bytes.length - 3, bytes.length]
    ] as const) {
        cli.chunk(bytes.slice(start, end));
        await flush();
    }

    expect(frames).toEqual([JSON.parse(frame), JSON.parse(frame)]);
    expect(transport.alive).toBe(true);
    cli.end();
});

test('a Codex frame past the line limit is dropped and reported, and the frames after it still arrive', async () => {
    const cli = rawStdout();
    const frames: unknown[] = [];
    const failures: Error[] = [];

    const transport = new CodexTransport({
        ...launch,
        spawn: cli.spawn,
        onFrame: (received) => frames.push(received),
        onError: (error) => failures.push(error),
        onExit: () => undefined
    });

    const pending = transport.request('thread/start', {}).catch((error: Error) => error);
    cli.chunk(new Uint8Array(MAX_LINE_LENGTH + 1).fill(0x61));
    cli.chunk(new TextEncoder().encode(`\n${JSON.stringify({ method: 'after', params: {} })}\n`));
    await flush();

    expect(failures.map((error) => error.message)).toEqual([
        'Lost the connection to Codex: Codex wrote a frame of more than 64 million characters, which was dropped'
    ]);
    expect(((await pending) as Error).message).toContain('which was dropped');
    expect(frames).toEqual([{ method: 'after', params: {} }]);
    cli.end();
});

describe('a turn that goes quiet', () => {
    const quietNotes = (session: ChatSession) => session.thread.list().filter((item) => item.kind === 'note' && item.text.startsWith('No word from the agent'));

    function codexSession(clock: ManualClock) {
        const fake = pipe(fakeCodexWith({}));

        const session = new ChatSession({
            info: { ...info(), provider: 'codex', selection: codexProvider.catalog.normalize(undefined) },
            provider: codexProvider,
            clock,
            env: () => ({}),
            spawn: fake.spawn,
            emit: () => undefined,
            persist: () => undefined,
            persistSoon: () => undefined
        });

        return { fake, session };
    }

    const retrying = { method: 'error', params: { error: { message: 'Reconnecting... 2/5' }, willRetry: true } };

    test('a Codex turn silent after a retry gets one note after three minutes and stays open', async () => {
        const clock = new ManualClock();
        const { fake, session } = codexSession(clock);
        const { turnId } = session.send('slow');
        await flush();
        fake.out(retrying);
        await flush();
        clock.advance(3 * 60_000 - 1);
        expect(quietNotes(session)).toEqual([]);
        expect(session.quietNoted).toBe(false);
        clock.advance(1);
        expect(quietNotes(session)).toMatchObject([{ turnId, level: 'warning' }]);
        expect(session.quietNoted).toBe(true);
        clock.advance(10 * 60_000);
        expect(quietNotes(session)).toHaveLength(1);
        expect(session.thread.get(turnId)).toMatchObject({ state: 'running' });
        expect(session.info.activeTurnId).toBe(turnId);
        await session.dispose();
    });

    test('word from Codex after the retry leaves the turn without a note', async () => {
        const clock = new ManualClock();
        const { fake, session } = codexSession(clock);
        session.send('slow');
        await flush();
        fake.out(retrying);
        await flush();
        clock.advance(60_000);
        fake.out({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { last: { totalTokens: 10 } } } });
        await flush();
        clock.advance(10 * 60_000);
        expect(quietNotes(session)).toEqual([]);
        await session.dispose();
    });

    test('an ACP prompt that gets no frame at all gets one note after three minutes', async () => {
        const clock = new ManualClock();
        const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: acpCatalog });

        // The fake, except that a prompt goes unanswered.
        const fake = inProcess((io) => {
            const program = fakeAcp(io);

            return { onLine: (line) => (JSON.parse(line).method === 'session/prompt' ? undefined : program.onLine(line)) };
        });

        const session = new ChatSession({
            info: { ...info(), provider: 'example', selection: provider.catalog.normalize(undefined) },
            provider,
            clock,
            env: () => ({}),
            spawn: fake.spawn,
            emit: () => undefined,
            persist: () => undefined,
            persistSoon: () => undefined
        });

        const { turnId } = session.send('hello');

        for (let i = 0; i < 20; i++) {
            await flush();
        }

        clock.advance(3 * 60_000);
        expect(quietNotes(session)).toMatchObject([{ turnId }]);
        expect(session.info.activeTurnId).toBe(turnId);
        await session.dispose();
    });
});
