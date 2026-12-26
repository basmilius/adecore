import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ChatAttachment, RuntimeMode } from '@adecore/agent-contracts';
import grokInterject from '../chat/fixtures/grok-1.0.70-interject.json';
import { fakeAcpCapture, recordedCapture, type AcpPromptScript } from '../testing/fake-acp-capture.ts';
import { fakeAcpV2With, type FakeAcpV2Options } from '../testing/fake-acp-v2.ts';
import { fakeAcpWith, type FakeAcpOptions } from '../testing/fake-acp.ts';
import { inProcess, type FakeCli } from '../testing/fake-cli.ts';
import { ManualClock } from '../testing/manual-clock.ts';
import { ACP_PROMPT_LIMITS, createAcpBackend, STOP_DEADLINE_MS, type AcpAgentSpec, type AcpUsageReport } from './acp-backend.ts';
import { AcpProtocol, acpStopWords, type AcpSessionInfo } from './acp-protocol.ts';
import { AcpSubagents } from './acp-subagents.ts';
import type { BackendEvent, BackendLaunch, ChatBackend, TurnInput } from './backend.ts';

type Frame = { id?: unknown; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };

const SPEC: AcpAgentSpec = {
    name: 'Fake',
    modes: { supervised: ['ask'], 'auto-accept-edits': ['edit'], 'full-access': ['yolo'] }
};

const launch: BackendLaunch = {
    command: ['fake-acp'],
    cwd: '/tmp',
    env: {},
    selection: { model: 'fake-small', options: {} },
    modelName: 'Fake small',
    runtimeMode: 'supervised',
    resume: null,
    generation: 1,
    instructions: null,
    resumeNote: null
};

function turn(text: string): TurnInput {
    return { promptId: `prompt-${text}`, text, preamble: null, attachments: [], mentions: [], skills: [] };
}

function run(options: FakeAcpOptions = {}, overrides: Partial<BackendLaunch> = {}, spec: AcpAgentSpec = SPEC, agent: FakeCli = fakeAcpWith(options)) {
    const sent: Frame[] = [];
    const events: BackendEvent[] = [];
    const waiters: Array<{ match(event: BackendEvent): boolean; resolve(event: BackendEvent): void }> = [];

    const fake = inProcess((io) => {
        const program = agent(io);

        return {
            onLine: (line) => {
                sent.push(JSON.parse(line) as Frame);
                program.onLine(line);
            }
        };
    });

    const backend: ChatBackend = createAcpBackend(spec)(
        { ...launch, ...overrides, spawn: fake.spawn },
        {
            onEvent: (event) => {
                events.push(event);

                for (const waiter of waiters.splice(0)) {
                    if (waiter.match(event)) {
                        waiter.resolve(event);
                    } else {
                        waiters.push(waiter);
                    }
                }
            }
        }
    );

    const next = <T extends BackendEvent['type']>(type: T, match: (event: Extract<BackendEvent, { type: T }>) => boolean = () => true) => {
        const fits = (event: BackendEvent): boolean => event.type === type && match(event as Extract<BackendEvent, { type: T }>);

        const raised = events.find(fits);

        if (raised) {
            return Promise.resolve(raised as Extract<BackendEvent, { type: T }>);
        }

        return new Promise<Extract<BackendEvent, { type: T }>>((resolve) => {
            waiters.push({ match: fits, resolve: (event) => resolve(event as Extract<BackendEvent, { type: T }>) });
        });
    };

    return { backend, events, sent, started: fake.started, next, methods: () => sent.flatMap((frame) => (frame.method ? [frame.method] : [])) };
}

function sessionOf(events: BackendEvent[]): string {
    const session = events.find((event) => event.type === 'session');

    return session?.type === 'session' ? (session.agentSessionId ?? '') : '';
}

test('a turn opens a session, carries the instructions in front of the first prompt and ends on the prompt response', async () => {
    const fake = run({}, { instructions: 'Be brief.' });
    await fake.backend.start();
    expect(fake.methods()).toEqual(['initialize', 'session/new']);
    const client = { name: 'agents', title: 'Agents', version: '0.1.0' };

    // The newest version, in the keys of both: an agent of version 1 reads `clientInfo` and `clientCapabilities`.
    expect(fake.sent[0]).toMatchObject({
        jsonrpc: '2.0',
        params: {
            protocolVersion: 2,
            // A sign-in for a terminal is asked for in the way of either version.
            clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, subagents: {}, auth: { terminal: true } },
            clientInfo: client,
            info: client,
            capabilities: { auth: { terminal: {} } }
        }
    });
    // Copilot's opt-in events mean nothing to another agent.
    expect(fake.sent[0]?.params).not.toHaveProperty(['clientCapabilities', '_meta']);
    expect(fake.events[0]).toMatchObject({ type: 'session', model: 'fake-small', effectiveRuntimeMode: 'supervised', permissionMode: 'ask' });
    fake.backend.sendTurn(turn('hello'));
    const done = await fake.next('turn.done');
    expect(done).toEqual({ type: 'turn.done', promptId: 'prompt-hello', costUsd: 0.01, state: 'done' });
    expect(fake.events.find((event) => event.type === 'text.done')).toMatchObject({ text: 'echo: Be brief.\n\nhello' });
    expect(fake.events.some((event) => event.type === 'thinking.done')).toBe(true);
    expect(fake.events.find((event) => event.type === 'usage')).toEqual({ type: 'usage', contextTokens: 1200, contextWindow: 200000, costUsd: 0.01 });
    fake.backend.sendTurn(turn('again'));
    await fake.next('turn.done', (event) => event.promptId === 'prompt-again');
    expect(fake.events.filter((event) => event.type === 'text.done').at(-1)).toMatchObject({ text: 'echo: again' });
    await fake.backend.dispose();
});

test('a message that goes on under its id after a thought keeps its earlier text', async () => {
    const fake = run();
    await fake.backend.start();
    fake.backend.sendTurn(turn('continued'));
    await fake.next('turn.done');
    const message = fake.events.filter((event) => 'ref' in event && event.ref === 'message-m1');

    // The thread appends each delta to the item and takes the text of a `text.done` as the whole item.
    expect(message).toEqual([
        { type: 'text.delta', ref: 'message-m1', text: 'First. ' },
        { type: 'text.done', ref: 'message-m1', text: 'First. ' },
        { type: 'text.delta', ref: 'message-m1', text: 'Second.' },
        { type: 'text.done', ref: 'message-m1', text: 'First. Second.' },
        { type: 'text.final', ref: 'message-m1' }
    ]);

    await fake.backend.dispose();
});

test('a turn whose response reports usage hands it to the spec, with the session, folder and model it ran in', async () => {
    const reports: AcpUsageReport[] = [];
    const usage = { totalTokens: 1500, inputTokens: 1100, outputTokens: 400, thoughtTokens: 50, cachedReadTokens: 1000 };
    const fake = run({ turnUsage: usage }, { selection: { model: 'fake-large', options: {} } }, { ...SPEC, onUsage: (report) => reports.push(report) });
    await fake.backend.start();
    fake.backend.sendTurn(turn('hello'));
    await fake.next('turn.done');

    expect(reports).toEqual([
        { sessionId: sessionOf(fake.events), cwd: '/tmp', model: 'fake-large', input: 100, cacheRead: 1000, cacheWrite: 0, output: 400, reasoning: 50 }
    ]);

    await fake.backend.dispose();
});

test('a turn without usage reports nothing', async () => {
    const reports: AcpUsageReport[] = [];
    const fake = run({}, {}, { ...SPEC, onUsage: (report) => reports.push(report) });
    await fake.backend.start();
    fake.backend.sendTurn(turn('hello'));
    await fake.next('turn.done');
    expect(reports).toEqual([]);
    await fake.backend.dispose();
});

test('a permission request becomes an approval, and the answer goes back as the option the agent offered', async () => {
    const fake = run();
    await fake.backend.start();
    fake.backend.sendTurn(turn('tool: ls'));
    const approval = await fake.next('approval.requested');
    expect(approval).toMatchObject({ toolName: 'Bash', input: { command: 'ls' }, description: 'Run ls', canAllowAlways: true });
    expect(fake.backend.respondApproval(approval.requestId, 'allow-always')).toBe(true);
    expect(fake.backend.respondApproval(approval.requestId, 'allow')).toBe(false);
    await fake.next('turn.done');
    expect(fake.sent.find((frame) => frame.method === undefined)).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'always' } } });
    expect(fake.events.find((event) => event.type === 'tool.done')).toEqual({ type: 'tool.done', ref: 'call-1', output: 'ran ls (always)', state: 'done' });
    await fake.backend.dispose();
});

test('a denial goes back as the reject option and the call fails', async () => {
    const fake = run();
    await fake.backend.start();
    fake.backend.sendTurn(turn('tool: rm -rf build'));
    const approval = await fake.next('approval.requested');
    fake.backend.respondApproval(approval.requestId, 'deny');
    await fake.next('turn.done');
    expect(fake.events.find((event) => event.type === 'tool.done')).toMatchObject({ state: 'error', output: 'rejected' });
    await fake.backend.dispose();
});

for (const [runtimeMode, prompt, asks] of [
    ['full-access', 'tool: ls', false],
    ['auto-accept-edits', 'edit: notes.md', false],
    ['auto-accept-edits', 'tool: ls', true]
] as Array<[RuntimeMode, string, boolean]>) {
    test(`an agent without modes in ${runtimeMode} ${asks ? 'still asks' : 'is answered by the backend'} for "${prompt}"`, async () => {
        const fake = run({ modes: [] }, { runtimeMode });
        await fake.backend.start();
        expect(fake.events[0]).not.toHaveProperty('permissionMode');
        fake.backend.sendTurn(turn(prompt));

        if (asks) {
            await fake.next('approval.requested');
            expect(fake.events.some((event) => event.type === 'turn.done')).toBe(false);
        } else {
            await fake.next('turn.done');
            expect(fake.events.some((event) => event.type === 'approval.requested')).toBe(false);
            expect(fake.sent.find((frame) => frame.method === undefined)).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'once' } } });
        }

        await fake.backend.dispose();
    });
}

const RUIMTE_LIKE: BackendLaunch['mcpServers'] = [
    { name: 'own', url: 'http://127.0.0.1:4210/mcp', headers: { Authorization: 'Bearer token' }, allowTools: true },
    { name: 'events', url: 'http://127.0.0.1:9000/sse', transport: 'sse' }
];

