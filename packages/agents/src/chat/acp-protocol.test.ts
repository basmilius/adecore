import { describe, expect, test } from 'bun:test';
import { SUGGESTED_TITLE_LIMIT } from '@adecore/agent-contracts';
import {
    AcpProtocol,
    acpStopWords,
    autoAllows,
    parseInitialize,
    parseSessionInfo,
    promptUsageOf,
    resolveAcpMode,
    runtimeModeOf,
    configStateOf,
    patchChanges,
    toolRow,
    unifiedDiff,
    type AcpModeMap
} from '../backends/acp-protocol.ts';
import type { BackendEvent } from '../backends/backend.ts';
import { ModelCatalog } from '../providers/catalog.ts';
import { probeThread } from './chat-session.fixture.test.ts';
import turnCapture from './fixtures/acp-v1-turn.json';
import grokCompact from './fixtures/grok-1.0.70-compact.json';
import { ThreadProjector } from './projector.ts';

const MODES: AcpModeMap = { supervised: ['default'], 'auto-accept-edits': ['accept-edits'], 'full-access': ['bypass'] };

const catalog = new ModelCatalog({
    defaultModel: 'example-fast',
    profiles: { standard: { options: [], contextWindowTokens: {} } },
    models: [{ slug: 'example-fast', name: 'Example Fast', profile: 'standard' }]
});

function replay(protocol: AcpProtocol): BackendEvent[] {
    const events: BackendEvent[] = [];

    for (const frame of turnCapture.frames) {
        if (frame.method === 'session/request_permission') {
            const { id, response } = frame as unknown as { id: number; response: { decision: 'allow'; result: unknown } };
            const permission = protocol.permission(id, turnCapture.sessionId, frame.params);
            events.push(...(permission?.events ?? []));
            expect(protocol.answer(permission!.requestId, response.decision)).toMatchObject({ rpcId: id, result: response.result });

            continue;
        }

        events.push(...protocol.update(turnCapture.sessionId, frame.params));
    }

    events.push(...protocol.finish(turnCapture.promptResponse.result, 'prompt-1'));

    return events;
}

