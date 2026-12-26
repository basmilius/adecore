import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { flush } from '../chat/chat-session.fixture.test.ts';
import steerCapture from '../chat/fixtures/codex-0.177.1-steer-stop.json';
import { inProcess } from '../testing/fake-cli.ts';
import { fakeCodexWith } from '../testing/fake-codex.ts';
import { codexProvider } from '../testing/providers.ts';
import type { BackendEvent, BackendLaunch } from './backend.ts';
import { CodexBackend } from './codex-backend.ts';
import { DEFAULT_CODEX_CLIENT } from './codex-transport.ts';

const launch: BackendLaunch = {
    command: ['codex'],
    cwd: '/tmp',
    env: {},
    selection: codexProvider.catalog.normalize(undefined),
    modelName: 'Codex',
    runtimeMode: 'supervised',
    resume: null,
    generation: 1,
    instructions: null,
    resumeNote: null
};

test('a Codex that exits before it answers initialize fails the start with its stderr and exit code', async () => {
    const fake = inProcess(fakeCodexWith({ exitBeforeInit: 'Error: unknown flag --listen' }));
    const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: () => undefined }, { client: DEFAULT_CODEX_CLIENT });
    const failure = await backend.start().catch((error: Error) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('Error: unknown flag --listen');
    expect((failure as Error).message).toContain('code 1');
    expect(backend.running).toBe(false);
});

test('a signal from outside that killed Codex is named in its exit', async () => {
    const events: BackendEvent[] = [];
    const fake = inProcess(fakeCodexWith({}));
    const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: (event) => events.push(event) }, { client: DEFAULT_CODEX_CLIENT });
    await backend.start();
    fake.started[0]!.killBy('SIGKILL');
    await flush();

    expect(events.at(-1)).toEqual({ type: 'exit', exitCode: null, signal: 'SIGKILL' });
});

test('a thread on Codex 0.166.0 turns the plan tool on, and one on an unknown version leaves its config alone', async () => {
    const threadConfig = async (version: string | null): Promise<unknown> => {
        const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
        const fake = inProcess(fakeCodexWith({ requests }));
        const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: () => undefined }, { client: DEFAULT_CODEX_CLIENT, version });
        await backend.start();
        await backend.dispose();

        return requests.find((request) => request.method === 'thread/start')?.params.config;
    };

    expect(await threadConfig('0.166.0')).toEqual({ 'tools.update_plan.enabled': true });
    expect(await threadConfig(null)).toBeUndefined();
});

test("a delegated chat's new thread says it is a subagent's from Codex 0.129.0 on, and a person's chat or a resume does not", async () => {
    const sentThreadSource = async (version: string | null, extra: Partial<BackendLaunch>): Promise<unknown[]> => {
        const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
        const fake = inProcess(fakeCodexWith({ requests }));
        const backend = new CodexBackend({ ...launch, ...extra, spawn: fake.spawn }, { onEvent: () => undefined }, { client: DEFAULT_CODEX_CLIENT, version });
        await backend.start();
        await backend.dispose();

        return requests
            .filter((request) => request.method === 'thread/start' || request.method === 'thread/resume')
            .map((request) => request.params.threadSource);
    };

    expect(await sentThreadSource('0.129.0', { subagent: true })).toEqual(['subagent']);
    expect(await sentThreadSource('0.128.9', { subagent: true })).toEqual([undefined]);
    expect(await sentThreadSource('0.166.0', {})).toEqual([undefined]);
    expect(await sentThreadSource('0.166.0', { subagent: true, resume: 'thread-1' })).toEqual([undefined]);
});

test('a turn sends the cyber program model/list offers, standard first, from Codex 0.156.0 on, and none for a model without the list', async () => {
    const sentProgram = async (model: string, version: string): Promise<unknown> => {
        const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
        const fake = inProcess(fakeCodexWith({ requests, cyberPrograms: { 'gpt-cyber': ['daybreakBlue', 'standard'], 'gpt-red': ['daybreakRed'] } }));
        const selection = { ...launch.selection, model };
        const backend = new CodexBackend({ ...launch, selection, spawn: fake.spawn }, { onEvent: () => undefined }, { client: DEFAULT_CODEX_CLIENT, version });
        await backend.start();
        backend.sendTurn({ text: 'hello', preamble: null, attachments: [], mentions: [], skills: [] });
        await flush();
        await backend.dispose();

        return requests.find((request) => request.method === 'turn/start')?.params.cyberAccessProgram;
    };

    expect(await sentProgram('gpt-cyber', '0.156.0')).toBe('standard');
    expect(await sentProgram('gpt-red', '0.166.0')).toBe('daybreakRed');
    expect(await sentProgram('gpt-plain', '0.166.0')).toBeUndefined();
    expect(await sentProgram('gpt-cyber', '0.155.0')).toBeUndefined();
});