test('every session request names the MCP servers over a transport the agent takes, and leaves the rest out with a note', async () => {
    const fake = run({ mcp: { http: true } }, { mcpServers: RUIMTE_LIKE });
    await fake.backend.start();
    expect(fake.sent.find((frame) => frame.method === 'session/new')?.params?.mcpServers).toEqual([
        { type: 'http', name: 'own', url: 'http://127.0.0.1:4210/mcp', headers: [{ name: 'Authorization', value: 'Bearer token' }] }
    ]);
    expect(fake.events[0]).toEqual({ type: 'note', level: 'warning', text: 'Fake takes no MCP servers over SSE, so it runs without events.' });
    const sessionId = sessionOf(fake.events);
    await fake.backend.dispose();

    const resumed = run({ mcp: { http: true, sse: true } }, { resume: sessionId, generation: 2, mcpServers: RUIMTE_LIKE });
    await resumed.backend.start();
    expect(resumed.sent.find((frame) => frame.method === 'session/load')?.params?.mcpServers).toHaveLength(2);
    expect(resumed.events.some((event) => event.type === 'note')).toBe(false);
    await resumed.backend.dispose();
});

test('a server that names a token variable carries the value of that variable in its header', async () => {
    const servers: BackendLaunch['mcpServers'] = [{ name: 'own', url: 'http://127.0.0.1:4210/mcp', tokenVariable: 'OWN_TOKEN', allowTools: true }];
    const fake = run({ mcp: { http: true } }, { env: { OWN_TOKEN: 'secret' }, mcpServers: servers });
    await fake.backend.start();
    expect(fake.sent.find((frame) => frame.method === 'session/new')?.params?.mcpServers).toEqual([
        { type: 'http', name: 'own', url: 'http://127.0.0.1:4210/mcp', headers: [{ name: 'Authorization', value: 'Bearer secret' }] }
    ]);
    await fake.backend.dispose();
});

test('an agent that needs a flag to run the tools of a server gets it on its line for each server that allows its tools', async () => {
    const fake = run({ mcp: { http: true } }, { mcpServers: RUIMTE_LIKE }, { ...SPEC, allowToolsArgs: (name) => [`--allow-tool=${name}`] });
    await fake.backend.start();
    expect(fake.started[0]?.argv).toEqual(['--allow-tool=own']);
    await fake.backend.dispose();
});

test('an agent without HTTP gets no servers and still starts', async () => {
    const fake = run({}, { mcpServers: RUIMTE_LIKE });
    await fake.backend.start();
    expect(fake.sent.find((frame) => frame.method === 'session/new')?.params?.mcpServers).toEqual([]);
    expect(fake.events.filter((event) => event.type === 'note')).toHaveLength(2);
    expect(fake.events.some((event) => event.type === 'session')).toBe(true);
    await fake.backend.dispose();
});

test('a tool of a server passed with allowTools runs without an approval in supervised mode', async () => {
    const fake = run({ mcp: { http: true } }, { mcpServers: RUIMTE_LIKE });
    await fake.backend.start();
    fake.backend.sendTurn(turn('mcp: own node_new'));
    await fake.next('turn.done');
    expect(fake.events.some((event) => event.type === 'approval.requested')).toBe(false);
    expect(fake.sent.find((frame) => frame.method === undefined)).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'once' } } });
    await fake.backend.dispose();
});

test('a Grok tool of a server whose name holds __ is matched against the whole name', async () => {
    const fake = run({ mcp: { http: true } }, { mcpServers: [{ name: 'own__events', url: 'http://127.0.0.1:4210/mcp', allowTools: true }] });
    await fake.backend.start();
    fake.backend.sendTurn(turn('use_tool: own__events__delete'));
    await fake.next('turn.done');
    expect(fake.events.some((event) => event.type === 'approval.requested')).toBe(false);
    await fake.backend.dispose();
});

for (const [label, servers, prompt] of [
    ['a server of its own configuration under another name', [{ name: 'own', url: 'http://127.0.0.1:4210/mcp', allowTools: true }], 'mcp: other node_new'],
    ['a server passed without allowTools', [{ name: 'own', url: 'http://127.0.0.1:4210/mcp' }], 'mcp: own node_new'],
    ['a server the agent could not take', [{ name: 'own', url: 'http://127.0.0.1:4210/mcp', transport: 'sse', allowTools: true }], 'mcp: own node_new'],
    ['a server Grok names with one more __ part', [{ name: 'own__events', url: 'http://127.0.0.1:4210/mcp', allowTools: true }], 'use_tool: own__delete']
] as Array<[string, BackendLaunch['mcpServers'], string]>) {
    test(`a tool of ${label} still asks`, async () => {
        const fake = run({ mcp: { http: true } }, { mcpServers: servers });
        await fake.backend.start();
        fake.backend.sendTurn(turn(prompt));
        await fake.next('approval.requested');
        expect(fake.sent.some((frame) => frame.method === undefined)).toBe(false);
        await fake.backend.dispose();
    });
}

for (const names of [
    ['own', 'own'],
    ['own', 'own__events']
]) {
    test(`a launch with the MCP servers ${names.join(' and ')} is refused, as a tool name could belong to either`, async () => {
        const servers = names.map((name, index) => ({ name, url: 'http://127.0.0.1:4210/mcp', allowTools: index === 0 }));
        const fake = run({ mcp: { http: true } }, { mcpServers: servers });
        await expect(fake.backend.start()).rejects.toThrow(`MCP servers "${names[0]}" and "${names[1]}" cannot both go along`);
        expect(fake.sent).toEqual([]);
    });
}

test('a cancel ends a running turn on the response the agent sends after it', async () => {
    const fake = run();
    await fake.backend.start();
    fake.backend.sendTurn(turn('slow'));
    await fake.next('text.delta');
    fake.backend.interrupt();
    expect(await fake.next('turn.done')).toEqual({ type: 'turn.done', promptId: 'prompt-slow', costUsd: 0.01, state: 'aborted' });
    expect(fake.methods().at(-1)).toBe('session/cancel');
    await fake.backend.dispose();
});

test('a cancel answers an open permission request as cancelled and withdraws it', async () => {
    const fake = run();
    await fake.backend.start();
    fake.backend.sendTurn(turn('tool: ls'));
    const approval = await fake.next('approval.requested');
    fake.backend.interrupt();
    expect(await fake.next('turn.done')).toMatchObject({ state: 'aborted' });
    expect(fake.events).toContainEqual({ type: 'request.withdrawn', requestId: approval.requestId });
    expect(fake.sent.find((frame) => frame.method === undefined)).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } });
    expect(fake.backend.respondApproval(approval.requestId, 'allow')).toBe(false);
    await fake.backend.dispose();
});

test("a steer reaches Grok's running tool as `_x.ai/interject`, and the same turn finishes the tool and follows the message without a cancel", async () => {
    const grok: AcpAgentSpec = { name: 'Grok', kind: 'grok', modes: { supervised: ['default'] }, steer: 'interject' };
    const fake = run({}, { selection: { model: 'grok-4.7', options: {} } }, grok, fakeAcpCapture(recordedCapture(grokInterject)));
    const message = 'While that runs: end your reply with the word banana.';
    await fake.backend.start();
    fake.backend.sendTurn(turn('Run the shell command `sleep 15` once and wait for it.'));
    const tool = await fake.next('tool.started');
    expect(await fake.backend.steerTurn?.(turn(message))).toBe(true);
    expect(await fake.next('turn.done')).toMatchObject({ state: 'done' });

    const toolDone = fake.events.findIndex((event) => event.type === 'tool.done' && event.ref === tool.ref);
    const reply = fake.events.findLastIndex((event) => event.type === 'text.done');

    expect(fake.sent).toContainEqual(expect.objectContaining({ method: '_x.ai/interject', params: { sessionId: 'grok-session-1', text: message } }));
    expect(fake.methods()).not.toContain('session/cancel');
    expect(fake.events[toolDone]).toMatchObject({ state: 'done' });
    expect(fake.events[reply]).toMatchObject({ text: expect.stringMatching(/banana$/) });
    expect(toolDone).toBeLessThan(reply);
    expect(fake.events.filter((event) => event.type === 'turn.done')).toHaveLength(1);
    await fake.backend.dispose();
});

// The host's quiet watch gives the note, nothing stops the agent.
test('an agent whose prompts go silent has the quiet watch start again after each update, but not while a call runs or a request waits', async () => {
    const types = (events: readonly BackendEvent[]) => events.map((event) => event.type);
    const silent = run({}, {}, { ...SPEC, silentPrompts: true });
    await silent.backend.start();
    silent.events.length = 0;
    silent.backend.sendTurn(turn('slow'));
    await silent.next('text.delta');

    expect(types(silent.events).slice(-2)).toEqual(['text.delta', 'quiet.watch']);

    silent.backend.interrupt();
    await silent.next('turn.done');
    silent.events.length = 0;
    silent.backend.sendTurn(turn('tool: ls'));
    const asked = await silent.next('approval.requested');
    const waiting = types(silent.events);

    expect(waiting.slice(waiting.indexOf('tool.started'))).not.toContain('quiet.watch');

    silent.backend.respondApproval(asked.requestId, 'allow');
    await silent.next('turn.done');
    const answered = types(silent.events);

    expect(answered.slice(answered.indexOf('tool.started'), answered.indexOf('tool.done'))).not.toContain('quiet.watch');
    expect(answered.slice(answered.indexOf('tool.done'))).toContain('quiet.watch');
    await silent.backend.dispose();

    const other = run();
    await other.backend.start();
    other.backend.sendTurn(turn('slow'));
    await other.next('text.delta');
    expect(other.events.at(-1)?.type).toBe('text.delta');
    await other.backend.dispose();
});

test('a text-only interjection names every picture by path, even when the agent accepts image blocks', async () => {
    const grok: AcpAgentSpec = { name: 'Grok', kind: 'grok', modes: { supervised: ['default'] }, steer: 'interject' };
    const fake = run({}, { selection: { model: 'grok-4.7', options: {} } }, grok, fakeAcpCapture(recordedCapture(grokInterject)));
    const shot = { id: 'b', name: 'shot.png', mime: 'image/png', path: '/b.png', size: 8 };
    await fake.backend.start();
    fake.backend.sendTurn(turn('start'));
    await fake.next('tool.started');
    expect(await fake.backend.steerTurn?.({ ...turn('Look at [Image #1]'), preamble: 'Update', attachments: [shot] })).toBe(true);
    await fake.next('turn.done');
    expect(fake.sent.find((frame) => frame.method === '_x.ai/interject')?.params?.text).toBe(
        'Update\n\nLook at [Image #1]\n\nAttached files:\n- [Image #1] /b.png (shot.png)'
    );
    await fake.backend.dispose();
});