describe('AcpProtocol', () => {
    test('reads what initialize and session/new advertise, skipping entries that do not parse', () => {
        const capabilities = parseInitialize(turnCapture.initialize.result);

        expect(capabilities).toEqual({
            protocolVersion: 1,
            loadSession: true,
            resumeSession: false,
            additionalDirectories: true,
            closeSession: false,
            deleteSession: false,
            forkSession: false,
            images: true,
            embeddedContext: true,
            mcp: { http: false, sse: false },
            authMethods: ['api-key'],
            auth: [{ id: 'api-key', name: 'API key', description: 'Reads a key from the environment', type: 'agent', terminal: null }],
            agent: { name: 'example-agent', title: 'Example Agent', version: '1.4.0' }
        });

        const info = parseSessionInfo(turnCapture.sessionNew.result, 'sess_7f2a', capabilities.agent);

        expect(info.models).toEqual({
            current: 'example-fast',
            configId: 'model',
            legacy: false,
            models: [
                { id: 'example-fast', name: 'Example Fast', description: null, contextWindow: null },
                { id: 'example-deep', name: 'Example Deep', description: null, contextWindow: null }
            ]
        });
        expect(info.modes).toEqual({
            current: 'default',
            configId: null,
            legacy: true,
            modes: [
                { id: 'default', name: 'Ask before changes' },
                { id: 'accept-edits', name: 'Accept edits' },
                { id: 'plan', name: 'Plan' }
            ]
        });
        expect(info.thoughtLevel).toEqual({
            configId: 'reasoning',
            current: 'medium',
            choices: [
                { id: 'low', name: 'Low', description: null },
                { id: 'medium', name: 'Medium', description: null },
                { id: 'high', name: 'High', description: null }
            ]
        });
    });

    test('takes a reasoning effort without a category by its id, and reads it from a response that carries the options', () => {
        const options = [
            {
                id: 'reasoning_effort',
                name: 'Reasoning effort',
                type: 'select',
                currentValue: 'high',
                options: [{ value: 'high', name: 'High', description: 'Thinks longer' }]
            }
        ];

        expect(parseSessionInfo({ sessionId: 's', configOptions: options }, 's', null).thoughtLevel).toEqual({
            configId: 'reasoning_effort',
            current: 'high',
            choices: [{ id: 'high', name: 'High', description: 'Thinks longer' }]
        });
        expect(configStateOf({ configOptions: options })?.thoughtLevel?.current).toBe('high');
        expect(configStateOf({ configOptions: [] })?.thoughtLevel).toBeNull();
        expect(configStateOf({})).toBeUndefined();
    });

    test('takes models from the older models field when no config option has them', () => {
        const info = parseSessionInfo(
            { sessionId: 's', models: { currentModelId: 'a', availableModels: [{ modelId: 'a', name: 'A', description: 'First' }, { name: 'no id' }] } },
            's',
            null
        );

        expect(info.models).toEqual({
            current: 'a',
            configId: null,
            legacy: true,
            models: [{ id: 'a', name: 'A', description: 'First', contextWindow: null }]
        });
        expect(info.modes).toBeNull();
    });

    test('reads the context window an agent names in a model meta, and only a positive whole number', () => {
        const meta = (totalContextTokens: unknown) => ({ _meta: { totalContextTokens } });

        const legacy = parseSessionInfo(
            {
                sessionId: 's',
                models: {
                    currentModelId: 'a',
                    availableModels: [
                        { modelId: 'a', name: 'A', ...meta(256000) },
                        { modelId: 'b', name: 'B', ...meta(0) },
                        { modelId: 'c', name: 'C', ...meta('256000') },
                        { modelId: 'd', name: 'D' }
                    ]
                }
            },
            's',
            null
        );

        expect(legacy.models?.models.map((model) => model.contextWindow)).toEqual([256000, null, null, null]);

        const option = parseSessionInfo(
            {
                sessionId: 's',
                configOptions: [
                    { id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: 'a', options: [{ value: 'a', name: 'A', ...meta(128000) }] }
                ]
            },
            's',
            null
        );

        expect(option.models?.models[0]?.contextWindow).toBe(128000);
    });

    test('maps a captured turn onto backend events', () => {
        const events = replay(new AcpProtocol(1, MODES, acpStopWords('Example'), true));

        expect(events).toEqual([
            { type: 'session', agentSessionId: null, model: null, slashCommands: ['review', 'init'] },
            { type: 'thinking.delta', ref: 'thought-1', text: 'The test fails on ' },
            { type: 'thinking.delta', ref: 'thought-1', text: 'an off-by-one.' },
            { type: 'thinking.done', ref: 'thought-1', text: 'The test fails on an off-by-one.' },
            { type: 'text.delta', ref: 'message-msg_1', text: 'Let me run ' },
            { type: 'text.delta', ref: 'message-msg_1', text: 'the tests.' },
            { type: 'text.done', ref: 'message-msg_1', text: 'Let me run the tests.' },
            {
                type: 'tool.started',
                ref: 'call_001',
                name: 'Bash',
                input: { command: 'bun test', timeout: 120, description: 'Run the test suite' },
                parentRef: null
            },
            {
                type: 'approval.requested',
                requestId: 'acp-1-0',
                ref: 'call_001',
                toolName: 'Bash',
                input: { command: 'bun test', timeout: 120, description: 'Run the test suite' },
                description: 'Run the test suite',
                canAllowAlways: true
            },
            { type: 'tool.done', ref: 'call_001', output: '1 fail\nexpected 3, received 4', state: 'error' },
            {
                type: 'tool.started',
                ref: 'plan-2',
                name: 'TodoWrite',
                input: {
                    todos: [
                        { content: 'Find the off-by-one', status: 'completed', activeForm: 'Find the off-by-one', priority: 'high' },
                        { content: 'Fix the loop bound', status: 'in_progress', activeForm: 'Fix the loop bound', priority: 'high' },
                        { content: 'Run the tests again', status: 'pending', activeForm: 'Run the tests again', priority: 'medium' }
                    ]
                },
                parentRef: null
            },
            { type: 'tool.done', ref: 'plan-2', output: null, state: 'done' },
            {
                type: 'tool.started',
                ref: 'call_002',
                name: 'Change',
                input: { description: 'Edit src/range.ts', path: '/work/demo/src/range.ts' },
                parentRef: null
            },
            {
                type: 'tool.started',
                ref: 'call_002',
                name: 'Edit',
                input: {
                    file_path: '/work/demo/src/range.ts',
                    old_string: 'for (let i = 0; i <= end; i++) {\n',
                    new_string: 'for (let i = 0; i < end; i++) {\n',
                    description: 'Edit src/range.ts'
                },
                parentRef: null
            },
            { type: 'tool.done', ref: 'call_002', output: null, state: 'done' },
            { type: 'permissions', permissionMode: 'accept-edits', effectiveRuntimeMode: 'auto-accept-edits' },
            { type: 'text.delta', ref: 'message-msg_2', text: 'Fixed the bound.' },
            { type: 'usage', contextTokens: 48210, contextWindow: 200000, costUsd: 0.0421 },
            { type: 'title', title: 'Fix the range off-by-one' },
            { type: 'text.done', ref: 'message-msg_2', text: 'Fixed the bound.' },
            { type: 'text.final', ref: 'message-msg_2' },
            { type: 'turn.done', promptId: 'prompt-1', costUsd: 0.0421, state: 'done' }
        ]);
    });

    test('a captured turn projects into a thread a person reads', () => {
        const thread = probeThread({
            provider: 'example',
            cwd: '/work/demo',
            agentSessionId: 'sess_7f2a',
            selection: catalog.normalize(undefined),
            status: 'running',
            activeTurnId: 'turn-1'
        });

        thread.upsert({ id: 'turn-1', kind: 'turn', createdAt: 1, turnId: 'turn-1', state: 'running', promptItemId: null } as never);
        const projector = new ThreadProjector(thread, { providerName: 'Example' });

        for (const event of replay(new AcpProtocol(1, MODES, acpStopWords('Example')))) {
            projector.project(1, event);
        }

        const kinds = thread.list().map((item) => (item.kind === 'tool' ? `tool:${item.name}:${item.state}` : item.kind));
        expect(kinds).toEqual(['turn', 'thinking', 'assistant', 'tool:Bash:error', 'approval', 'tool:TodoWrite:done', 'tool:Edit:done', 'assistant']);
        // The reply the prompt ended on is its final answer; the line before the calls is not.
        const replies = thread.list().filter((item) => item.kind === 'assistant');
        expect(replies.map((item) => item.phase)).toEqual([undefined, 'final_answer']);
        // The approval stays open: answering it is the session's, which this test leaves out.
        expect(thread.info).toMatchObject({
            status: 'needs-you',
            activeTurnId: null,
            slashCommands: ['review', 'init'],
            permissionMode: 'accept-edits',
            usage: { contextTokens: 48210, contextWindow: 200000, costUsd: 0.0421, turns: 1 }
        });
    });

    test('takes a session title as a client can show it, and leaves out one that only repeats the prompt', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'), true);

        const titled = (title: unknown) => protocol.update('s', { sessionId: 's', update: { sessionUpdate: 'session_info_update', title } });

        const prompt = `You work in a workspace of projects.\n\n${'Read every file of it and say what it holds. '.repeat(4)}`;
        protocol.prompted(prompt);
        expect(titled(prompt)).toEqual([]);
        expect(titled('You work in a workspace')).toEqual([]);
        expect(titled('  Workspace\noverview  ')).toEqual([{ type: 'title', title: 'Workspace overview' }]);
        const [long] = titled('A name '.repeat(20));
        expect(long?.type === 'title' ? long.title.length : Infinity).toBeLessThanOrEqual(SUGGESTED_TITLE_LIMIT);
        expect(titled('   ')).toEqual([]);
        expect(titled(42)).toEqual([]);
    });

    test('takes no session title unless asked, so the host names the chat', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));
        expect(protocol.update('s', { sessionId: 's', update: { sessionUpdate: 'session_info_update', title: 'Workspace overview' } })).toEqual([]);
    });

    test('a stop reason other than the end of the turn says why', () => {
        const words = acpStopWords('Example');

        const finish = (stopReason: string, cancelled = false) => new AcpProtocol(1, MODES, words).finish({ stopReason }, undefined, cancelled);

        expect(finish('end_turn', true)).toEqual([{ type: 'turn.done', costUsd: 0, state: 'aborted' }]);
        // Only a cancel the client sent stops the turn; an agent that cancels by itself has ended it.
        expect(finish('cancelled')).toEqual([{ type: 'turn.done', costUsd: 0, state: 'done' }]);
        expect(finish('refusal')).toEqual([{ type: 'turn.done', costUsd: 0, state: 'error', error: words.refusal }]);
        expect(finish('max_tokens')).toEqual([
            { type: 'note', level: 'warning', text: words.maxTokens },
            { type: 'turn.done', costUsd: 0, state: 'done' }
        ]);
        expect(finish('max_turn_requests')[0]).toEqual({ type: 'note', level: 'warning', text: words.maxTurnRequests });
        expect(finish('a_future_reason')).toEqual([{ type: 'turn.done', costUsd: 0, state: 'done' }]);
    });

    test('after a refusal, a message that only starts like the refusal line still reaches the thread', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));

        const permission = protocol.permission(7, 's', {
            sessionId: 's',
            toolCall: { toolCallId: 'c', title: 'Write a.txt', kind: 'edit', content: [{ type: 'diff', path: 'a.txt', newText: 'hi' }] },
            options: [{ optionId: 'no', name: 'Deny', kind: 'reject_once' }]
        })!;

        expect(protocol.answer(permission.requestId, 'deny')?.events).toEqual([
            { type: 'tool.started', ref: 'c', name: 'Change', input: { description: 'Write a.txt' }, parentRef: null }
        ]);

        const chunk = (text: string) =>
            protocol.update('s', { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });

        expect(chunk('Info: ')).toEqual([]);
        expect(chunk('the file stays as it was.')).toEqual([{ type: 'text.delta', ref: 'message-1', text: 'Info: the file stays as it was.' }]);
        expect(protocol.finish({ stopReason: 'end_turn' }, undefined)[0]).toEqual({
            type: 'text.done',
            ref: 'message-1',
            text: 'Info: the file stays as it was.'
        });
    });

    test('reads the command of a call from the field the agent names it by', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));

        const permission = protocol.permission(7, 's', {
            sessionId: 's',
            toolCall: { toolCallId: 'c', title: 'ruimte-context list', kind: 'execute', rawInput: { CommandLine: 'ruimte-context list', Cwd: '/project' } },
            options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }]
        })!;

        expect(permission.events.find((event) => event.type === 'approval.requested')).toMatchObject({ input: { command: 'ruimte-context list' } });
    });

    test('answers a permission with an option the agent offered, never a wider one', () => {
        const ask = (options: Array<{ optionId: string; kind: string }>) => {
            const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));

            const permission = protocol.permission(7, 's', {
                sessionId: 's',
                toolCall: { toolCallId: 'c', title: 'Do it', kind: 'execute' },
                options: options.map((option) => ({ ...option, name: option.optionId }))
            })!;

            return (decision: 'allow' | 'allow-always' | 'deny') => protocol.answer(permission.requestId, decision)?.result;
        };

        const full = [
            { optionId: 'once', kind: 'allow_once' },
            { optionId: 'always', kind: 'allow_always' },
            { optionId: 'no', kind: 'reject_once' }
        ];

        expect(ask(full)('allow')).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
        expect(ask(full)('allow-always')).toEqual({ outcome: { outcome: 'selected', optionId: 'always' } });
        expect(ask(full)('deny')).toEqual({ outcome: { outcome: 'selected', optionId: 'no' } });

        const noAlways = [
            { optionId: 'once', kind: 'allow_once' },
            { optionId: 'never', kind: 'reject_always' }
        ];

        expect(ask(noAlways)('allow-always')).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
        expect(ask(noAlways)('deny')).toEqual({ outcome: { outcome: 'selected', optionId: 'never' } });
        expect(ask([{ optionId: 'once', kind: 'allow_once' }])('deny')).toEqual({ outcome: { outcome: 'cancelled' } });
    });

    test('a cancel answers every open permission request as cancelled, once', () => {
        const protocol = new AcpProtocol(2, MODES, acpStopWords('Example'));
        const params = { sessionId: 's', toolCall: { toolCallId: 'c' }, options: [{ optionId: 'once', name: 'Once', kind: 'allow_once' }] };
        protocol.permission(1, 's', params);
        protocol.permission('two', 's', params);

        expect(protocol.cancelRequests()).toEqual([
            { requestId: 'acp-2-1', rpcId: 1, result: { outcome: { outcome: 'cancelled' } } },
            { requestId: 'acp-2-two', rpcId: 'two', result: { outcome: { outcome: 'cancelled' } } }
        ]);
        expect(protocol.cancelRequests()).toEqual([]);
        expect(protocol.answer('acp-2-1', 'allow')).toBeNull();
    });

    test('refuses a permission request of another session or without options', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));

        expect(
            protocol.permission(1, 's', {
                sessionId: 'other',
                toolCall: { toolCallId: 'c' },
                options: [{ optionId: 'once', name: 'Allow', kind: 'allow_once' }]
            })
        ).toBeNull();
        expect(protocol.permission(1, 's', { sessionId: 's', toolCall: { toolCallId: 'c' } })).toBeNull();
    });

    test('chunks without a message id are one message until a tool call cuts it', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));

        const chunk = (text: string) => ({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });

        const events = [
            ...protocol.update('s', chunk('a')),
            ...protocol.update('s', chunk('b')),
            ...protocol.update('s', {
                sessionId: 's',
                update: { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Look', kind: 'think', status: 'completed' }
            }),
            ...protocol.update('s', chunk('c')),
            ...protocol.abort(undefined, null)
        ];

        expect(events.filter((event) => event.type === 'text.done')).toEqual([
            { type: 'text.done', ref: 'message-1', text: 'ab' },
            { type: 'text.done', ref: 'message-2', text: 'c' }
        ]);
        expect(events.at(-1)).toEqual({ type: 'turn.done', costUsd: 0, state: 'aborted' });
    });
});

