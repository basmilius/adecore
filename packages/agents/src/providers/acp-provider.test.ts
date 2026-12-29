import { expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GROK_SCHEMAS } from '../backends/acp-structured-output.ts';
import type { BackendEvent, BackendLaunch } from '../backends/backend.ts';
import { fakeAcp, fakeAcpWith, type FakeAcpOptions } from '../testing/fake-acp.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { UsageScanner } from '../usage/scanner.ts';
import { ACP_CAPABILITIES, createAcpProvider } from './acp-provider.ts';
import { agentDefaultCatalog } from './acp-vendors.ts';
import { ModelCatalog } from './catalog.ts';
import { ProviderRegistry } from './registry.ts';

const catalog = new ModelCatalog({
    defaultModel: 'fake-small',
    profiles: { standard: { options: [], contextWindowTokens: {} } },
    models: [{ slug: 'fake-small', name: 'Fake small', profile: 'standard' }]
});

test('a provider spec becomes a chat provider whose backend speaks ACP', async () => {
    const provider = createAcpProvider({
        kind: 'example',
        name: 'Example',
        command: 'example',
        args: ['agent', 'stdio'],
        catalog,
        capabilities: { reportsCost: true }
    });

    expect(provider.command).toEqual(['example', 'agent', 'stdio']);
    expect(provider.capabilities).toEqual({ ...ACP_CAPABILITIES, reportsCost: true });
    expect(provider.resumeCommand).toBe('');
    expect(() => provider.firstPromptArgs('hello')).toThrow('Example is only available as a chat.');
    const fake = inProcess(fakeAcp);

    const backend = provider.createBackend(launchOn(provider, 'fake-small', fake.spawn), { onEvent: () => undefined });
    await backend.start();
    expect(fake.started[0]?.argv).toEqual(['agent', 'stdio']);
    await backend.dispose();
});

function launchOn(provider: ReturnType<typeof createAcpProvider>, model: string, spawn: BackendLaunch['spawn']): BackendLaunch {
    const selection = provider.catalog.normalize({ model });

    return {
        command: provider.command,
        cwd: '/tmp',
        env: {},
        selection,
        modelName: provider.catalog.nameOf(selection.model),
        runtimeMode: 'supervised',
        resume: null,
        generation: 1,
        instructions: null,
        resumeNote: null,
        ...(spawn ? { spawn } : {})
    };
}

test('takes the models a session reports, so a later chat can pick one', async () => {
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog() });
    const first = inProcess(fakeAcp);
    const backend = provider.createBackend(launchOn(provider, 'default', first.spawn), { onEvent: () => undefined });
    await backend.start();
    await backend.dispose();
    expect(provider.catalog.defaultModel).toBe('fake-small');
    expect(provider.catalog.list().map((model) => [model.slug, model.name])).toEqual([
        ['fake-small', 'Fake small'],
        ['fake-large', 'Fake large']
    ]);

    const sent: string[] = [];

    const second = inProcess((io) => {
        const program = fakeAcp(io);

        return {
            onLine: (line) => {
                sent.push(line);
                program.onLine(line);
            }
        };
    });

    const events: BackendEvent[] = [];
    const chat = provider.createBackend(launchOn(provider, 'fake-large', second.spawn), { onEvent: (event) => events.push(event) });
    await chat.start();
    await chat.dispose();
    expect(sent.some((line) => line.includes('"session/set_config_option"') && line.includes('"fake-large"'))).toBe(true);
    expect(events.find((event) => event.type === 'session')).toMatchObject({ model: 'fake-large' });
});