test('Codex keeps local images in upload order and counts a path-only HEIC before them', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'codex-images-'));
    const photo = { id: 'a', name: 'photo.heic', mime: 'image/heic', size: 8, path: '/a.heic' };
    const first = { id: 'b', name: 'shot.png', mime: 'image/png', size: 8, path: join(folder, 'b.png') };
    const second = { ...first, id: 'c', path: join(folder, 'c.png') };
    const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
    const fake = inProcess(fakeCodexWith({ requests }));
    const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: () => undefined }, { client: DEFAULT_CODEX_CLIENT });
    const input = { preamble: null, attachments: [photo, first, second], mentions: [], skills: [] };

    try {
        for (const image of [first, second]) {
            writeFileSync(image.path, Buffer.from('iVBORw0KGgo=', 'base64'));
        }

        await backend.start();
        backend.sendTurn({ ...input, text: 'Compare [Image #3] and [Image #2]' });
        await flush();
        const images = [
            { type: 'localImage', path: first.path },
            { type: 'localImage', path: second.path }
        ];
        expect(requests.find((request) => request.method === 'turn/start')?.params.input).toEqual([
            {
                type: 'text',
                text: `Compare [Image #3] and [Image #2]\n\nAttached files:\n- [Image #1] /a.heic (photo.heic)\n- [Image #2] ${first.path} (shot.png)\n- [Image #3] ${second.path} (shot.png)`,
                text_elements: []
            },
            ...images
        ]);

        backend.sendTurn({ ...input, text: 'slow', attachments: [] });
        await flush();
        expect(await backend.steerTurn({ ...input, text: 'Check [Image #1]', attachments: [photo] })).toBe(true);
        expect(await backend.steerTurn({ ...input, text: '[Image #4]' })).toBe(true);
        expect(requests.filter((request) => request.method === 'turn/steer').map((request) => request.params.input)).toEqual([
            [{ type: 'text', text: 'Check [Image #1]\n\nAttached files:\n- [Image #1] /a.heic (photo.heic)', text_elements: [] }],
            [
                {
                    type: 'text',
                    text: `[Image #4]\n\nAttached files:\n- /a.heic (photo.heic)\n- ${first.path} (shot.png)\n- ${second.path} (shot.png)`,
                    text_elements: []
                },
                ...images
            ]
        ]);
    } finally {
        await backend.dispose();
        rmSync(folder, { recursive: true, force: true });
    }
});