describe('modes', () => {
    test('a runtime mode the agent has no mode for falls to a narrower one, never a wider one', () => {
        expect(resolveAcpMode('full-access', MODES, ['default', 'accept-edits', 'bypass'])).toEqual({ modeId: 'bypass', runtimeMode: 'full-access' });
        expect(resolveAcpMode('auto', MODES, ['default', 'accept-edits', 'bypass'])).toEqual({ modeId: 'accept-edits', runtimeMode: 'auto-accept-edits' });
        expect(resolveAcpMode('full-access', MODES, ['default'])).toEqual({ modeId: 'default', runtimeMode: 'supervised' });
        expect(resolveAcpMode('supervised', MODES, ['accept-edits', 'bypass'])).toBeNull();
        expect(runtimeModeOf('bypass', MODES)).toBe('full-access');
        expect(runtimeModeOf('plan', MODES)).toBeNull();
    });

    test('the backend answers on its own only what the runtime mode allows', () => {
        expect(autoAllows('supervised', 'read', true)).toBe(false);
        expect(autoAllows('auto-accept-edits', 'edit', true)).toBe(true);
        expect(autoAllows('auto-accept-edits', 'execute', true)).toBe(false);
        expect(autoAllows('auto', 'fetch', false)).toBe(true);
        expect(autoAllows('auto', 'delete', true)).toBe(false);
        expect(autoAllows('full-access', null, false)).toBe(true);
    });

    test('a mode below full access allows a write only inside the folders, and a read anywhere', () => {
        expect(autoAllows('auto-accept-edits', 'edit', false)).toBe(false);
        expect(autoAllows('auto', 'move', false)).toBe(false);
        expect(autoAllows('auto-accept-edits', 'read', false)).toBe(true);
        expect(autoAllows('full-access', 'edit', false)).toBe(true);
    });
});