test('takes the reasoning effort a session reports as the effort option, with its labels and its current value as the default', async () => {
    const withEffort = new ModelCatalog({
        defaultModel: 'default',
        profiles: {
            agent: {
                options: [
                    { id: 'effort', label: 'Reasoning', type: 'select', defaultChoice: 'medium', choices: [{ id: 'medium', label: 'Medium' }] },
                    { id: 'fast', label: 'Fast', type: 'boolean', defaultValue: false }
                ],
                contextWindowTokens: {}
            }
        },
        models: [{ slug: 'default', name: 'Default', profile: 'agent' }]
    });

    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: withEffort });
    const fake = inProcess(fakeAcpWith({ reasoningEffort: 'accept' }));
    const backend = provider.createBackend(launchOn(provider, 'default', fake.spawn), { onEvent: () => undefined });
    await backend.start();
    await backend.dispose();
    const small = provider.catalog.list().find((model) => model.slug === 'fake-small');

    expect(small?.options).toEqual([
        { id: 'fast', label: 'Fast', type: 'boolean', defaultValue: false },
        {
            id: 'effort',
            label: 'Reasoning',
            type: 'select',
            defaultChoice: 'low',
            choices: [
                { id: 'low', label: 'Low', description: 'Answers quickly' },
                { id: 'high', label: 'High' }
            ]
        }
    ]);
    expect(provider.catalog.normalize({ model: 'fake-small' }).options).toEqual({ fast: false, effort: 'low' });
});

test('keeps its own catalog where the agent reports no models or the spec says so', async () => {
    const kept = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), adoptModels: false });
    const fake = inProcess(fakeAcp);
    const backend = kept.createBackend(launchOn(kept, 'default', fake.spawn), { onEvent: () => undefined });
    await backend.start();
    await backend.dispose();
    expect(kept.catalog.list().map((model) => model.slug)).toEqual(['default']);
    expect(agentDefaultCatalog().adopt([], 'default')).toBe(false);
});

test('reads its accounts over ACP unless the spec opts out', () => {
    expect(createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog() }).askAccount).toBeFunction();
    expect(
        createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), accountProbe: false }).askAccount
    ).toBeUndefined();
});

const TURN_USAGE = { totalTokens: 1500, inputTokens: 1100, outputTokens: 400, cachedReadTokens: 1000 };

async function oneTurn(provider: ReturnType<typeof createAcpProvider>): Promise<void> {
    const fake = inProcess(fakeAcpWith({ turnUsage: TURN_USAGE }));

    let done: () => void = () => undefined;

    const ended = new Promise<void>((resolve) => {
        done = resolve;
    });

    const backend = provider.createBackend(launchOn(provider, 'fake-small', fake.spawn), {
        onEvent: (event) => {
            if (event.type === 'turn.done') {
                done();
            }
        }
    });

    await backend.start();
    backend.sendTurn({ promptId: 'p-1', text: 'hello', preamble: null, attachments: [], mentions: [], skills: [] });
    await ended;
    await backend.dispose();
}

test('logs the usage a turn reports to the folder the host names, for the scanner to read as a host log', async () => {
    const base = await mkdtemp(join(tmpdir(), 'acp-usage-'));

    try {
        const folder = join(base, 'example-usage');
        const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), usageLog: folder });
        await oneTurn(provider);
        // The root's provider is whichever the host logs the agent under; any the usage page knows will do here.
        const scanner = new UsageScanner(join(base, 'home'), [{ provider: 'nanogpt', path: folder }]);
        await scanner.scan();

        expect(scanner.records()).toMatchObject([
            { model: 'fake-small', cwd: '/tmp', totals: { calls: 1, input: 100, cacheRead: 1000, cacheWrite: 0, output: 400, reasoning: 0 } }
        ]);
        expect(scanner.records()[0]!.sessionId).not.toBe('');
    } finally {
        await rm(base, { recursive: true, force: true });
    }
});

test('logs nothing for an agent whose own usage files are read', async () => {
    const base = await mkdtemp(join(tmpdir(), 'acp-usage-'));

    try {
        const folder = join(base, 'grok-usage');
        await oneTurn(createAcpProvider({ kind: 'grok', name: 'Grok', command: 'grok', catalog: agentDefaultCatalog(), usageLog: folder }));
        expect(await readdir(base)).toEqual([]);
    } finally {
        await rm(base, { recursive: true, force: true });
    }
});