test('a steer between prompts, or one the agent refuses, leaves the message for the next turn', async () => {
    const fake = run({}, {}, { ...SPEC, steer: 'interject' });
    await fake.backend.start();
    expect(await fake.backend.steerTurn?.(turn('between turns'))).toBe(false);
    expect(fake.methods()).not.toContain('_x.ai/interject');
    fake.backend.sendTurn(turn('slow'));
    await fake.next('text.delta');
    expect(await fake.backend.steerTurn?.(turn('refused'))).toBe(false);
    expect(fake.methods()).toContain('_x.ai/interject');
    await fake.backend.dispose();
});

describe('a steer into a silent prompt of an agent that steers with another prompt', () => {
    const silentSpec: AcpAgentSpec = { ...SPEC, steer: 'prompt', silentPrompts: true };

    // The first prompt sends no update at all, as agy's does after a failure upstream.
    const silent = (second: AcpPromptScript): FakeCli =>
        fakeAcpCapture({
            sessionId: 'silent-session',
            initialize: { protocolVersion: 1, agentCapabilities: {} },
            sessionNew: { sessionId: 'silent-session' },
            commands: [],
            setConfigOption: {},
            promptUpdates: [],
            promptResponse: { stopReason: 'end_turn' },
            prompts: [{ updates: [], held: true }, second]
        });

    // Refuses every `session/prompt` after the first, the way an agent that takes none while one runs would.
    const refusing = (agent: FakeCli): FakeCli => {
        return (io) => {
            const program = agent(io);
            let prompts = 0;

            return {
                onLine: (line) => {
                    const frame = JSON.parse(line) as Frame;

                    if (frame.method === 'session/prompt' && ++prompts > 1) {
                        io.out({ jsonrpc: '2.0', id: frame.id, error: { code: -32603, message: 'A prompt is already running' } });

                        return;
                    }

                    program.onLine(line);
                }
            };
        };
    };

    const settled = async (steer: Promise<boolean>): Promise<boolean | 'rejected' | 'pending'> => {
        let outcome: boolean | 'rejected' | 'pending' = 'pending';
        steer.then(
            (taken) => {
                outcome = taken;
            },
            () => {
                outcome = 'rejected';
            }
        );

        for (let i = 0; i < 20; i++) {
            await new Promise<void>((resolve) => setImmediate(resolve));
        }

        return outcome;
    };

    test('is taken when the agent answers the silent prompt and goes on with both in one turn', async () => {
        const fake = run(
            {},
            {},
            silentSpec,
            silent({ updates: [{ answer: 0 }, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Both heard.' } }] })
        );
        await fake.backend.start();
        fake.backend.sendTurn(turn('silent'));
        expect(await fake.backend.steerTurn?.(turn('also this'))).toBe(true);
        expect(await fake.next('turn.done')).toMatchObject({ promptId: 'prompt-silent', state: 'done' });
        expect(fake.events.filter((event) => event.type === 'turn.done')).toHaveLength(1);
        expect(fake.events.find((event) => event.type === 'text.done')).toMatchObject({ text: 'Both heard.' });
        await fake.backend.dispose();
    });

    test('a second prompt labels links when the agent takes no image blocks', async () => {
        const fake = run({}, {}, silentSpec, silent({ updates: [{ answer: 0 }] }));
        const shot = { id: 'b', name: 'shot.png', mime: 'image/png', path: '/b.png', size: 8 };
        await fake.backend.start();
        fake.backend.sendTurn(turn('silent'));
        expect(await fake.backend.steerTurn?.({ ...turn('Also [Image #1]'), attachments: [shot] })).toBe(true);
        expect(fake.sent.filter((frame) => frame.method === 'session/prompt').at(-1)?.params?.prompt).toEqual([
            { type: 'text', text: 'Also [Image #1]\n\nAttached files:\n- [Image #1] /b.png (shot.png)' },
            { type: 'resource_link', uri: pathToFileURL(shot.path).href, name: shot.name, mimeType: shot.mime, size: shot.size }
        ]);
        await fake.backend.dispose();
    });

    test('is refused when the agent turns the second prompt down, and the silent turn still ends on a Stop', async () => {
        const clock = new ManualClock();
        const fake = run({}, { clock }, silentSpec, refusing(silent({ updates: [] })));
        await fake.backend.start();
        fake.backend.sendTurn(turn('silent'));
        expect(await fake.backend.steerTurn?.(turn('also this'))).toBe(false);
        expect(fake.events.some((event) => event.type === 'turn.done')).toBe(false);
        fake.backend.interrupt({ byPerson: true });
        clock.advance(STOP_DEADLINE_MS);
        expect(fake.events.filter((event) => event.type === 'turn.done')).toEqual([expect.objectContaining({ promptId: 'prompt-silent', state: 'aborted' })]);
        await fake.backend.dispose();
    });

    // Whether the agent took it before its process went is unknown, so the chat keeps the message for a retry.
    test('that the agent never answers fails as unanswered once a Stop ends the process, and the turn ends once', async () => {
        const clock = new ManualClock();
        const fake = run({}, { clock }, silentSpec, silent({ updates: [], held: true }));
        await fake.backend.start();
        fake.backend.sendTurn(turn('silent'));
        const steer = fake.backend.steerTurn!(turn('also this'));
        expect(await settled(steer)).toBe('pending');

        fake.backend.interrupt({ byPerson: true });
        clock.advance(STOP_DEADLINE_MS);
        expect(await settled(steer)).toBe('rejected');
        expect(fake.events.filter((event) => event.type === 'turn.done')).toEqual([expect.objectContaining({ promptId: 'prompt-silent', state: 'aborted' })]);
        await fake.backend.dispose();
    });
});

test('an agent whose spec names no way to steer leaves the backend without steerTurn, so a message queues', () => {
    expect(run().backend.steerTurn).toBeUndefined();
});

test('an interrupt between turns ends the turn the session opened', async () => {
    const fake = run();
    await fake.backend.start();
    fake.backend.interrupt();
    expect(await fake.next('turn.done')).toEqual({ type: 'turn.done', state: 'aborted', costUsd: 0 });
    await fake.backend.dispose();
});

test('a resume loads the session without replaying its history into the thread, and repeats the resume note', async () => {
    const first = run();
    await first.backend.start();
    const sessionId = sessionOf(first.events);
    first.backend.sendTurn(turn('hello'));
    await first.next('turn.done');
    await first.backend.dispose();

    const second = run({}, { resume: sessionId, generation: 2, instructions: 'Never repeated.', resumeNote: 'Linked context.' });
    await second.backend.start();
    expect(second.methods()).toEqual(['initialize', 'session/load']);
    expect(sessionOf(second.events)).toBe(sessionId);
    second.backend.sendTurn(turn('history?'));
    await second.next('turn.done');
    const texts = second.events.flatMap((event) => (event.type === 'text.done' ? [event.text] : []));
    expect(texts).toEqual(['prompts before: 1']);
    const prompt = second.sent.find((frame) => frame.method === 'session/prompt')?.params?.prompt as Array<{ text: string }>;
    expect(prompt[0]?.text).toBe('Linked context.\n\nhistory?');
    await second.backend.dispose();
});

test('an agent that can resume is resumed rather than loaded', async () => {
    const first = run({ resumeSession: true });
    await first.backend.start();
    const sessionId = sessionOf(first.events);
    await first.backend.dispose();
    const second = run({ resumeSession: true }, { resume: sessionId, generation: 2 });
    await second.backend.start();
    expect(second.methods()).toEqual(['initialize', 'session/resume']);
    await second.backend.dispose();
});

test('a session the agent no longer has, or cannot continue, starts a new one with a note', async () => {
    const gone = run({}, { resume: 'no-such-session' });
    await gone.backend.start();
    expect(gone.methods()).toEqual(['initialize', 'session/load', 'session/new']);
    expect(gone.events[0]).toEqual({
        type: 'session.lost',
        text: 'Fake could not continue its session (session/load failed: Session not found). Started a new one.'
    });
    await gone.backend.dispose();
    const unable = run({ loadSession: false }, { resume: 'any' });
    await unable.backend.start();
    expect(unable.methods()).toEqual(['initialize', 'session/new']);
    expect(unable.events[0]).toEqual({ type: 'session.lost', text: 'Fake cannot continue a session it ran before. Started a new one.' });
    await unable.backend.dispose();
});

/* The fake agent, except that it refuses these session requests with these errors. */
function refusing(refusals: Record<string, { code: number; message: string; data?: unknown }>): FakeCli {
    return (io) => {
        const program = fakeAcpWith({ resumeSession: true })(io);

        return {
            onLine: (line) => {
                const frame = JSON.parse(line) as { id?: unknown; method?: string };
                const error = refusals[frame.method ?? ''];

                if (error === undefined) {
                    program.onLine(line);
                } else {
                    io.out({ jsonrpc: '2.0', id: frame.id, error });
                }
            }
        };
    };
}

test('a session the agent could not read is loaded instead, and only a load that finds none starts a new one', async () => {
    // What agy 1.5.15 answers for a session it does not have (`antigravity-1.5.15-load.json`).
    const unread = { code: -32603, message: 'Failed to read session id-2; retry, or load it with session/load' };
    const first = run();
    await first.backend.start();
    const sessionId = sessionOf(first.events);
    await first.backend.dispose();

    const kept = run({}, { resume: sessionId, generation: 2 }, SPEC, refusing({ 'session/resume': unread }));
    await kept.backend.start();
    expect(kept.methods()).toEqual(['initialize', 'session/resume', 'session/load']);
    expect(sessionOf(kept.events)).toBe(sessionId);
    await kept.backend.dispose();

    const gone = run({}, { resume: 'id-2' }, SPEC, refusing({ 'session/resume': unread }));
    await gone.backend.start();
    expect(gone.methods()).toEqual(['initialize', 'session/resume', 'session/load', 'session/new']);
    expect(gone.events[0]?.type).toBe('session.lost');
    await gone.backend.dispose();
});

test.each([
    [-32603, 'Too many requests, try again later'],
    [-32603, 'MCP server not found'],
    [-32601, 'Method not found']
])('a load refused for another reason (%i %s) fails the start and starts no new session', async (code, message) => {
    const refused = { code, message };
    const fake = run({}, { resume: 'session-1' }, SPEC, refusing({ 'session/resume': refused, 'session/load': refused }));
    expect(await fake.backend.start().catch((error: Error) => error)).toMatchObject({ message: `session/load failed: ${message}` });
    expect(fake.methods()).toEqual(['initialize', 'session/resume', 'session/load']);
    expect(fake.events.filter((event) => event.type !== 'exit')).toEqual([]);
});

test.each([
    { code: -32603, message: 'Session session-1 not found' },
    { code: -32603, message: 'Internal error', data: 'Session does not exist' },
    // Recorded from Grok 1.0.106.
    { code: -32603, message: 'Path not found.', data: { detail: 'No such file or directory (os error 2)', code: 'FS_NOT_FOUND' } }
])('an agent that says in its own way that the session is gone starts a new one (%j)', async (refused) => {
    const fake = run({}, { resume: 'session-1' }, SPEC, refusing({ 'session/resume': refused }));
    await fake.backend.start();
    expect(fake.methods()).toEqual(['initialize', 'session/resume', 'session/new']);
    await fake.backend.dispose();
});

test('the runtime mode picks the agent mode, the selection the model, and the host hears what the session offers', async () => {
    const sessions: AcpSessionInfo[] = [];

    const fake = run(
        {},
        { runtimeMode: 'full-access', selection: { model: 'fake-large', options: {} } },
        { ...SPEC, onSession: (info) => sessions.push(info) }
    );

    await fake.backend.start();

    expect(fake.sent.filter((frame) => frame.method?.startsWith('session/set')).map((frame) => [frame.method, frame.params])).toEqual([
        ['session/set_mode', { sessionId: sessionOf(fake.events), modeId: 'yolo' }],
        ['session/set_config_option', { sessionId: sessionOf(fake.events), configId: 'model', value: 'fake-large' }]
    ]);
    expect(sessions[0]?.models?.models.map((model) => model.id)).toEqual(['fake-small', 'fake-large']);
    expect(fake.events.find((event) => event.type === 'session')).toMatchObject({ model: 'fake-large', permissionMode: 'yolo' });
    fake.backend.sendTurn(turn('mode?'));
    await fake.next('turn.done');
    expect(fake.events.filter((event) => event.type === 'text.done').at(-1)).toMatchObject({ text: 'mode: yolo, model: fake-large' });
    await fake.backend.dispose();
});

test('an effort is set after the model, against the efforts the selected model offers', async () => {
    const fake = run({ reasoningEffort: 'accept' }, { selection: { model: 'fake-large', options: { effort: 'xhigh' } } });
    await fake.backend.start();

    expect(fake.sent.filter((frame) => frame.method === 'session/set_config_option').map((frame) => frame.params)).toEqual([
        { sessionId: sessionOf(fake.events), configId: 'model', value: 'fake-large' },
        { sessionId: sessionOf(fake.events), configId: 'reasoning_effort', value: 'xhigh' }
    ]);
    expect(fake.events.some((event) => event.type === 'note')).toBe(false);
    await fake.backend.dispose();

    const unchanged = run({ reasoningEffort: 'accept' }, { selection: { model: 'fake-small', options: { effort: 'low' } } });
    await unchanged.backend.start();
    expect(unchanged.methods()).not.toContain('session/set_config_option');
    await unchanged.backend.dispose();
});

test('an effort the agent refuses leaves a note and the session starts', async () => {
    const fake = run({ reasoningEffort: 'reject' }, { selection: { model: 'fake-small', options: { effort: 'high' } } });
    await fake.backend.start();

    expect(fake.events).toContainEqual({
        type: 'note',
        level: 'warning',
        text: 'Fake kept its reasoning at Low instead of High.'
    });

    fake.backend.sendTurn(turn('hello'));
    expect(await fake.next('turn.done')).toMatchObject({ state: 'done' });
    await fake.backend.dispose();
});

// Grok over protocol 1, with `_meta.reasoningEfforts` per model; no capture of our own shows it.
test('an effort a model lists in its `_meta` goes on session/set_model for the model switched to, and a refusal leaves a note', async () => {
    const fake = run({ legacyModels: true, reasoningEffort: 'accept' }, { selection: { model: 'fake-large', options: { effort: 'xhigh' } } });
    await fake.backend.start();

    expect(fake.sent.filter((frame) => frame.method === 'session/set_model').map((frame) => frame.params)).toEqual([
        { sessionId: sessionOf(fake.events), modelId: 'fake-large' },
        { sessionId: sessionOf(fake.events), modelId: 'fake-large', _meta: { reasoningEffort: 'xhigh' } }
    ]);
    expect(fake.events.some((event) => event.type === 'note')).toBe(false);
    await fake.backend.dispose();

    const refused = run({ legacyModels: true, reasoningEffort: 'reject' }, { selection: { model: 'fake-small', options: { effort: 'high' } } });
    await refused.backend.start();
    expect(refused.events).toContainEqual({ type: 'note', level: 'warning', text: 'Fake kept its reasoning at Low instead of High.' });
    await refused.backend.dispose();
});

test('models reported the older way are switched with session/set_model, and an unknown one leaves the agent its own', async () => {
    const legacy = run({ legacyModels: true }, { selection: { model: 'fake-large', options: {} } });
    await legacy.backend.start();
    expect(legacy.methods()).toContain('session/set_model');
    await legacy.backend.dispose();
    const unknown = run({}, { selection: { model: 'fake-huge', options: {} }, modelName: 'Fake huge' });
    await unknown.backend.start();
    expect(unknown.methods()).not.toContain('session/set_config_option');
    expect(unknown.events).toContainEqual({ type: 'note', level: 'warning', text: 'Fake does not offer Fake huge. It runs fake-small.' });
    await unknown.backend.dispose();
});

test('a mode wider than the runtime mode, with nothing narrower on offer, refuses to start', async () => {
    const fake = run({ modes: ['yolo'] });
    await expect(fake.backend.start()).rejects.toThrow('Fake runs in yolo, which allows more than supervised, and offers no narrower mode');
    expect(fake.backend.running).toBe(false);
});

test('an agent that needs a login is authenticated with the method the spec names, or fails with the hint', async () => {
    const signed = run({ authMethod: 'token' }, {}, { ...SPEC, authMethod: 'token' });
    await signed.backend.start();
    expect(signed.methods()).toEqual(['initialize', 'session/new', 'authenticate', 'session/new']);
    await signed.backend.dispose();
    const unsigned = run({ authMethod: 'token' }, {}, { ...SPEC, authMethod: null, loginHint: 'Run `fake login` in a terminal.' });
    await expect(unsigned.backend.start()).rejects.toThrow('Fake is not signed in. Run `fake login` in a terminal.');
});

test('an agent the host names no sign-in for is authenticated with the only one it runs itself, never with one of several or one for a terminal', async () => {
    const sole = run({ authMethod: 'browser' });
    await sole.backend.start();
    expect(sole.methods()).toEqual(['initialize', 'session/new', 'authenticate', 'session/new']);
    await sole.backend.dispose();

    const choice = run({ authMethod: 'browser', signIns: [{ id: 'key', name: 'API key', type: 'env_var' }] }, {}, { ...SPEC, loginHint: 'Sign in first.' });
    await expect(choice.backend.start()).rejects.toThrow('Fake is not signed in. Sign in first.');
    expect(choice.methods()).toEqual(['initialize', 'session/new']);

    const terminal = run({ noBrowser: true, signIns: [{ id: 'terminal-login', name: 'Log in', type: 'terminal', args: ['--login'] }] });
    await expect(terminal.backend.start()).rejects.toThrow('Fake is not signed in.');
    expect(terminal.methods()).toEqual(['initialize', 'session/new']);
});

test('an image goes along as an image block, and one that cannot be read refuses the turn', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'acp-image-'));
    const path = join(folder, 'shot.png');
    writeFileSync(path, Buffer.from('iVBORw0KGgo=', 'base64'));
    const image = { id: 'a', name: 'shot.png', mime: 'image/png', path, size: 8 } as unknown as ChatAttachment;
    const fake = run();
    await fake.backend.start();
    fake.backend.sendTurn({ ...turn('look'), attachments: [image] });
    await fake.next('turn.done');
    const prompt = fake.sent.find((frame) => frame.method === 'session/prompt')?.params?.prompt as Array<Record<string, unknown>>;
    expect(prompt.map((block) => block.type)).toEqual(['text', 'image']);
    expect(prompt[1]).toEqual({ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' });
    expect(() => fake.backend.sendTurn({ ...turn('again'), attachments: [{ ...image, path: join(folder, 'gone.png') }] })).toThrow(
        'Could not read attached image "shot.png". Attach it again and retry.'
    );

    await fake.backend.dispose();
    rmSync(folder, { recursive: true, force: true });
});

test('ACP counts every picture but numbers only actual image blocks, leaving embedded paths out', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'acp-labels-'));
    const file = (name: string, mime: string): ChatAttachment => {
        const path = join(folder, name);
        writeFileSync(path, name);

        return { id: name, name, mime, path, size: name.length };
    };

    const photo = file('a.heic', 'image/heic');
    const first = file('b.png', 'image/png');
    const pdf = file('spec.pdf', 'application/pdf');
    const second = file('c.png', 'image/png');
    const sketch = file('d.svg', 'image/svg+xml');
    const prompted = async (text: string): Promise<Array<Record<string, unknown>>> => {
        const fake = run({ embeddedContext: true });
        await fake.backend.start();
        fake.backend.sendTurn({ ...turn(text), attachments: [photo, first, pdf, second, sketch] });
        await fake.next('turn.done');
        await fake.backend.dispose();

        return fake.sent.find((frame) => frame.method === 'session/prompt')?.params?.prompt as Array<Record<string, unknown>>;
    };

    try {
        const plain = await prompted('\\[Image #2]');
        expect(plain[0]?.text).toBe(`\\[Image #2]\n\nAttached files:\n- ${photo.path} (a.heic)\n- ${sketch.path} (d.svg)`);
        const labeled = await prompted('Check [Image #3]');
        expect(labeled[0]?.text).toBe(
            `Check [Image #3]\n\nAttached files:\n- [Image #1] ${photo.path} (a.heic)\n- [Image #2] = image block 1\n- [Image #3] = image block 2\n- [Image #4] ${sketch.path} (d.svg)`
        );
        expect(labeled.map((block) => block.type)).toEqual(['text', 'resource_link', 'image', 'resource', 'image', 'resource_link']);
        expect(labeled.slice(1)).toEqual(plain.slice(1));
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});