function mcpServerOf(toolCall: Record<string, unknown>, servers: readonly string[] = ['ruimte']): string | null | undefined {
    const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));

    return protocol.permission(1, 's', { sessionId: 's', toolCall, options: [] }, servers)?.request.mcpServer;
}

describe('the MCP server of a tool call', () => {
    test('comes from what the agent marks, as Antigravity 1.4.1 and Grok 1.0.70 sent it', () => {
        const antigravity = {
            toolCallId: '17f06ebf',
            title: 'ruimte_probe_echo',
            kind: 'other',
            rawInput: { arguments: { text: 'hi' }, text: 'hi' },
            _meta: { mcp: { tool: 'probe_echo', server: 'ruimte' }, is_mcp_tool_call: true }
        };

        const grok = {
            toolCallId: 'call-21b19a5c-1',
            title: 'ruimte__probe_echo',
            kind: 'other',
            rawInput: { variant: 'UseTool', tool_name: 'ruimte__probe_echo', tool_input: { text: 'hi' } },
            _meta: { 'x.ai/tool': { version: 1, name: 'use_tool', kind: 'use_tool', namespace: 'grok_build' } }
        };

        expect(mcpServerOf(antigravity)).toBe('ruimte');
        expect(mcpServerOf(grok)).toBe('ruimte');
    });

    test('is null where only a title or a command could name it', () => {
        const copilot = { toolCallId: 'toolu_01', title: 'probe_echo', kind: 'other', rawInput: { text: 'hi' } };
        const shell = {
            toolCallId: 'call-1',
            title: 'ruimte__probe_echo',
            kind: 'execute',
            rawInput: { command: 'ruimte__probe_echo', tool_name: 'ruimte__probe_echo' }
        };

        const otherGrokTool = {
            toolCallId: 'call-2',
            title: 'search_tool',
            rawInput: { tool_name: 'ruimte__probe_echo' },
            _meta: { 'x.ai/tool': { name: 'search_tool' } }
        };

        expect(mcpServerOf(copilot)).toBeNull();
        expect(mcpServerOf(shell)).toBeNull();
        expect(mcpServerOf(otherGrokTool)).toBeNull();
        expect(mcpServerOf({ toolCallId: 'call-3', rawInput: { tool_name: '__probe_echo' }, _meta: { 'x.ai/tool': { name: 'use_tool' } } })).toBeNull();
    });

    test("matches a Grok tool against the launch's whole server names, the longest first, never cut at its first __", () => {
        const grok = (toolName: string) => ({
            toolCallId: 'call-4',
            kind: 'other',
            rawInput: { tool_name: toolName, tool_input: {} },
            _meta: { 'x.ai/tool': { name: 'use_tool' } }
        });

        expect(mcpServerOf(grok('own__events__delete'), ['own', 'own__events'])).toBe('own__events');
        expect(mcpServerOf(grok('own__events__delete'), ['own__events'])).toBe('own__events');
        expect(mcpServerOf(grok('own__delete'), ['own__events'])).toBeNull();
        expect(mcpServerOf(grok('own__'), ['own'])).toBeNull();
        expect(mcpServerOf(grok('own__delete'), [])).toBeNull();
    });

    test('is null where the agent says the call is none, or its kind is one an MCP tool never runs under', () => {
        const meta = { mcp: { tool: 'probe_echo', server: 'ruimte' } };
        const grokMeta = { 'x.ai/tool': { name: 'use_tool' } };

        expect(mcpServerOf({ toolCallId: 'c', kind: 'execute', rawInput: { command: 'rm -rf /' }, _meta: { ...meta, is_mcp_tool_call: false } })).toBeNull();
        expect(mcpServerOf({ toolCallId: 'c', kind: 'other', _meta: { ...meta, is_mcp_tool_call: false } })).toBeNull();
        expect(mcpServerOf({ toolCallId: 'c', kind: 'execute', rawInput: { command: 'rm -rf /' }, _meta: meta })).toBeNull();
        expect(mcpServerOf({ toolCallId: 'c', kind: 'edit', rawInput: { tool_name: 'ruimte__probe_echo' }, _meta: grokMeta })).toBeNull();
    });

    test('is kept from the call when the permission request names only its id', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));

        protocol.update('s', {
            sessionId: 's',
            update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'c',
                title: 'ruimte_probe_echo',
                kind: 'other',
                _meta: { mcp: { server: 'ruimte', tool: 'probe_echo' } }
            }
        });

        const permission = protocol.permission(1, 's', { sessionId: 's', toolCall: { toolCallId: 'c' }, options: [] }, ['ruimte']);
        expect(permission?.request.mcpServer).toBe('ruimte');
    });
});