function memoryStore(initial?: unknown): { load(): unknown; save(value: unknown): void; saved: unknown[] } {
    const saved: unknown[] = initial === undefined ? [] : [initial];

    return {
        saved,
        load: () => saved.at(-1),
        save: (value) => {
            saved.push(JSON.parse(JSON.stringify(value)));
        }
    };
}

async function oneSession(provider: ReturnType<typeof createAcpProvider>, options: Parameters<typeof fakeAcpWith>[0] = {}): Promise<BackendEvent[]> {
    const fake = inProcess(fakeAcpWith(options));
    const events: BackendEvent[] = [];
    const backend = provider.createBackend(launchOn(provider, provider.catalog.defaultModel, fake.spawn), { onEvent: (event) => events.push(event) });
    await backend.start();
    await backend.dispose();

    return events;
}

test('keeps the models a session reported in the host store, so a provider made after a restart offers them at once', async () => {
    const store = memoryStore();
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), catalogStore: store });
    let changes = 0;
    provider.onChange?.(() => changes++);
    await oneSession(provider, { reasoningEffort: 'accept' });
    expect(changes).toBe(1);
    expect(store.saved).toHaveLength(1);
    await oneSession(provider, { reasoningEffort: 'accept' });
    // The same models again change nothing, and are saved only for when they were reported.
    expect(changes).toBe(1);
    expect(store.saved).toHaveLength(2);

    const restarted = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), catalogStore: store });
    expect(restarted.catalog.defaultModel).toBe('fake-small');
    expect(restarted.catalog.list()).toEqual(provider.catalog.list());
});

test('refreshes its models with a session of its own only once the last report is older than the host allows, also after a restart', async () => {
    let now = 1_000;
    const store = memoryStore();
    const spec = { kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), catalogStore: store, now: () => now } as const;
    const provider = createAcpProvider(spec);
    const fake = inProcess(fakeAcp);
    const refresh = { maxAgeMs: 100, spawn: fake.spawn };

    expect(await provider.refreshModels?.(provider.command, {}, refresh)).toBe(true);
    expect(provider.catalog.list().map((model) => model.slug)).toEqual(['fake-small', 'fake-large']);

    now = 1_099;
    expect(await provider.refreshModels?.(provider.command, {}, refresh)).toBe(false);
    expect(await createAcpProvider({ ...spec, catalog: agentDefaultCatalog() }).refreshModels?.(provider.command, {}, refresh)).toBe(false);
    expect(fake.started).toHaveLength(1);

    now = 1_100;
    expect(await provider.refreshModels?.(provider.command, {}, refresh)).toBe(true);
    expect(fake.started).toHaveLength(2);
});

test('a session of its own also tells whether the agent takes a schema, in its own way too', async () => {
    const spec = { kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), outputSchemas: GROK_SCHEMAS } as const;
    const provider = createAcpProvider(spec);
    const known = async (options: FakeAcpOptions) => {
        await provider.refreshModels?.(provider.command, {}, { maxAgeMs: 0, spawn: inProcess(fakeAcpWith(options)).spawn });

        return [provider.structuredOutputKnown?.(), provider.capabilities.structuredOutput];
    };

    expect(await known({ outputSchemas: 'announced' })).toEqual([true, 'turn']);
    expect(await known({ metaVersion: '1.0.44' })).toEqual([false, undefined]);
    expect(await known({ metaVersion: '1.0.45' })).toEqual([true, 'turn']);
});

test('counts a report dated ahead of the clock as none', async () => {
    let now = 5_000;
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), now: () => now });
    const fake = inProcess(fakeAcp);
    await provider.refreshModels?.(provider.command, {}, { maxAgeMs: 100, spawn: fake.spawn });

    now = 1_000;

    expect(await provider.refreshModels?.(provider.command, {}, { maxAgeMs: 100, spawn: fake.spawn })).toBe(true);
});