test('Codex names a labeled file by its path, counted apart from the pictures it sends as local images', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'codex-files-'));
    const pdf = { id: 'p', name: 'spec.pdf', mime: 'application/pdf', size: 8, path: '/spec.pdf' };
    const shot = { id: 'b', name: 'shot.png', mime: 'image/png', size: 8, path: join(folder, 'b.png') };
    const notes = { id: 'n', name: 'notes.txt', mime: 'text/plain', size: 8, path: '/notes.txt' };
    const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
    const fake = inProcess(fakeCodexWith({ requests }));
    const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: () => undefined }, { client: DEFAULT_CODEX_CLIENT });
    const input = { preamble: null, attachments: [pdf, shot, notes], mentions: [], skills: [] };

    try {
        writeFileSync(shot.path, Buffer.from('iVBORw0KGgo=', 'base64'));
        await backend.start();
        backend.sendTurn({ ...input, text: 'Check [File #2] against [Image #1]' });
        await flush();
        expect(requests.find((request) => request.method === 'turn/start')?.params.input).toEqual([
            {
                type: 'text',
                text: `Check [File #2] against [Image #1]\n\nAttached files:\n- [File #1] /spec.pdf (spec.pdf)\n- [Image #1] ${shot.path} (shot.png)\n- [File #2] /notes.txt (notes.txt)`,
                text_elements: []
            },
            { type: 'localImage', path: shot.path }
        ]);

        backend.sendTurn({ ...input, text: 'slow', attachments: [] });
        await flush();
        expect(await backend.steerTurn({ ...input, text: 'Only [File #1]' })).toBe(true);
        expect(await backend.steerTurn({ ...input, text: '\\[File #1]' })).toBe(true);
        expect(requests.filter((request) => request.method === 'turn/steer').map((request) => request.params.input)).toEqual([
            [
                {
                    type: 'text',
                    text: `Only [File #1]\n\nAttached files:\n- [File #1] /spec.pdf (spec.pdf)\n- ${shot.path} (shot.png)\n- [File #2] /notes.txt (notes.txt)`,
                    text_elements: []
                },
                { type: 'localImage', path: shot.path }
            ],
            [
                {
                    type: 'text',
                    text: `\\[File #1]\n\nAttached files:\n- /spec.pdf (spec.pdf)\n- ${shot.path} (shot.png)\n- /notes.txt (notes.txt)`,
                    text_elements: []
                },
                { type: 'localImage', path: shot.path }
            ]
        ]);
    } finally {
        await backend.dispose();
        rmSync(folder, { recursive: true, force: true });
    }
});

test('a server request whose handling throws gets an internal error reply, and the chat fails as before', async () => {
    const errorReplies: Record<string, unknown>[] = [];
    const fake = inProcess(fakeCodexWith({ errorReplies }));
    const events: BackendEvent[] = [];
    let settle: () => void = () => undefined;

    const failed = new Promise<void>((resolve) => {
        settle = resolve;
    });

    const host = {
        onEvent: (event: BackendEvent) => {
            if (event.type === 'approval.requested') {
                throw new Error('the host choked on the request');
            }

            events.push(event);

            if (event.type === 'failed') {
                settle();
            }
        }
    };

    const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, host, { client: DEFAULT_CODEX_CLIENT });
    await backend.start();
    backend.sendTurn({ text: 'danger: rm -rf build', preamble: null, attachments: [], mentions: [], skills: [] });
    await failed;

    expect(errorReplies).toEqual([{ id: 0, error: { code: -32603, message: expect.stringContaining('the host choked on the request') } }]);
    expect(events.find((event) => event.type === 'failed')).toMatchObject({ message: expect.stringContaining('the host choked on the request') });
    await backend.dispose();
});

test('a host that throws on an event held behind an image hears of the failure, and of every event after it', async () => {
    const events: BackendEvent[] = [];
    let release: () => void = () => undefined;

    const held = new Promise<void>((resolve) => {
        release = resolve;
    });

    const fake = inProcess(fakeCodexWith({}));

    const backend = new CodexBackend(
        {
            ...launch,
            spawn: fake.spawn,
            saveGeneratedImage: async () => {
                await held;

                throw new Error('No room');
            }
        },
        {
            onEvent: (event) => {
                if (event.type === 'text.done') {
                    throw new Error('the host choked on the text');
                }

                events.push(event);
            }
        },
        { client: DEFAULT_CODEX_CLIENT }
    );

    await backend.start();
    backend.sendTurn({ text: 'image:png', preamble: null, attachments: [], mentions: [], skills: [] });
    await flush();
    release();
    await flush();
    expect(events.some((event) => event.type === 'turn.done')).toBe(true);
    expect(events.findLast((event) => event.type === 'failed')).toEqual({ type: 'failed', message: 'the host choked on the text', processAlive: true });
    await backend.dispose();
});