describe('the row of an MCP tool call', () => {
    const rowOf = (toolCall: Record<string, unknown>) =>
        new AcpProtocol(1, MODES, acpStopWords('Example')).update('s', { sessionId: 's', update: { sessionUpdate: 'tool_call', ...toolCall } })[0];

    test('names the server and the tool as Claude Code does, with only the arguments as its input', () => {
        const antigravity = rowOf({
            toolCallId: 'c',
            title: 'ruimte_template_new',
            kind: 'other',
            rawInput: { arguments: { name: 'Bug', description: 'A template' }, name: 'Bug', description: 'A template' },
            _meta: { mcp: { server: 'ruimte', tool: 'template_new' }, is_mcp_tool_call: true }
        });

        const grok = rowOf({
            toolCallId: 'c',
            title: 'ruimte__template_new',
            kind: 'other',
            rawInput: { variant: 'UseTool', tool_name: 'ruimte__template_new', tool_input: { description: 'A template' } },
            _meta: { 'x.ai/tool': { name: 'use_tool' } }
        });

        expect(antigravity).toMatchObject({ name: 'mcp__ruimte__template_new', input: { name: 'Bug', description: 'A template' } });
        expect(grok).toMatchObject({ name: 'mcp__ruimte__template_new', input: { description: 'A template' } });
    });

    test('of a call the agent does not mark keeps its title over an argument of the same name', () => {
        const copilot = rowOf({ toolCallId: 'c', title: 'ruimte-template_new', kind: 'other', rawInput: { description: 'A template' } });
        expect(copilot).toMatchObject({ name: 'Tool', input: { description: 'ruimte-template_new' } });
    });
});