test('ACP points a file label at the resource block or the link the file went as, counted apart from the pictures', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'acp-file-labels-'));
    const file = (name: string, mime: string): ChatAttachment => {
        // The name a person gave may hold a line break that no file system on Windows takes, so the copy on disk goes without it.
        const path = join(folder, name.replaceAll('\n', '-'));
        writeFileSync(path, name);

        return { id: name, name, mime, path, size: name.length };
    };

    const notes = file('notes.txt', 'text/plain');
    const shot = file('b.png', 'image/png');
    const pdf = file('spec.pdf', 'application/pdf');
    const sheet = file('data\nrows.xlsx', 'application/vnd.ms-excel');
    const prompted = async (text: string): Promise<Array<Record<string, unknown>>> => {
        const fake = run({ embeddedContext: true });
        await fake.backend.start();
        fake.backend.sendTurn({ ...turn(text), attachments: [notes, shot, pdf, sheet] });
        await fake.next('turn.done');
        await fake.backend.dispose();

        return fake.sent.find((frame) => frame.method === 'session/prompt')?.params?.prompt as Array<Record<string, unknown>>;
    };

    try {
        // Without a label, with an escaped one or with a number too high, the note is the one it always was.
        const plain = await prompted('\\[File #1] and [File #4]');
        expect(plain[0]?.text).toBe(`\\[File #1] and [File #4]\n\nAttached files:\n- ${notes.path} (notes.txt)\n- ${sheet.path} (data\nrows.xlsx)`);

        const files = await prompted('Read [File #2] with [File #1]');
        expect(files[0]?.text).toBe(
            `Read [File #2] with [File #1]\n\nAttached files:\n- [File #1] ${notes.path} (notes.txt)\n- [File #2] = resource block 1\n- [File #3] ${sheet.path} (data rows.xlsx)`
        );

        const both = await prompted('Put [Image #1] into [File #3]');
        expect(both[0]?.text).toBe(
            `Put [Image #1] into [File #3]\n\nAttached files:\n- [File #1] ${notes.path} (notes.txt)\n- [Image #1] = image block 1\n- [File #2] = resource block 1\n- [File #3] ${sheet.path} (data rows.xlsx)`
        );

        // The blocks themselves are the same whatever the text names.
        expect(both.map((block) => block.type)).toEqual(['text', 'resource_link', 'image', 'resource', 'resource_link']);
        expect(both.slice(1)).toEqual(plain.slice(1));
        expect(files.slice(1)).toEqual(plain.slice(1));
        expect(both[3]).toMatchObject({ type: 'resource', resource: { uri: pathToFileURL(pdf.path).href } });
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});