test('a Stop ends a goal command where it is, and Codex starts no turn on the goal', async () => {
    const run = async (stopOn: (event: BackendEvent) => boolean) => {
        const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
        const events: BackendEvent[] = [];
        const fake = inProcess(fakeCodexWith({ requests }));

        const backend: CodexBackend = new CodexBackend(
            { ...launch, spawn: fake.spawn },
            {
                onEvent: (event) => {
                    events.push(event);

                    if (sent && !stopped && stopOn(event)) {
                        stopped = true;
                        backend.interrupt();
                    }
                }
            },
            { client: DEFAULT_CODEX_CLIENT }
        );

        let sent = false;
        let stopped = false;
        await backend.start();
        sent = true;
        backend.sendTurn({ promptId: 'p1', text: '/goal steps:3', preamble: null, attachments: [], mentions: [], skills: [] });
        await flush();
        fake.started[0]?.runLater();
        await flush();
        await backend.dispose();

        return {
            methods: requests.map((request) => request.method),
            goal: events.findLast((event) => event.type === 'goal')?.goal ?? null,
            ends: events.flatMap((event) => (event.type === 'turn.done' ? [event.state] : []))
        };
    };

    const reading = await run((event) => event.type === 'goal');
    expect(reading.methods).not.toContain('turn/start');
    expect(reading).toMatchObject({ goal: null, ends: ['aborted'] });

    const setting = await run((event) => event.type === 'goal' && event.goal !== null);
    expect(setting.methods).not.toContain('turn/start');
    expect(setting).toMatchObject({ goal: { status: 'paused' }, ends: ['aborted'] });

    // Once the turn started, the interrupt is Codex's to answer; no turn follows it.
    for (const late of [
        (event: BackendEvent) => event.type === 'turn.accepted',
        (event: BackendEvent) => event.type === 'goal' && event.goal?.status === 'active'
    ]) {
        const started = await run(late);
        expect(started.methods).toContain('turn/interrupt');
        expect(started.goal).toMatchObject({ status: 'paused' });
        expect(started.ends).toHaveLength(1);
    }
});

test('a terminal left behind by its turn whose process Codex no longer lists ends stopped, while a live one keeps running', async () => {
    const fake = inProcess(fakeCodexWith({}));
    const events: BackendEvent[] = [];
    const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: (event) => events.push(event) }, { client: DEFAULT_CODEX_CLIENT });
    await backend.start();
    backend.sendTurn({ text: 'serve\nserve-lost', preamble: null, attachments: [], mentions: [], skills: [] });

    for (let i = 0; i < 1_000 && !events.some((event) => event.type === 'background.ended'); i++) {
        await flush();
    }

    const started = events.filter((event) => event.type === 'background.started');
    const [live, lost] = started.map((event) => event.ref);
    const lostTask = started[1]?.taskId;

    expect(started).toHaveLength(2);
    expect(events.filter((event) => event.type === 'tool.done' && event.ref === lost)).toEqual([
        { type: 'tool.done', ref: lost ?? '', output: null, state: 'done', stopped: true }
    ]);
    expect(events.filter((event) => event.type === 'background.ended')).toEqual([{ type: 'background.ended', taskId: lostTask ?? '' }]);
    expect(events.some((event) => event.type === 'tool.done' && event.ref === live)).toBe(false);

    fake.started[0]?.runLater();
    await flush();

    expect(events.filter((event) => event.type === 'background.ended')).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: 'background.ended', taskId: started[0]?.taskId ?? '' });
    await backend.dispose();
});

test('a steer on Codex 0.177.1 counts as taken only once Codex echoes its id, as the captured stop and run show', async () => {
    const echoed = (frame: Record<string, unknown>): boolean => {
        const item = (frame.params as { item?: { type?: string; clientId?: unknown } }).item;

        return item?.type === 'userMessage' && item.clientId === 'steer-1';
    };

    // The stop overtook the steer, so Codex wrote no message with its id; the run that went on wrote one.
    expect(steerCapture.stopped.some(echoed)).toBe(false);
    expect(steerCapture.taken.filter(echoed).map((frame) => frame.method)).toEqual(['item/started', 'item/completed']);

    const steer = async (steerEchoes: readonly Record<string, unknown>[], stop: boolean): Promise<{ taken: boolean; sentId: unknown }> => {
        const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
        const fake = inProcess(fakeCodexWith({ requests, steerEchoes }));
        const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: () => undefined }, { client: DEFAULT_CODEX_CLIENT, version: '0.177.1' });
        await backend.start();
        backend.sendTurn({ text: 'slow', preamble: null, attachments: [], mentions: [], skills: [] });
        await flush();
        const answer = backend.steerTurn({ promptId: 'queued-1', text: 'also say BANANA', preamble: null, attachments: [], mentions: [], skills: [] });
        await flush();

        if (stop) {
            backend.interrupt();
        }

        const taken = await answer;
        await backend.dispose();

        return { taken, sentId: requests.find((request) => request.method === 'turn/steer')?.params.clientUserMessageId };
    };

    expect(await steer(steerCapture.taken.filter(echoed), false)).toEqual({ taken: true, sentId: 'queued-1' });
    expect(await steer([], true)).toEqual({ taken: false, sentId: 'queued-1' });
});