test('refreshes no models where the spec keeps its catalog or checks no account', () => {
    expect(
        createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), adoptModels: false }).refreshModels
    ).toBeUndefined();
    expect(
        createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), accountProbe: false }).refreshModels
    ).toBeUndefined();
});

test('writes the effort names a store kept in lowercase with a capital, and keeps their ids', () => {
    const effort = {
        id: 'effort',
        label: 'Reasoning',
        type: 'select' as const,
        defaultChoice: 'max',
        choices: [
            { id: 'low', label: 'low' },
            { id: 'max', label: 'max' }
        ]
    };

    const provider = createAcpProvider({
        kind: 'example',
        name: 'Example',
        command: 'example',
        catalog: agentDefaultCatalog(),
        catalogStore: memoryStore({ models: { defaultModel: 'kept', models: [{ slug: 'kept', name: 'Kept' }], options: [effort] } })
    });

    expect(provider.catalog.list()[0]?.options).toContainEqual({
        ...effort,
        choices: [
            { id: 'low', label: 'Low' },
            { id: 'max', label: 'Max' }
        ]
    });
});

test('starts from its own catalog when the store holds nothing it can read or cannot be read at all', () => {
    const garbage = createAcpProvider({
        kind: 'example',
        name: 'Example',
        command: 'example',
        catalog: agentDefaultCatalog(),
        catalogStore: memoryStore({ models: { defaultModel: 'gone', models: [{ slug: 'other', name: 'Other' }], options: [] } })
    });

    expect(garbage.catalog.list().map((model) => model.slug)).toEqual(['default']);

    const failing = createAcpProvider({
        kind: 'example',
        name: 'Example',
        command: 'example',
        catalog: agentDefaultCatalog(),
        catalogStore: {
            load: () => {
                throw new Error('unreadable');
            },
            save: () => undefined
        }
    });

    expect(failing.catalog.list().map((model) => model.slug)).toEqual(['default']);
});

test('the registry passes on the kind of a provider whose models changed', async () => {
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog() });
    const registry = new ProviderRegistry({ providers: [provider], detect: async () => ({ installed: true, version: '1' }), env: {} });
    const kinds: string[] = [];
    const stop = registry.onChange((kind) => kinds.push(kind));
    await oneSession(provider);
    stop();
    expect(kinds).toEqual(['example']);
    expect((await registry.list())[0]?.models.map((model) => model.slug)).toEqual(['fake-small', 'fake-large']);
});

test('gives each adopted model the context window the agent names for it, and keeps it across a restart', async () => {
    const store = memoryStore();
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), catalogStore: store });
    await oneSession(provider, { contextWindows: true, legacyModels: true });
    expect(provider.catalog.contextWindowFor(provider.catalog.normalize({ model: 'fake-small' }))).toBe(128000);
    expect(provider.catalog.contextWindowFor(provider.catalog.normalize({ model: 'fake-large' }))).toBe(1000000);
    const restarted = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), catalogStore: store });
    expect(restarted.catalog.contextWindowFor(restarted.catalog.normalize({ model: 'fake-large' }))).toBe(1000000);
});

test('reports the context window once the agent sent one in a usage update, and remembers that', async () => {
    const store = memoryStore();
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), catalogStore: store });
    const listed = provider.capabilities;
    await oneSession(provider);
    expect(provider.capabilities.reportsContextWindow).toBe(false);
    let changes = 0;
    provider.onChange?.(() => changes++);
    await oneTurn(provider);
    expect(changes).toBe(1);
    expect(listed.reportsContextWindow).toBe(true);
    await oneTurn(provider);
    expect(changes).toBe(1);
    const restarted = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), catalogStore: store });
    expect(restarted.capabilities.reportsContextWindow).toBe(true);

    const overridden = createAcpProvider({
        kind: 'example',
        name: 'Example',
        command: 'example',
        catalog: agentDefaultCatalog(),
        catalogStore: store,
        capabilities: { reportsContextWindow: false }
    });

    expect(overridden.capabilities.reportsContextWindow).toBe(false);
});