test('a text-only interjection names every labeled file by path', async () => {
    const grok: AcpAgentSpec = { name: 'Grok', kind: 'grok', modes: { supervised: ['default'] }, steer: 'interject' };
    const fake = run({}, { selection: { model: 'grok-4.7', options: {} } }, grok, fakeAcpCapture(recordedCapture(grokInterject)));
    const pdf = { id: 'p', name: 'spec.pdf', mime: 'application/pdf', path: '/spec.pdf', size: 8 };
    const shot = { id: 'b', name: 'shot.png', mime: 'image/png', path: '/b.png', size: 8 };
    await fake.backend.start();
    fake.backend.sendTurn(turn('start'));
    await fake.next('tool.started');
    expect(await fake.backend.steerTurn?.({ ...turn('Read [File #1]'), preamble: 'Update', attachments: [shot, pdf] })).toBe(true);
    await fake.next('turn.done');
    expect(fake.sent.find((frame) => frame.method === '_x.ai/interject')?.params?.text).toBe(
        'Update\n\nRead [File #1]\n\nAttached files:\n- /b.png (shot.png)\n- [File #1] /spec.pdf (spec.pdf)'
    );
    await fake.backend.dispose();
});

test('a PDF goes along whole where the agent takes embedded context, and any other file as a link', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'acp-files-'));
    const file = (name: string, mime: string, bytes: Buffer): ChatAttachment => {
        const path = join(folder, name);
        writeFileSync(path, bytes);

        return { id: name, name, mime, path, size: bytes.length };
    };

    const pdf = file('spec.pdf', 'application/pdf', Buffer.from('%PDF-1.7'));
    const sheet = file('data.xlsx', 'application/vnd.ms-excel', Buffer.from([1, 2, 3]));
    const large = { ...file('large.pdf', 'application/pdf', Buffer.from('%PDF')), size: ACP_PROMPT_LIMITS.pdf + 1 };

    const prompted = async (embeddedContext: boolean): Promise<Array<Record<string, unknown>>> => {
        const fake = run({ embeddedContext });
        await fake.backend.start();
        fake.backend.sendTurn({ ...turn('read these'), attachments: [pdf, sheet, large] });
        await fake.next('turn.done');
        await fake.backend.dispose();

        return fake.sent.find((frame) => frame.method === 'session/prompt')?.params?.prompt as Array<Record<string, unknown>>;
    };

    const link = (attachment: ChatAttachment) => ({
        type: 'resource_link',
        uri: pathToFileURL(attachment.path).href,
        name: attachment.name,
        size: attachment.size,
        mimeType: attachment.mime
    });

    try {
        const embedded = await prompted(true);

        expect(embedded.slice(1)).toEqual([
            {
                type: 'resource',
                resource: { uri: pathToFileURL(pdf.path).href, mimeType: 'application/pdf', blob: Buffer.from('%PDF-1.7').toString('base64') }
            },
            link(sheet),
            link(large)
        ]);
        // Only what the agent has to open itself is also named by its path.
        expect(embedded[0]?.text).toBe(`read these\n\nAttached files:\n- ${sheet.path} (data.xlsx)\n- ${large.path} (large.pdf)`);
        expect((await prompted(false)).slice(1)).toEqual([link(pdf), link(sheet), link(large)]);
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});

test('a crash during a turn is the exit, not a second turn end', async () => {
    const fake = run();
    await fake.backend.start();
    fake.backend.sendTurn(turn('crash'));
    expect(await fake.next('exit')).toMatchObject({ exitCode: 1 });
    expect(fake.events.some((event) => event.type === 'turn.done')).toBe(false);
    expect(fake.backend.running).toBe(false);
});

test('a signal from outside that killed the agent is named in its exit, and in the start it cut short', async () => {
    const killed = run();
    await killed.backend.start();
    killed.backend.sendTurn(turn('slow'));
    killed.started[0]!.killBy('SIGKILL');
    expect(await killed.next('exit')).toEqual({ type: 'exit', exitCode: null, signal: 'SIGKILL' });

    const early = run({}, {}, SPEC, () => ({ onLine: () => undefined }));
    const starting = early.backend.start();
    early.started[0]!.killBy('SIGABRT');
    await expect(starting).rejects.toThrow('initialize failed: Fake was killed by SIGABRT');
});

test('the commands an agent lists before it names the session reach the thread and the spec', async () => {
    const listed: string[][] = [];
    const fake = run({ commands: ['compact', 'goal'] }, {}, { ...SPEC, onCommands: (commands) => listed.push(commands) });
    await fake.backend.start();
    const session = fake.events.findIndex((event) => event.type === 'session' && event.agentSessionId !== null);
    expect(fake.events.slice(session + 1)).toContainEqual({ type: 'session', agentSessionId: null, model: null, slashCommands: ['compact', 'goal'] });
    expect(listed).toEqual([['compact', 'goal']]);
    await fake.backend.dispose();
});

test('compact sends the agent its own command as a prompt where it lists one, and says it cannot where the list has none', async () => {
    const listing = run({ commands: ['compact'] });
    await listing.backend.start();
    listing.backend.compact();
    await listing.next('turn.done');
    const prompt = listing.sent.find((frame) => frame.method === 'session/prompt');
    expect(prompt?.params?.prompt).toEqual([{ type: 'text', text: '/compact' }]);
    await listing.backend.dispose();

    const silent = run({ commands: ['goal'] });
    await silent.backend.start();
    silent.backend.compact();
    expect(silent.events.find((event) => event.type === 'note')).toMatchObject({ text: 'Fake cannot compact its context.' });
    expect(silent.methods()).not.toContain('session/prompt');
    await silent.backend.dispose();
});

test('a compact asked before a loaded session lists its commands waits for the list, and for no longer than a short bound', async () => {
    const first = run();
    await first.backend.start();
    const resume = sessionOf(first.events);
    await first.backend.dispose();

    const clock = new ManualClock();
    const listing = run({ commands: ['compact'], commandsLater: true }, { resume, clock });
    await listing.backend.start();
    listing.backend.compact();
    clock.advance(100);
    expect(listing.methods()).not.toContain('session/prompt');
    listing.started[0]?.runLater();
    await listing.next('turn.done');
    expect(listing.sent.find((frame) => frame.method === 'session/prompt')?.params?.prompt).toEqual([{ type: 'text', text: '/compact' }]);
    expect(listing.events.some((event) => event.type === 'note')).toBe(false);
    await listing.backend.dispose();

    const silentClock = new ManualClock();
    const silent = run({ commandsLater: true }, { resume, clock: silentClock });
    await silent.backend.start();
    silent.backend.compact();
    expect(silent.events.some((event) => event.type === 'note')).toBe(false);
    silentClock.advance(2_000);
    expect(silent.events.find((event) => event.type === 'note')).toMatchObject({ text: 'Fake cannot compact its context.' });
    expect(silent.events.at(-1)).toEqual({ type: 'turn.done', state: 'done', costUsd: 0 });
    expect(silent.methods()).not.toContain('session/prompt');
    await silent.backend.dispose();
});

test('a compact goes out bare, and the context it skipped goes along with the next message', async () => {
    const first = run();
    await first.backend.start();
    const resume = sessionOf(first.events);
    await first.backend.dispose();

    const texts = async (overrides: Partial<BackendLaunch>): Promise<unknown[]> => {
        const fake = run({ commands: ['compact'], commandsLater: true }, { ...overrides, clock: new ManualClock() });
        await fake.backend.start();
        fake.backend.compact();
        fake.started[0]?.runLater();
        await fake.next('turn.done');
        fake.backend.sendTurn(turn('hello'));
        await fake.next('turn.done', (event) => event.promptId === 'prompt-hello');
        await fake.backend.dispose();

        return fake.sent.filter((frame) => frame.method === 'session/prompt').map((frame) => frame.params?.prompt);
    };

    expect(await texts({ resume, resumeNote: 'Linked context.' })).toEqual([
        [{ type: 'text', text: '/compact' }],
        [{ type: 'text', text: 'Linked context.\n\nhello' }]
    ]);
    expect(await texts({ instructions: 'Be brief.' })).toEqual([[{ type: 'text', text: '/compact' }], [{ type: 'text', text: 'Be brief.\n\nhello' }]]);
});