test('a steer right after the prompt goes out once Codex named the turn, and never into one that was stopped', async () => {
    const steer = async (stop: boolean): Promise<{ taken: boolean; steers: number }> => {
        const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
        const fake = inProcess(fakeCodexWith({ requests }));
        const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: () => undefined }, { client: DEFAULT_CODEX_CLIENT });
        await backend.start();
        backend.sendTurn({ text: 'slow', preamble: null, attachments: [], mentions: [], skills: [] });
        const answer = backend.steerTurn({ text: 'also say BANANA', preamble: null, attachments: [], mentions: [], skills: [] });

        if (stop) {
            backend.interrupt();
        }

        const taken = await answer;
        await backend.dispose();

        return { taken, steers: requests.filter((request) => request.method === 'turn/steer').length };
    };

    expect(await steer(false)).toEqual({ taken: true, steers: 1 });
    expect(await steer(true)).toEqual({ taken: false, steers: 0 });
});

test('a new thread and a resumed one both name the person as the reviewer, and in auto neither names one', async () => {
    const reviewers = async (extra: Partial<BackendLaunch>): Promise<unknown[]> => {
        const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
        const fake = inProcess(fakeCodexWith({ requests }));
        const options = { client: DEFAULT_CODEX_CLIENT, version: '0.179.0' };
        const backend = new CodexBackend({ ...launch, ...extra, spawn: fake.spawn }, { onEvent: () => undefined }, options);
        await backend.start();
        await backend.dispose();

        return requests
            .filter((request) => (request.method === 'thread/start' && request.params.ephemeral !== true) || request.method === 'thread/resume')
            .map((request) => [request.method, request.params.approvalsReviewer]);
    };

    expect(await reviewers({ runtimeMode: 'auto' })).toEqual([['thread/start', undefined]]);
    expect(await reviewers({ runtimeMode: 'auto', resume: 'thread-1' })).toEqual([['thread/resume', undefined]]);
    expect(await reviewers({ runtimeMode: 'supervised' })).toEqual([['thread/start', 'user']]);
    expect(await reviewers({ runtimeMode: 'supervised', resume: 'thread-1' })).toEqual([['thread/resume', 'user']]);
});

test('a chat that starts before Codex was probed reads the version from the process, and names the person', async () => {
    const reviewer = async (version: string | undefined): Promise<unknown> => {
        const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
        const fake = inProcess(fakeCodexWith({ requests, version }));
        const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: () => undefined }, { client: DEFAULT_CODEX_CLIENT });
        await backend.start();
        await backend.dispose();

        return requests.find((request) => request.method === 'thread/start')?.params.approvalsReviewer;
    };

    expect(await reviewer('0.179.0')).toBe('user');
    expect(await reviewer('0.165.2')).toBeUndefined();
});

test('a chat that moves to auto gets the reviewer Codex picks for a new thread, and keeps the person where Codex picks them', async () => {
    const settings = async (reviewer: 'user' | 'auto_review', runtimeMode: BackendLaunch['runtimeMode']): Promise<unknown[]> => {
        const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
        const threadId = `moved-${reviewer}-${runtimeMode}`;

        const run = async (mode: BackendLaunch['runtimeMode']): Promise<void> => {
            const fake = inProcess(fakeCodexWith({ requests, reviewer }));
            const options = { client: DEFAULT_CODEX_CLIENT, version: '0.179.0' };
            const backend = new CodexBackend({ ...launch, runtimeMode: mode, resume: threadId, spawn: fake.spawn }, { onEvent: () => undefined }, options);
            await backend.start();
            await backend.dispose();
        };

        await run('supervised');
        await run(runtimeMode);

        return requests.filter((request) => request.method === 'thread/settings/update').map((request) => request.params);
    };

    expect(await settings('auto_review', 'auto')).toEqual([{ threadId: 'moved-auto_review-auto', approvalsReviewer: 'auto_review' }]);
    expect(await settings('user', 'auto')).toEqual([]);
    expect(await settings('auto_review', 'auto-accept-edits')).toEqual([]);
});