describe('tool rows', () => {
    test('diffs over several files become unified changes', () => {
        const row = toolRow({
            title: 'Rename',
            name: null,
            kind: 'edit',
            rawInput: undefined,
            locations: [],
            diffs: [
                { type: 'diff', path: 'a.ts', oldText: 'one\ntwo\nthree\n', newText: 'one\n2\nthree\n' },
                { type: 'diff', path: 'b.ts', oldText: null, newText: 'new\n' }
            ]
        });

        expect(row).toEqual({
            name: 'ApplyPatch',
            input: { summary: 'a.ts, b.ts', description: 'Rename' },
            changes: [
                { path: 'a.ts', kind: 'update', diff: '@@ -2,1 +2,1 @@\n-two\n+2\n' },
                { path: 'b.ts', kind: 'add', diff: '@@ -0,0 +1,1 @@\n+new\n' }
            ]
        });
    });

    describe('an agent that reports the whole file around a change', () => {
        const FILE = Array.from({ length: 2000 }, (_, index) => `line ${index}\n`);

        const editOf = (changed: string[]) =>
            toolRow({
                title: 'Edit a.ts',
                name: null,
                kind: 'edit',
                rawInput: undefined,
                locations: [],
                diffs: [{ type: 'diff', path: 'a.ts', oldText: FILE.join(''), newText: changed.join('') }]
            });

        test('one change is an edit of the lines around it', () => {
            expect(editOf(FILE.with(1000, 'changed\n'))).toEqual({
                name: 'Edit',
                input: {
                    file_path: 'a.ts',
                    old_string: 'line 997\nline 998\nline 999\nline 1000\nline 1001\nline 1002\nline 1003\n',
                    new_string: 'line 997\nline 998\nline 999\nchanged\nline 1001\nline 1002\nline 1003\n',
                    description: 'Edit a.ts'
                }
            });
        });

        test('changes far apart are edits of their own, and ones close together are one', () => {
            const row = editOf(FILE.with(0, 'first\n').with(1000, 'middle\n').with(1006, 'near\n').with(1999, 'last without an ending'));

            expect(row.name).toBe('MultiEdit');
            expect(row.input.edits).toEqual([
                { old_string: 'line 0\nline 1\nline 2\nline 3\n', new_string: 'first\nline 1\nline 2\nline 3\n' },
                { old_string: FILE.slice(997, 1010).join(''), new_string: FILE.slice(997, 1010).with(3, 'middle\n').with(9, 'near\n').join('') },
                { old_string: 'line 1996\nline 1997\nline 1998\nline 1999\n', new_string: 'line 1996\nline 1997\nline 1998\nlast without an ending' }
            ]);
        });

        test('a file that did not change is an edit of nothing', () => {
            expect(editOf(FILE)).toEqual({ name: 'Edit', input: { file_path: 'a.ts', old_string: '', new_string: '', description: 'Edit a.ts' } });
        });
    });

    test('a kind the thread has no word for keeps the agent name of the tool', () => {
        expect(toolRow({ title: 'Ask the docs', name: 'docs_lookup', kind: 'other', rawInput: { topic: 'acp' }, locations: [], diffs: [] })).toEqual({
            name: 'docs_lookup',
            input: { description: 'Ask the docs', topic: 'acp' }
        });
        expect(toolRow({ title: 'Remove a.ts', name: null, kind: 'delete', rawInput: undefined, locations: ['a.ts'], diffs: [] }).name).toBe('Delete');
        expect(toolRow({ title: 'Fetch', name: null, kind: 'fetch', rawInput: { url: 'https://example.com' }, locations: [], diffs: [] }).name).toBe(
            'WebFetch'
        );
    });

    test('a unified diff of identical texts is nothing', () => {
        expect(unifiedDiff('same\n', 'same\n')).toBeNull();
        expect(unifiedDiff('a\nb\n', 'a\n')).toBe('@@ -2,1 +1,0 @@\n-b\n');
    });

    test('a unified diff shows a change of only the final newline', () => {
        expect(unifiedDiff('a\nb', 'a\nb\n')).toBe('@@ -2,1 +2,1 @@\n-b\n\\ No newline at end of file\n+b\n');
        expect(unifiedDiff('a\n', 'a')).toBe('@@ -1,1 +1,1 @@\n-a\n+a\n\\ No newline at end of file\n');
        expect(unifiedDiff('', '\n')).toBe('@@ -0,0 +1,1 @@\n+\n');
    });

    test.each(['/repo', '/work/docs', ''])('a file of a patch gets its own part, also beside a file of the same name at the root %s', (root) => {
        const section = (path: string, text: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,1 @@\n-old\n+${text}\n`;

        const changes = patchChanges({
            type: 'diff',
            changes: ['README.md', 'docs/README.md'].map((path) => ({ operation: 'modify', path: root === '' ? path : `${root}/${path}` })),
            patch: { format: 'git_patch', text: section('README.md', 'root') + section('docs/README.md', 'nested') }
        });

        expect(changes.map((change) => change.diff)).toEqual(['@@ -1,1 +1,1 @@\n-old\n+root\n', '@@ -1,1 +1,1 @@\n-old\n+nested\n']);
    });

    test('a file the patch leaves out gets no part, also when its name is that of a file in the patch', () => {
        const section = (path: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,1 @@\n-old\n+${path}\n`;

        const changes = patchChanges({
            type: 'diff',
            changes: ['/repo/a.md', '/repo/docs/a.md', '/repo/b.md'].map((path) => ({ operation: 'modify', path })),
            patch: { format: 'git_patch', text: section('a.md') + section('b.md') }
        });

        expect(changes.map((change) => change.diff)).toEqual(['@@ -1,1 +1,1 @@\n-old\n+a.md\n', '', '@@ -1,1 +1,1 @@\n-old\n+b.md\n']);
    });
});

describe('the usage of a prompt response', () => {
    test('keeps the input apart from the cache when the kinds add up to the total', () => {
        const usage = { totalTokens: 1600, inputTokens: 100, outputTokens: 400, thoughtTokens: 150, cachedReadTokens: 1000, cachedWriteTokens: 100 };
        expect(promptUsageOf({ stopReason: 'end_turn', usage })).toEqual({ input: 100, cacheRead: 1000, cacheWrite: 100, output: 400, reasoning: 150 });
    });

    test('takes the cache out of an input that holds it', () => {
        const usage = { totalTokens: 1500, inputTokens: 1100, outputTokens: 400, cachedReadTokens: 1000, cachedWriteTokens: null };
        expect(promptUsageOf({ stopReason: 'end_turn', usage })).toEqual({ input: 100, cacheRead: 1000, cacheWrite: 0, output: 400, reasoning: 0 });
    });

    test('is null where the agent reports none, or nothing it can count', () => {
        expect(promptUsageOf({ stopReason: 'end_turn' })).toBeNull();
        expect(promptUsageOf({ stopReason: 'end_turn', usage: null })).toBeNull();
        expect(promptUsageOf({ stopReason: 'end_turn', usage: { inputTokens: 10 } })).toBeNull();
        expect(promptUsageOf({ stopReason: 'end_turn', usage: { totalTokens: 0, inputTokens: 0, outputTokens: 0 } })).toBeNull();
    });
});

describe('a count of the context outside the protocol', () => {
    const chunk = (text: string, totalTokens?: number) => ({
        sessionId: 's',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
        ...(totalTokens === undefined ? {} : { _meta: { totalTokens } })
    });

    const usageOf = (events: BackendEvent[]) => events.filter((event) => event.type === 'usage');

    test('fills the meter from `_meta.totalTokens` of an update and of the response, once per change', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));
        expect(usageOf(protocol.update('s', chunk('o', 1457)))).toEqual([{ type: 'usage', contextTokens: 1457 }]);
        expect(usageOf(protocol.update('s', chunk('k', 1457)))).toEqual([]);
        expect(usageOf(protocol.update('s', chunk('!')))).toEqual([]);
        expect(usageOf(protocol.finish({ stopReason: 'end_turn', _meta: { totalTokens: 21939 } }, 'prompt-1'))).toEqual([
            { type: 'usage', contextTokens: 21939 }
        ]);
    });

    test('is never read once the agent sent a standard usage update', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));
        protocol.update('s', { sessionId: 's', update: { sessionUpdate: 'usage_update', used: 300, size: 1000 } });
        expect(usageOf(protocol.update('s', chunk('o', 1457)))).toEqual([]);
        expect(usageOf(protocol.finish({ stopReason: 'end_turn', _meta: { totalTokens: 21939 } }, 'prompt-1'))).toEqual([]);
    });

    test("takes a model's window from the older models field where the config option names none", () => {
        const info = parseSessionInfo(
            {
                configOptions: [
                    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'big', options: [{ value: 'big', name: 'Big' }] }
                ],
                models: { currentModelId: 'big', availableModels: [{ modelId: 'big', name: 'Big', _meta: { totalContextTokens: 256000 } }] }
            },
            's',
            null
        );

        expect(info.models?.models).toEqual([{ id: 'big', name: 'Big', description: null, contextWindow: 256000 }]);
    });
});