test('a Stop while a compact waits for the list of commands drops the compact', async () => {
    const clock = new ManualClock();
    const fake = run({ commands: ['compact'], commandsLater: true }, { clock });
    await fake.backend.start();
    fake.backend.compact();
    fake.backend.interrupt({ byPerson: true });
    fake.started[0]?.runLater();
    clock.advance(2_000);
    expect(fake.events.filter((event) => event.type === 'turn.done')).toEqual([{ type: 'turn.done', state: 'aborted', costUsd: 0 }]);
    expect(fake.methods()).not.toContain('session/prompt');
    await fake.backend.dispose();
});

test('a model switch the agent failed for another reason than a refusal is tried again at the next start', async () => {
    const fake = run({ configFailures: 1 }, { selection: { model: 'fake-large', options: {} }, modelName: 'Fake large' });
    await fake.backend.start();
    expect(fake.events.find((event) => event.type === 'note')).toMatchObject({
        level: 'warning',
        text: expect.stringContaining('did not switch to Fake large')
    });
    expect(fake.events.find((event) => event.type === 'session')).toMatchObject({ model: 'fake-small' });
    await fake.backend.dispose();

    const sent = fake.sent.length;
    const events = fake.events.length;
    await fake.backend.start();
    expect(fake.sent.slice(sent).filter((frame) => frame.method === 'session/set_config_option')).toMatchObject([
        { params: { configId: 'model', value: 'fake-large' } }
    ]);
    expect(fake.events.slice(events).find((event) => event.type === 'session')).toMatchObject({ model: 'fake-large' });
    await fake.backend.dispose();
});

test('a mentioned text file inside the folder goes along as a resource block where the agent takes embedded context', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'acp-mention-')));
    const cwd = join(base, 'project');
    mkdirSync(join(cwd, 'src'), { recursive: true });
    writeFileSync(join(cwd, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(cwd, 'big.txt'), 'x'.repeat(300 * 1024));
    writeFileSync(join(cwd, 'blob.bin'), Buffer.from([1, 0, 2]));
    writeFileSync(join(base, 'outside.txt'), 'secret');
    const mentions = ['src/a.ts', 'big.txt', 'blob.bin', '../outside.txt', join(base, 'outside.txt'), 'missing.ts', 'src'];

    const prompted = async (embeddedContext: boolean): Promise<Array<Record<string, unknown>>> => {
        const fake = run({ embeddedContext }, { cwd });
        await fake.backend.start();
        fake.backend.sendTurn({ ...turn('read @src/a.ts'), mentions });
        await fake.next('turn.done');
        await fake.backend.dispose();

        return fake.sent.find((frame) => frame.method === 'session/prompt')?.params?.prompt as Array<Record<string, unknown>>;
    };

    try {
        const embedded = await prompted(true);

        expect(embedded).toEqual([
            { type: 'text', text: 'read @src/a.ts' },
            { type: 'resource', resource: { uri: pathToFileURL(join(cwd, 'src', 'a.ts')).href, text: 'export const a = 1;\n' } }
        ]);
        expect(await prompted(false)).toEqual([{ type: 'text', text: 'read @src/a.ts' }]);
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

test('a running session takes another mode, model and effort in place', async () => {
    const fake = run({ reasoningEffort: 'accept' });
    await fake.backend.start();
    const took = await fake.backend.reconfigure!({ selection: { model: 'fake-large', options: { effort: 'xhigh' } }, runtimeMode: 'full-access' });
    expect(took).toBe(true);
    expect(fake.started).toHaveLength(1);
    expect(fake.methods().slice(2)).toEqual(['session/set_mode', 'session/set_config_option', 'session/set_config_option']);
    expect(fake.sent.at(-1)?.params).toMatchObject({ configId: 'reasoning_effort', value: 'xhigh' });
    expect(fake.events.filter((event) => event.type === 'session').at(-1)).toMatchObject({
        model: 'fake-large',
        effectiveRuntimeMode: 'full-access',
        permissionMode: 'yolo'
    });
    fake.backend.sendTurn(turn('mode?'));
    await fake.next('turn.done');
    expect(fake.events.find((event) => event.type === 'text.done')).toMatchObject({ text: 'mode: yolo, model: fake-large' });
    await fake.backend.dispose();
});

test('an agent that lists an option and has no method to set it takes the older request', async () => {
    const fake = run({ noConfigMethod: true });
    await fake.backend.start();
    expect(await fake.backend.reconfigure!({ selection: { model: 'fake-large', options: {} }, runtimeMode: 'supervised' })).toBe(true);
    expect(fake.methods().slice(2)).toEqual(['session/set_config_option', 'session/set_model']);
    expect(fake.sent.at(-1)?.params).toMatchObject({ modelId: 'fake-large' });
    await fake.backend.dispose();
});

test('a model the session does not offer is left to a new process', async () => {
    const fake = run();
    await fake.backend.start();
    expect(await fake.backend.reconfigure!({ selection: { model: 'fake-huge', options: {} }, runtimeMode: 'supervised' })).toBe(false);
    expect(fake.methods()).toEqual(['initialize', 'session/new']);
    await fake.backend.dispose();
});

test('a mode narrowed in place holds for the next request of an agent without modes', async () => {
    const fake = run({ modes: [] }, { runtimeMode: 'full-access' });
    await fake.backend.start();
    expect(await fake.backend.reconfigure!({ selection: launch.selection, runtimeMode: 'supervised' })).toBe(true);
    fake.backend.sendTurn(turn('tool: ls'));
    await fake.next('approval.requested');
    expect(fake.sent.some((frame) => frame.method === undefined)).toBe(false);
    await fake.backend.dispose();
});

test('a request that only offers to allow always is a person’s to answer, also in full access', async () => {
    const fake = run({ modes: [], onlyAllowAlways: true }, { runtimeMode: 'full-access' });
    await fake.backend.start();
    fake.backend.sendTurn(turn('tool: ls'));
    const approval = await fake.next('approval.requested');
    expect(fake.sent.some((frame) => frame.method === undefined)).toBe(false);
    fake.backend.respondApproval(approval.requestId, 'allow');
    await fake.next('turn.done');
    expect(fake.sent.find((frame) => frame.method === undefined)).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'always' } } });
    await fake.backend.dispose();
});

test('accept edits answers an edit only inside the chat’s folders, with symlinks followed', async () => {
    // The native form also spells out a short name of Windows, which is how the backend reads the disk.
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'acp-paths-')));
    const cwd = join(base, 'project');
    const extra = join(base, 'extra');
    mkdirSync(join(cwd, 'src'), { recursive: true });
    mkdirSync(extra);
    mkdirSync(join(base, 'elsewhere'));
    symlinkSync(join(base, 'elsewhere'), join(cwd, 'linked'));

    const reasons: Array<string | undefined> = [];

    const asked = async (path: string): Promise<boolean> => {
        const fake = run({ modes: [] }, { cwd, folders: [extra], runtimeMode: 'auto-accept-edits' });
        await fake.backend.start();
        fake.backend.sendTurn(turn(`edit: ${path}`));
        const event = await Promise.race([fake.next('approval.requested'), fake.next('turn.done')]);
        await fake.backend.dispose();

        if (event.type === 'approval.requested') {
            reasons.push(event.reason);
        }

        return event.type === 'approval.requested';
    };

    try {
        expect(await asked('src/new.md')).toBe(false);
        expect(await asked(join(extra, 'notes.md'))).toBe(false);
        expect(await asked('../elsewhere/notes.md')).toBe(true);
        expect(await asked(join(base, 'elsewhere', 'notes.md'))).toBe(true);
        expect(await asked('linked/notes.md')).toBe(true);
        expect(await asked('linked/../notes.md')).toBe(true);
        expect(await asked('~/notes.md')).toBe(true);
        expect(await asked(pathToFileURL(join(cwd, 'src', 'new.md')).href)).toBe(true);

        const outside = join(base, 'elsewhere', 'notes.md');
        expect(reasons.slice(1, 3)).toEqual([
            `${outside} lies outside this chat's folders.`,
            `linked/notes.md leads to ${outside}, which lies outside this chat's folders.`
        ]);
        expect(reasons.at(-2)).toBe("~/notes.md may lie outside this chat's folders.");
    } finally {
        rmSync(base, { recursive: true, force: true });
    }
});

/* Whether a chat in accept edits, in `/work/project`, asks the person about this call. */
async function askedToEdit(toolCall: Record<string, unknown>): Promise<boolean> {
    const permission = {
        sessionId: 'edit-session',
        toolCall: { toolCallId: 'call-1', title: 'Edit', ...toolCall },
        options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }]
    };

    const agent = fakeAcpCapture({
        sessionId: 'edit-session',
        initialize: { protocolVersion: 1, agentCapabilities: {} },
        sessionNew: { sessionId: 'edit-session' },
        commands: [],
        setConfigOption: {},
        promptUpdates: [{ permission }],
        promptResponse: { stopReason: 'end_turn' }
    });

    const fake = run({}, { cwd: '/work/project', runtimeMode: 'auto-accept-edits' }, SPEC, agent);
    await fake.backend.start();
    fake.backend.sendTurn(turn('edit'));
    const event = await Promise.race([fake.next('approval.requested'), fake.next('turn.done')]);
    await fake.backend.dispose();

    return event.type === 'approval.requested';
}