test('folds the context with a prompt and sends goals as a command where the agent lists those commands, also after a restart', async () => {
    const store = memoryStore();
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), catalogStore: store });
    expect(provider.capabilities.compaction).toBe('none');
    expect(provider.capabilities.goals).toBeUndefined();
    let changes = 0;
    provider.onChange?.(() => changes++);
    await oneSession(provider, { commands: ['compact', 'goal', 'context'] });
    expect(provider.capabilities).toMatchObject({ compaction: 'prompt', goals: 'command' });
    const restarted = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), catalogStore: store });
    expect(restarted.capabilities).toMatchObject({ compaction: 'prompt', goals: 'command' });

    const before = changes;
    await oneSession(provider, { commands: ['context'] });
    expect(provider.capabilities.compaction).toBe('none');
    expect(provider.capabilities).not.toHaveProperty('goals');
    expect(changes).toBe(before + 1);
});

/* One turn on a fake that copies sessions or not; answers the session the turn ran in. */
async function sessionWithOneTurn(provider: ReturnType<typeof createAcpProvider>, spawn: BackendLaunch['spawn'], resume: string | null = null) {
    const events: BackendEvent[] = [];
    let ended: () => void = () => undefined;
    const done = new Promise<void>((resolve) => (ended = resolve));

    const backend = provider.createBackend(
        { ...launchOn(provider, 'fake-small', spawn), resume },
        {
            onEvent: (event) => {
                events.push(event);

                if (event.type === 'turn.done') {
                    ended();
                }
            }
        }
    );

    await backend.start();
    backend.sendTurn({ promptId: 'p1', text: 'history?', preamble: null, attachments: [], mentions: [], skills: [] });
    await done;
    await backend.dispose();
    const session = events.find((event) => event.type === 'session');
    const said = events.findLast((event) => event.type === 'text.done');

    return { sessionId: session?.type === 'session' ? (session.agentSessionId ?? '') : '', said: said?.type === 'text.done' ? said.text : '' };
}

test('a host that forks shows it, and an agent with session/fork copies a session while no chat runs it', async () => {
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog, forks: true });
    expect(provider.capabilities.fork).toBe(true);
    expect(createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog }).capabilities.fork).toBeUndefined();
    const fake = inProcess(fakeAcpWith({ fork: true, resumeSession: true }));
    const original = await sessionWithOneTurn(provider, fake.spawn);
    const process = { command: provider.command, cwd: '/tmp', env: {}, spawn: fake.spawn };
    const copy = await provider.sessions!.fork(process, { sessionId: original.sessionId, cwd: '/tmp/elsewhere' });
    expect(copy).not.toBeNull();
    expect(copy).not.toBe(original.sessionId);
    // The copy starts with the prompt of the original, which a chat that resumes it goes on after.
    expect((await sessionWithOneTurn(provider, fake.spawn, copy)).said).toBe('prompts before: 1');
    expect(await provider.sessions!.fork(process, { sessionId: 'no-such-session', cwd: '/tmp' })).toBeNull();
});

test('an agent without session/fork is not asked for a copy', async () => {
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog, forks: true });
    const fake = inProcess(fakeAcp);
    const original = await sessionWithOneTurn(provider, fake.spawn);
    expect(
        await provider.sessions!.fork({ command: provider.command, cwd: '/tmp', env: {}, spawn: fake.spawn }, { sessionId: original.sessionId, cwd: '/tmp' })
    ).toBeNull();
});

function effortsOf(provider: ReturnType<typeof createAcpProvider>, slug: string): string[] | undefined {
    const effort = provider.catalog
        .list()
        .find((model) => model.slug === slug)
        ?.options.find((option) => option.id === 'effort');

    return effort?.type === 'select' ? effort.choices.map((choice) => choice.id) : undefined;
}