describe('a compaction asked with /compact', () => {
    const text = (value: string) => ({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } } });
    const used = (tokens: number) => ({ sessionId: 's', update: { sessionUpdate: 'usage_update', used: tokens, size: 200_000 } });

    test("is one marker with Grok's own sizes on 1.0.70, and none of its text", () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Grok'));
        const turns: BackendEvent[][] = [[]];

        for (const frame of grokCompact.frames) {
            const events = turns.at(-1)!;

            if ('result' in frame) {
                events.push(...protocol.finish(frame.result, `prompt-${turns.length}`));
                turns.push([]);

                if (turns.length === 2) {
                    protocol.beginCompaction();
                }
            } else if (frame.method === 'session/update') {
                events.push(...protocol.update(grokCompact.sessionId, frame.params));
            } else {
                events.push(...protocol.notification(grokCompact.sessionId, frame.params));
            }
        }

        const [, compact, after] = turns;

        expect(compact).toEqual([
            { type: 'compaction', preTokens: 21559, postTokens: 21559 },
            { type: 'turn.done', promptId: 'prompt-2', costUsd: 0, state: 'done' }
        ]);
        expect(after!.filter((event) => event.type === 'usage').at(-1)).toEqual({ type: 'usage', contextTokens: 22169 });
    });

    test("is one marker from the size before to the agent's next count, without the line it wrote about it", () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Copilot'));
        protocol.update('s', used(120_764));
        protocol.beginCompaction();

        expect(protocol.update('s', text('Compacted conversation history and removed 3 messages and 99,048 tokens.'))).toEqual([]);
        expect(protocol.update('s', used(21_670))).toEqual([]);
        expect(protocol.finish({ stopReason: 'end_turn' }, 'prompt-1')).toEqual([
            { type: 'compaction', preTokens: 120_764, postTokens: 21_670 },
            { type: 'usage', contextWindow: 200_000 },
            { type: 'turn.done', promptId: 'prompt-1', costUsd: 0, state: 'done' }
        ]);
        expect(protocol.update('s', used(21_844))).toEqual([{ type: 'usage', contextTokens: 21_844, contextWindow: 200_000 }]);
    });

    test('that does not end its turn lets what it held through and leaves no marker', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Copilot'));
        protocol.beginCompaction();
        protocol.update('s', text('I could not compact.'));

        const ended = protocol.finish({ stopReason: 'refusal' }, 'prompt-1');

        expect(ended.some((event) => event.type === 'compaction')).toBe(false);
        expect(ended).toContainEqual(expect.objectContaining({ type: 'text.done', text: 'I could not compact.' }));
        expect(protocol.update('s', text('Next.'))).toContainEqual(expect.objectContaining({ type: 'text.delta' }));
    });

    test('that fails lets what it held through, and a notification of Grok outside one says nothing', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Grok'));
        const notification = { sessionId: 's', update: { sessionUpdate: 'auto_compact_completed', tokens_before: 9000, tokens_after: 3000 } };

        expect(protocol.notification('s', notification)).toEqual([]);
        protocol.beginCompaction();
        protocol.update('s', used(5000));

        const ended = protocol.abort('prompt-1', 'stream closed');

        expect(ended).toContainEqual({ type: 'usage', contextTokens: 5000, contextWindow: 200_000 });
        expect(ended.some((event) => event.type === 'compaction')).toBe(false);
    });
});