test('accept edits asks when any path of the request lies outside the chat’s folders', async () => {
    const locations = [{ path: '/work/project/a.ts' }];
    const patchOf = (change: Record<string, unknown>) => [{ type: 'diff', changes: [{ operation: 'move', path: '/work/project/a.ts', ...change }] }];

    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { file_path: 'a.ts', path: 'b.ts', new_path: '' } })).toBe(false);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { file_path: 'a.ts', path: '/work/b.ts' } })).toBe(true);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { edits: [{ filePath: 'a.ts' }, { filePath: '/work/b.ts' }] } })).toBe(true);
    expect(await askedToEdit({ kind: 'move', locations, rawInput: { source: 'a.ts', destination: 'b.ts' } })).toBe(false);
    expect(await askedToEdit({ kind: 'move', locations, rawInput: { source: 'a.ts', destination: '/work/b.ts' } })).toBe(true);
    expect(await askedToEdit({ kind: 'move', content: patchOf({ oldPath: '/work/project/b.ts' }) })).toBe(false);
    expect(await askedToEdit({ kind: 'move', content: patchOf({ oldPath: '/work/b.ts' }) })).toBe(true);
    expect(await askedToEdit({ kind: 'edit', locations, content: [{ type: 'diff', path: '/work/b.ts' }] })).toBe(true);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { file_path: 'a.ts', content: '/work/b.ts' } })).toBe(false);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { changes: { 'a.ts': {}, '/work/b.ts': {} } } })).toBe(true);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { files: [{ name: '/work/b.ts' }] } })).toBe(true);
    expect(await askedToEdit({ kind: 'edit', locations: [...locations, { uri: 'file:///work/b.ts' }] })).toBe(true);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { new_source: `%matplotlib inline\n${'x'.repeat(300)}` } })).toBe(false);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { cwd: '/work/project', path: 'a.ts' } })).toBe(false);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { cwd: 'src', path: 'a.ts' } })).toBe(true);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { edits: [{ cwd: '/work', path: 'a.ts' }] } })).toBe(true);
});

test('accept edits asks for a move unless it names both ends inside the chat’s folders', async () => {
    const locations = [{ path: '/work/project/a.ts' }];

    for (const [source, destination] of [
        ['src', 'dst'],
        ['src', 'dest'],
        ['source', 'target'],
        ['from', 'to'],
        ['old_name', 'new_name'],
        ['oldName', 'newName']
    ] as const) {
        expect(await askedToEdit({ kind: 'move', locations, rawInput: { [source]: 'a.ts', [destination]: 'b.ts' } })).toBe(false);
        expect(await askedToEdit({ kind: 'move', locations, rawInput: { [source]: 'a.ts', [destination]: '/work/b.ts' } })).toBe(true);
    }

    // Two spellings of the same end, and the other end under a name nobody reads.
    expect(await askedToEdit({ kind: 'move', locations, rawInput: { src: 'a.ts', elsewhere: '/work/b.ts' } })).toBe(true);
});