test('a message that picks a skill never joins the running turn, where Codex would not load it', async () => {
    const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
    const fake = inProcess(fakeCodexWith({ requests }));
    const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: () => undefined }, { client: DEFAULT_CODEX_CLIENT });
    const input = { preamble: null, attachments: [], mentions: [], skills: [] };
    await backend.start();
    backend.sendTurn({ ...input, text: 'slow' });
    await flush();

    expect(await backend.steerTurn({ ...input, text: 'then $review it', skills: ['review'] })).toBe(false);
    expect(requests.some((request) => request.method === 'turn/steer')).toBe(false);
    expect(await backend.steerTurn({ ...input, text: 'explain `$review`', skills: ['review'] })).toBe(true);
    expect(await backend.steerTurn({ ...input, text: 'keep it short' })).toBe(true);
    await backend.dispose();
});

test('stopping subagents interrupts the turn each one runs in its own thread, and nothing once that turn ended', async () => {
    const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
    const events: BackendEvent[] = [];
    const fake = inProcess(fakeCodexWith({ requests, spawnRunsOn: true }));
    const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: (event) => events.push(event) }, { client: DEFAULT_CODEX_CLIENT });
    await backend.start();
    backend.sendTurn({ text: 'spawn agent: edit the docs', preamble: null, attachments: [], mentions: [], skills: [] });
    await flush();

    const started = events.find((event) => event.type === 'task.started');
    const threadId = started?.type === 'task.started' ? started.threadId! : '';

    expect(events.some((event) => event.type === 'turn.done')).toBe(true);
    expect(backend.stopSubagents(['another-thread'])).toEqual([]);
    expect(backend.stopSubagents([threadId])).toEqual([threadId]);
    await flush();
    expect(requests.filter((request) => request.method === 'turn/interrupt').map((request) => request.params)).toEqual([
        { threadId, turnId: expect.stringContaining('turn-') }
    ]);
    expect(events).toContainEqual(expect.objectContaining({ type: 'task.done', ok: false }));
    expect(backend.stopSubagents()).toEqual([]);
    await backend.dispose();
});

test('a subagent Codex will not interrupt is reported as still at work', async () => {
    const events: BackendEvent[] = [];
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    const fake = inProcess(fakeCodexWith({ spawnRunsOn: true, refuseChildInterrupt: 'the worker is still running' }));
    const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: (event) => events.push(event) }, { client: DEFAULT_CODEX_CLIENT });

    try {
        await backend.start();
        backend.sendTurn({ text: 'spawn agent: edit the docs', preamble: null, attachments: [], mentions: [], skills: [] });
        await flush();
        const [threadId] = backend.stopSubagents();
        await flush();

        expect(events).toContainEqual({ type: 'stop.refused', taskId: threadId!, message: expect.stringContaining('the worker is still running') });
    } finally {
        warn.mockRestore();
        await backend.dispose();
    }
});

test('an interrupt Codex refuses for a subagent is logged', async () => {
    const events: BackendEvent[] = [];
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    const fake = inProcess(fakeCodexWith({ spawnRunsOn: true }));
    const backend = new CodexBackend({ ...launch, spawn: fake.spawn }, { onEvent: (event) => events.push(event) }, { client: DEFAULT_CODEX_CLIENT });

    try {
        await backend.start();
        backend.sendTurn({ text: 'spawn agent: edit the docs', preamble: null, attachments: [], mentions: [], skills: [] });
        await flush();
        backend.stopSubagents();
        // The first one ended the turn, so Codex has nothing left to interrupt.
        backend.stopSubagents();
        await flush();

        expect(warn.mock.calls).toEqual([[expect.stringContaining('Codex did not stop the turn of subagent'), expect.stringContaining('no active turn')]]);
        expect(events.some((event) => event.type === 'stop.refused')).toBe(false);
    } finally {
        warn.mockRestore();
        await backend.dispose();
    }
});