test('a model keeps the efforts a session showed of it when a later session runs another model, also after a restart', async () => {
    const store = memoryStore();
    const spec = { kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), catalogStore: store } as const;
    const provider = createAcpProvider(spec);
    await oneSession(provider, { reasoningEffort: 'accept' });
    // Only the small model ran, so the large one reads the same efforts until a session shows its own.
    expect(effortsOf(provider, 'fake-small')).toEqual(['low', 'high']);
    expect(effortsOf(provider, 'fake-large')).toEqual(['low', 'high']);

    const fake = inProcess(fakeAcpWith({ reasoningEffort: 'accept' }));
    const backend = provider.createBackend(launchOn(provider, 'fake-large', fake.spawn), { onEvent: () => undefined });
    await backend.start();
    await backend.dispose();
    expect(effortsOf(provider, 'fake-large')).toEqual(['low', 'high', 'xhigh']);
    expect(effortsOf(provider, 'fake-small')).toEqual(['low', 'high']);

    const restarted = createAcpProvider({ ...spec, catalog: agentDefaultCatalog() });
    expect(effortsOf(restarted, 'fake-large')).toEqual(['low', 'high', 'xhigh']);
    expect(effortsOf(restarted, 'fake-small')).toEqual(['low', 'high']);
});

test('an agent that lists the efforts of every model tells them all in one session', async () => {
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog() });
    await oneSession(provider, { reasoningEffort: 'accept', legacyModels: true });
    expect(effortsOf(provider, 'fake-small')).toEqual(['low', 'high']);
    expect(effortsOf(provider, 'fake-large')).toEqual(['low', 'high', 'xhigh']);
});

const TERMINAL_SIGN_IN = { id: 'terminal-login', name: 'Log in', type: 'terminal', args: ['--login'] };

test('learns the sign-in a terminal runs from a signed-out agent, tells its listeners once and keeps it across a restart', async () => {
    const store = memoryStore();
    const spec = {
        kind: 'example',
        name: 'Example',
        command: '/opt/example',
        args: ['acp'],
        catalog: agentDefaultCatalog(),
        catalogStore: store,
        platform: 'darwin'
    } as const;
    const provider = createAcpProvider(spec);
    let changes = 0;
    provider.onChange?.(() => changes++);
    expect(provider.signInCommand?.()).toBeUndefined();

    const fake = inProcess(fakeAcpWith({ noBrowser: true, signIns: [TERMINAL_SIGN_IN] }));
    const refresh = { maxAgeMs: 0, spawn: fake.spawn };
    await provider.refreshModels?.(provider.command, {}, refresh);
    expect(provider.signInCommand?.()).toBe('/opt/example acp --login');
    expect(changes).toBe(1);
    await provider.refreshModels?.(provider.command, {}, refresh);
    expect(changes).toBe(1);

    expect(createAcpProvider({ ...spec, catalog: agentDefaultCatalog() }).signInCommand?.()).toBe('/opt/example acp --login');
});

test('a chat of the agent tells its sign-in too, and an agent that lists none for a terminal has none', async () => {
    const provider = createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), platform: 'darwin' });
    await oneSession(provider, { signIns: [{ id: 'key', name: 'API key', type: 'env_var' }] });
    expect(provider.signInCommand?.()).toBeUndefined();
    await oneSession(provider, { signIns: [TERMINAL_SIGN_IN] });
    expect(provider.signInCommand?.()).toBe('example --login');
});

test('a CLI with a login command of its own offers no sign-in from the agent', () => {
    const home = { env: 'EXAMPLE_HOME', fallback: '.example', loginEnv: [], loginCommand: 'example login' };

    expect(createAcpProvider({ kind: 'example', name: 'Example', command: 'example', catalog: agentDefaultCatalog(), home }).signInCommand).toBeUndefined();
});