test('accept edits reads the files a patch names', async () => {
    const locations = [{ path: '/work/project/a.ts' }];
    const patch = (...lines: string[]): string => ['*** Begin Patch', '*** Update File: a.ts', ...lines, '*** End Patch'].join('\n');
    const diff = (path: string): string => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`;

    expect(await askedToEdit({ kind: 'edit', locations, rawInput: patch('@@', '-a', '+b') })).toBe(false);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: patch('*** Move to: /work/b.ts') })).toBe(true);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { patch: patch('*** Add File: ../b.ts') } })).toBe(true);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { diff: diff('a.ts') } })).toBe(false);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { diff: diff('a.ts').replaceAll('a/a.ts', '/dev/null') } })).toBe(false);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { diff: `${diff('a.ts')}${diff('../b.ts')}` } })).toBe(true);
    expect(await askedToEdit({ kind: 'edit', locations, rawInput: { diff: 'rename from a.ts\nrename to ../b.ts\n' } })).toBe(true);
});

// Copilot and Grok as their recordings have it, Antigravity by the fields of its own tool.
test('accept edits answers an ordinary edit of Copilot, Grok and Antigravity without asking', async () => {
    const path = '/work/project/src/a.ts';
    const diff = `\ndiff --git a${path} b${path}\ncreate file mode 100644\nindex 0000000..0000000\n--- a/dev/null\n+++ b${path}\n@@ -1,0 +1,1 @@\n+hi\n`;

    for (const rawInput of [
        { path, file_text: 'hi' },
        { fileName: path, diff },
        { variant: 'Write', file_path: path, content: 'hi' },
        { TargetFile: path, CodeContent: 'hi', Overwrite: false },
        // agy 1.6.2 puts the text it replaces in `Target`.
        { Path: path, Target: '    return `~/${name}`;\n', Replacement: '    return name;\n' }
    ]) {
        expect(await askedToEdit({ kind: 'edit', locations: [{ path }], rawInput })).toBe(false);
    }
});

test('a prompt left open past a person’s Stop ends after the deadline, and the process with it', async () => {
    const clock = new ManualClock();
    const fake = run({ ignoresCancel: true }, { clock });
    await fake.backend.start();
    fake.backend.sendTurn(turn('slow'));
    await fake.next('text.delta');
    fake.backend.interrupt({ byPerson: true });
    clock.advance(STOP_DEADLINE_MS - 1);
    expect(fake.events.some((event) => event.type === 'turn.done')).toBe(false);
    clock.advance(1);
    expect(fake.events.find((event) => event.type === 'note')).toEqual({
        type: 'note',
        level: 'warning',
        text: 'Fake did not stop within 15 seconds, so its process was ended. Your next message continues the conversation in a new one.'
    });
    expect(fake.events.slice(-2)).toEqual([
        { type: 'turn.done', promptId: 'prompt-slow', costUsd: 0, state: 'aborted', replaceProcess: true },
        { type: 'exit', exitCode: 0 }
    ]);
    expect(fake.backend.running).toBe(false);
    await fake.backend.dispose();
});

test('a stop nobody pressed never ends the process, however long the prompt stays open', async () => {
    const clock = new ManualClock();
    const fake = run({ ignoresCancel: true }, { clock });
    await fake.backend.start();
    fake.backend.sendTurn(turn('slow'));
    await fake.next('text.delta');
    fake.backend.interrupt();
    clock.advance(STOP_DEADLINE_MS * 10);
    expect(fake.events.some((event) => event.type === 'turn.done' || event.type === 'exit')).toBe(false);
    expect(fake.backend.running).toBe(true);
    await fake.backend.dispose();
});

test('an agent that stops in time keeps its process after the deadline passed', async () => {
    const clock = new ManualClock();
    const fake = run({}, { clock });
    await fake.backend.start();
    fake.backend.sendTurn(turn('slow'));
    await fake.next('text.delta');
    fake.backend.interrupt({ byPerson: true });
    expect(await fake.next('turn.done')).toMatchObject({ state: 'aborted' });
    clock.advance(STOP_DEADLINE_MS);
    expect(fake.events.some((event) => event.type === 'exit')).toBe(false);
    expect(fake.backend.running).toBe(true);
    await fake.backend.dispose();
});

test('an agent that refuses the newer initialize is asked once more for version 1', async () => {
    const fake = run({ refusesNewer: true });
    await fake.backend.start();
    expect(fake.methods()).toEqual(['initialize', 'initialize', 'session/new']);
    expect(fake.sent[1]?.params).toMatchObject({ protocolVersion: 1 });
    expect(fake.sent[1]?.params).not.toHaveProperty('info');
    fake.backend.sendTurn(turn('hello'));
    expect(await fake.next('turn.done')).toMatchObject({ state: 'done' });
    await fake.backend.dispose();
});

function runV2(options: FakeAcpV2Options = {}, overrides: Partial<BackendLaunch> = {}, spec: AcpAgentSpec = SPEC) {
    return run({}, overrides, spec, fakeAcpV2With(options));
}

test('a turn over version 2 ends when the session goes idle, with the usage that update carries', async () => {
    const usage: AcpUsageReport[] = [];
    const fake = runV2({}, {}, { ...SPEC, onUsage: (report) => usage.push(report) });
    await fake.backend.start();
    expect(fake.events[0]).toMatchObject({ type: 'session', model: 'fake-small', effectiveRuntimeMode: 'supervised', permissionMode: 'ask' });
    fake.backend.sendTurn(turn('hello'));
    expect(await fake.next('turn.done')).toEqual({ type: 'turn.done', promptId: 'prompt-hello', costUsd: 0, state: 'done' });
    expect(fake.events.filter((event) => event.type === 'text.done')).toEqual([{ type: 'text.done', ref: 'message-m1', text: 'echo: hello' }]);
    expect(usage).toEqual([
        { input: 20, cacheRead: 0, cacheWrite: 0, output: 10, reasoning: 0, sessionId: sessionOf(fake.events), cwd: '/tmp', model: 'fake-small' }
    ]);
    await fake.backend.dispose();
});

test('a message that came in chunks and then whole reads once', async () => {
    const fake = runV2();
    await fake.backend.start();
    fake.backend.sendTurn(turn('streamed'));
    await fake.next('turn.done');
    expect(fake.events.filter((event) => event.type === 'text.done')).toEqual([{ type: 'text.done', ref: 'message-m1', text: 'one two' }]);
    await fake.backend.dispose();
});

test('a command asked about over version 2 is a call of its own, and what its terminal wrote is its output', async () => {
    const fake = runV2();
    await fake.backend.start();
    fake.backend.sendTurn(turn('run: ls'));
    const approval = await fake.next('approval.requested');
    expect(approval).toMatchObject({ ref: 'call-1', toolName: 'Bash', input: { command: 'ls', cwd: '/tmp' }, description: 'Run ls' });
    expect(fake.backend.respondApproval(approval.requestId, 'allow')).toBe(true);
    await fake.next('turn.done');
    expect(fake.events.find((event) => event.type === 'tool.done')).toMatchObject({ ref: 'call-1', output: 'first\nsecond\n', state: 'done' });
    await fake.backend.dispose();
});

test('the pieces of a call’s output over version 2 are one text', async () => {
    const fake = runV2();
    await fake.backend.start();
    fake.backend.sendTurn(turn('pieces'));
    await fake.next('turn.done');
    expect(fake.events.find((event) => event.type === 'tool.started')).toMatchObject({ name: 'Grep', input: { pattern: 'it' } });
    expect(fake.events.find((event) => event.type === 'tool.done')).toMatchObject({ output: 'found it', state: 'done' });
    await fake.backend.dispose();
});

test('a diff over version 2 shows the files it names with their part of the patch', async () => {
    const fake = runV2();
    await fake.backend.start();
    fake.backend.sendTurn(turn('edit: /tmp/work/notes.md'));
    await fake.next('turn.done');

    expect(fake.events.find((event) => event.type === 'tool.started')).toMatchObject({
        name: 'ApplyPatch',
        input: { summary: '/tmp/work/notes.md', description: 'Edit notes.md' },
        changes: [{ path: '/tmp/work/notes.md', kind: 'update', diff: '@@ -1,2 +1,2 @@\n one\n-two\n+three\n' }]
    });

    await fake.backend.dispose();
});

test('a session over version 2 changes in place, each value sent with its kind', async () => {
    const fake = runV2();
    await fake.backend.start();
    expect(await fake.backend.reconfigure!({ selection: { model: 'fake-large', options: {} }, runtimeMode: 'full-access' })).toBe(true);
    expect(fake.methods().slice(2)).toEqual(['session/set_config_option', 'session/set_config_option']);
    expect(fake.sent.at(-1)?.params).toMatchObject({ configId: 'model', value: 'fake-large', type: 'id' });
    fake.backend.sendTurn(turn('mode?'));
    await fake.next('turn.done');
    expect(fake.events.find((event) => event.type === 'text.done')).toMatchObject({ text: 'mode: yolo, model: fake-large' });
    await fake.backend.dispose();
});

for (const [label, error, ended] of [
    [
        'the reason the agent gives',
        { code: -32603, message: 'Internal error', data: { details: 'No API key.' } },
        { state: 'error', error: 'Internal error: No API key.' }
    ],
    [
        'the limit its error names',
        { code: -32003, message: 'Quota exceeded', data: { resetsAt: '2026-12-25T18:00:00Z' } },
        { state: 'error', error: 'Quota exceeded', limit: { kind: 'usage', resetsAt: Date.UTC(2026, 11, 25, 18) } }
    ],
    ['words of its own where the agent gives no reason', null, { state: 'error', error: 'Fake ended this turn on an error and did not say why.' }]
] as const) {
    test(`a turn that fails over version 2 ends as an error with ${label}`, async () => {
        const fake = runV2();
        await fake.backend.start();
        const prompt = `fail:${error === null ? '' : JSON.stringify(error)}`;
        fake.backend.sendTurn(turn(prompt));
        expect(await fake.next('turn.done')).toEqual({ type: 'turn.done', promptId: `prompt-${prompt}`, costUsd: 0, ...ended });
        expect(fake.events.filter((event) => event.type === 'text.done')).toMatchObject([{ text: 'half a reply' }]);
        expect(fake.backend.running).toBe(true);
        await fake.backend.dispose();
    });
}

test('a stop over version 2 ends the turn on the idle the agent answers it with', async () => {
    const fake = runV2();
    await fake.backend.start();
    fake.backend.sendTurn(turn('slow'));
    await fake.next('quiet.watch');
    fake.backend.interrupt();
    expect(await fake.next('turn.done')).toMatchObject({ promptId: 'prompt-slow', state: 'aborted' });
    await fake.backend.dispose();
});

describe('over version 2, with each prompt left to the test', () => {
    // Every `session/prompt` stays with the test, which sends what the agent would.
    const scripted = async (spec: AcpAgentSpec = SPEC) => {
        const agent = fakeAcpV2With();
        let out: (frame: Record<string, unknown>) => void = () => undefined;

        const fake = run({}, {}, spec, (io) => {
            const program = agent(io);
            out = (frame) => io.out({ jsonrpc: '2.0', ...frame });

            return {
                onLine: (line) => {
                    if ((JSON.parse(line) as Frame).method !== 'session/prompt') {
                        program.onLine(line);
                    }
                }
            };
        });

        await fake.backend.start();
        const root = sessionOf(fake.events);
        const prompts = () => fake.sent.filter((frame) => frame.method === 'session/prompt');

        return {
            ...fake,
            root,
            answer: (index: number, fields: Record<string, unknown>) => out({ id: prompts()[index]?.id, ...fields }),
            update: (update: Record<string, unknown>, sessionId = root) => out({ method: 'session/update', params: { sessionId, update } })
        };
    };

    const running = { sessionUpdate: 'state_update', state: 'running' };
    const idle = { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' };

    test('a refused steer waits for the next turn and leaves the running one open until the session goes idle', async () => {
        const fake = await scripted({ ...SPEC, steer: 'prompt' });
        fake.backend.sendTurn(turn('slow'));
        fake.answer(0, { result: {} });
        fake.update(running);
        const steer = fake.backend.steerTurn!(turn('also this'));
        fake.answer(1, { error: { code: -32000, message: 'busy' } });
        expect(await steer).toBe(false);
        expect(fake.events.some((event) => event.type === 'turn.done')).toBe(false);
        fake.update(idle);
        expect(await fake.next('turn.done')).toMatchObject({ promptId: 'prompt-slow', state: 'done' });
        await fake.backend.dispose();
    });

    test('a refused prompt ends its turn', async () => {
        const fake = await scripted();
        fake.backend.sendTurn(turn('hello'));
        fake.answer(0, { error: { code: -32000, message: 'busy' } });
        expect(await fake.next('turn.done')).toMatchObject({ promptId: 'prompt-hello', state: 'error', error: 'session/prompt failed: busy' });
        await fake.backend.dispose();
    });

    test('the idle of a turn the agent opened itself does not end a prompt that crossed it', async () => {
        const fake = await scripted();
        fake.update(running);
        fake.update({ sessionUpdate: 'agent_message', messageId: 'own', content: [{ type: 'text', text: 'Woke up.' }] });
        await fake.next('text.delta');
        fake.backend.sendTurn(turn('hello'));
        fake.update(idle);
        fake.answer(0, { result: {} });
        fake.update(running);
        fake.update({ sessionUpdate: 'agent_message', messageId: 'reply', content: [{ type: 'text', text: 'Hi.' }] });
        fake.update(idle);
        await fake.next('turn.done');
        expect(fake.events.filter((event) => event.type === 'text.done' || event.type === 'turn.done')).toMatchObject([
            { type: 'text.done', text: 'Woke up.' },
            { type: 'text.done', text: 'Hi.' },
            { type: 'turn.done', promptId: 'prompt-hello', state: 'done' }
        ]);
        await fake.backend.dispose();
    });

    test('a subagent that goes idle does not have a message of its parent read twice', async () => {
        const fake = await scripted();
        fake.backend.sendTurn(turn('delegate'));
        fake.answer(0, { result: {} });
        fake.update(running);
        fake.update({ sessionUpdate: 'subagent_update', sessionId: 'child', title: 'Look around', state: { state: 'running' } });
        fake.update({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'one two' } });
        fake.update(idle, 'child');
        fake.update({ sessionUpdate: 'agent_message', messageId: 'm1', content: [{ type: 'text', text: 'one two' }] });
        fake.update(idle);
        await fake.next('turn.done');
        expect(fake.events.filter((event) => event.type === 'text.done')).toEqual([{ type: 'text.done', ref: 'message-m1', text: 'one two' }]);
        await fake.backend.dispose();
    });
});

test('a sign-in over version 2 goes through auth/login', async () => {
    const fake = runV2({ authMethod: 'login' }, {}, { ...SPEC, authMethod: 'login' });
    await fake.backend.start();
    expect(fake.methods()).toEqual(['initialize', 'session/new', 'auth/login', 'session/new']);
    await fake.backend.dispose();
});

test('a plan in the newer form is a to-do row', async () => {
    const fake = runV2();
    await fake.backend.start();
    fake.backend.sendTurn(turn('plan'));
    await fake.next('turn.done');

    expect(fake.events.find((event) => event.type === 'tool.started')).toMatchObject({
        name: 'TodoWrite',
        input: { todos: [{ content: 'Read the code', status: 'completed', activeForm: 'Read the code', priority: 'high' }] }
    });

    await fake.backend.dispose();
});

test('a subagent in a session of its own is a row with what it did under it', async () => {
    const fake = run();
    await fake.backend.start();
    fake.backend.sendTurn(turn('delegate'));
    await fake.next('turn.done');
    const child = `subagent-${sessionOf(fake.events)}-child`;

    expect(fake.events.filter((event) => 'ref' in event && typeof event.ref === 'string' && event.ref.startsWith(child))).toEqual([
        { type: 'tool.started', ref: child, name: 'Agent', input: { description: 'Look around' }, parentRef: null },
        {
            type: 'tool.started',
            ref: `${child}:call-1`,
            name: 'Read',
            input: { path: 'notes.md', description: 'Read notes.md', file_path: 'notes.md' },
            parentRef: child
        },
        { type: 'tool.done', ref: `${child}:call-1`, output: null, state: 'done' },
        { type: 'text.done', ref: `${child}:message-1`, text: 'Found it.', parentRef: child },
        { type: 'tool.done', ref: child, output: 'Found it.', state: 'done' }
    ]);

    // Only the chat's own session speaks in the thread.
    expect(fake.events.filter((event) => event.type === 'text.done' && !event.parentRef)).toEqual([{ type: 'text.done', ref: 'message-1', text: 'delegated' }]);
    await fake.backend.dispose();
});

test('a subagent whose work failed ends as a failed row with the reason after what it said', () => {
    const subagents = new AcpSubagents(() => new AcpProtocol(1, {}, acpStopWords('Fake')));
    const announce = (state: Record<string, unknown>) =>
        subagents.update('root', { sessionId: 'root', update: { sessionUpdate: 'subagent_update', sessionId: 'child', title: 'Look around', state } });

    announce({ state: 'running' });
    subagents.update('root', { sessionId: 'child', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reading.' } } });
    const ended = announce({ state: 'idle', stopReason: 'error', error: { code: -32603, message: 'Internal error', data: 'No API key.' } });

    expect(ended?.at(-1)).toEqual({ type: 'tool.done', ref: 'subagent-child', output: 'Reading.\n\nInternal error: No API key.', state: 'error' });
});

test('a subagent’s permission request is answered to its own session', async () => {
    const fake = run();
    await fake.backend.start();
    fake.backend.sendTurn(turn('delegate:ask'));
    const approval = await fake.next('approval.requested');
    const child = `subagent-${sessionOf(fake.events)}-child`;
    expect(approval).toMatchObject({ ref: `${child}:call-1`, toolName: 'Read' });
    expect(fake.backend.respondApproval(approval.requestId, 'allow')).toBe(true);
    await fake.next('turn.done');
    expect(fake.sent.at(-1)).toMatchObject({ result: { outcome: { outcome: 'selected', optionId: 'once' } } });
    expect(fake.events.find((event) => event.type === 'tool.done' && event.ref === `${child}:call-1`)).toMatchObject({ state: 'done' });
    await fake.backend.dispose();
});