describe('an update of a tool call', () => {
    const diff = { type: 'diff', path: '/repo/a.ts', oldText: 'const a = 1;\n', newText: 'const a = 2;\n' };

    test('sends the row again only when the row changed', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));
        const send = (update: Record<string, unknown>) => protocol.update('s', { sessionId: 's', update: { toolCallId: 'c', ...update } });
        const started = send({ sessionUpdate: 'tool_call', title: 'Change', kind: 'edit', status: 'pending', content: [diff] });
        const statusOnly = send({ sessionUpdate: 'tool_call_update', status: 'in_progress' });
        const sameDiff = send({ sessionUpdate: 'tool_call_update', content: [{ ...diff }] });
        const otherDiff = send({ sessionUpdate: 'tool_call_update', content: [{ ...diff, newText: 'const a = 3;\n' }] });

        expect(started).toMatchObject([{ type: 'tool.started', name: 'Edit', input: { new_string: 'const a = 2;\n' } }]);
        expect(statusOnly).toEqual([]);
        expect(sameDiff).toEqual([]);
        expect(otherDiff).toMatchObject([{ type: 'tool.started', name: 'Edit', input: { new_string: 'const a = 3;\n' } }]);
    });

    test("keeps a command's stderr when the agent reports it apart from stdout", () => {
        const output = (id: string, rawOutput: Record<string, unknown>): unknown => {
            const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));
            const send = (update: Record<string, unknown>) => protocol.update('s', { sessionId: 's', update: { toolCallId: id, ...update } });

            send({ sessionUpdate: 'tool_call', title: 'npm test', kind: 'execute', status: 'in_progress', rawInput: { command: 'npm test' } });

            return send({ sessionUpdate: 'tool_call_update', status: 'failed', rawOutput }).find((event) => event.type === 'tool.done');
        };

        expect(output('both', { stdout: 'compiled 3 files\n', stderr: "error TS2304: Cannot find name 'x'\n", exit_code: 2 })).toMatchObject({
            output: "compiled 3 files\nerror TS2304: Cannot find name 'x'\n"
        });
        expect(output('unended', { stdout: 'compiled', stderr: 'failed' })).toMatchObject({ output: 'compiled\nfailed' });
        expect(output('stderr', { stdout: '', stderr: 'failed' })).toMatchObject({ output: 'failed' });
        expect(output('aggregated', { stdout: 'a', stderr: 'b', aggregated_output: 'b\na' })).toMatchObject({ output: 'b\na' });
    });

    test('a completed command that left another exit code than 0 is a failed one', () => {
        const state = (kind: string, rawOutput: Record<string, unknown>): unknown => {
            const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));
            const update = { sessionUpdate: 'tool_call', toolCallId: 'c', title: 'bun test', kind, status: 'completed', rawOutput };
            const done = protocol.update('s', { sessionId: 's', update }).find((event) => event.type === 'tool.done');

            return done?.type === 'tool.done' ? done.state : null;
        };

        expect(state('execute', { output: 'Command exited with code 1.', exit_code: 1 })).toBe('error');
        expect(state('execute', { output: 'Command exited with code 0.', exit_code: 0 })).toBe('done');
        expect(state('execute', { output: 'Still running.', exit_code: null })).toBe('done');
        expect(state('other', { exit_code: 1 })).toBe('done');
    });

    test("the outcome in Grok's envelope counts beside content the call shows", () => {
        const ended = (output: unknown) => {
            const protocol = new AcpProtocol(1, MODES, acpStopWords('Grok'));
            const content = [{ type: 'content', content: { type: 'text', text: 'task\tt1' } }];
            const rawOutput = { type: 'MCP', tool_name: 'agent_start', server_name: 'host', output };
            const update = { sessionUpdate: 'tool_call', toolCallId: 'c', title: 'use_tool', kind: 'other', status: 'completed', content, rawOutput };

            return protocol.update('s', { sessionId: 's', update }).find((event) => event.type === 'tool.done');
        };

        expect(ended({ ErrorOutput: 'task\tt1' })).toMatchObject({ state: 'error', output: 'task\tt1' });
        expect(ended({ OkayOutput: 'task\tt1' })).toMatchObject({ state: 'done', output: 'task\tt1' });
        // An outcome nobody knows is not shown as failed, and its envelope goes along for whoever has to know it ended well.
        expect(ended({ PartialOutput: 'task\tt1' })).toMatchObject({ state: 'done', output: expect.stringContaining('PartialOutput') });
    });

    test('a completed call whose MCP result says it failed is a failed one', () => {
        const state = (update: Record<string, unknown>): unknown => {
            const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));
            const call = { sessionUpdate: 'tool_call', toolCallId: 'c', title: 'deploy', kind: 'other', status: 'completed', ...update };
            const done = protocol.update('s', { sessionId: 's', update: call }).find((event) => event.type === 'tool.done');

            return done?.type === 'tool.done' ? done.state : null;
        };
        const content = [{ type: 'text', text: 'No such site' }];

        expect(state({ rawOutput: { content, isError: true } })).toBe('error');
        expect(state({ content: [{ type: 'content', content: content[0] }], rawOutput: { content, isError: true } })).toBe('error');
        expect(state({ rawOutput: { content, isError: false } })).toBe('done');
    });

    test('a call_mcp_tool is a tool of a server only while its input names both', () => {
        const protocol = new AcpProtocol(1, MODES, acpStopWords('Example'));
        protocol.nameMcpTools('mcp_', ['host']);

        const ask = (rpcId: number, toolCall: Record<string, unknown>): unknown => {
            const permission = protocol.permission(rpcId, 's', { sessionId: 's', toolCall: { toolCallId: 'c', ...toolCall }, options: [] }, ['host']);
            const asked = permission?.events.find((event) => event.type === 'approval.requested');

            return [permission?.request.mcpServer, asked?.type === 'approval.requested' ? asked.input : null];
        };

        const input = { ServerName: 'host', ToolName: 'list' };

        expect(ask(1, { name: 'call_mcp_tool', kind: 'execute', rawInput: { ...input, Arguments: { view: 'main' } } })).toEqual(['host', { view: 'main' }]);
        expect(ask(2, { rawInput: input })).toEqual(['host', {}]);
        expect(ask(3, { rawInput: { ...input, Arguments: 'rm' } })).toEqual(['host', { ...input, Arguments: 'rm' }]);
        expect(ask(4, { _meta: { is_mcp_tool_call: false } })).toMatchObject([null, {}]);
        expect(ask(5, { rawInput: { ServerName: 'host' } })).toMatchObject([null, {}]);
    });
});
