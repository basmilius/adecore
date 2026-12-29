/*
 * Network-free ACP agent. Prompt commands exercise permissions, cancels, plans, edits and resumes
 * through the JSON-RPC shapes of the Agent Client Protocol, version 1.
 */
import { acpWire, promptBlocks, promptText, type Frame } from './acp-wire.ts';
import type { FakeCli } from './fake-cli.ts';

// The prompts of every session, outside any one process: a real agent keeps them on disk, so a later process loads them too.
const sessionHistory = new Map<string, string[]>();

export interface FakeAcpOptions {
    // Advertises `loadSession`; on by default.
    loadSession?: boolean;
    // Advertises `session/resume`, which a client then prefers over a load.
    resumeSession?: boolean;
    // Answers session requests with "authentication required" until `authenticate` names this method.
    authMethod?: string;
    // More ways to sign in that `initialize` lists as they are written here, after the one of `authMethod`.
    signIns?: readonly Record<string, unknown>[];
    // The modes the session offers, as `session/set_mode` takes them; empty offers none.
    modes?: readonly string[];
    // Reports models the way agents did before config options: `models` and `session/set_model`.
    legacyModels?: boolean;
    // Advertises and answers `session/close`.
    closeSession?: boolean;
    // Advertises and answers `session/delete`.
    deleteSession?: boolean;
    // The `usage` every `session/prompt` response carries; absent reports none.
    turnUsage?: Record<string, number>;
    // Offers a reasoning effort as the config option `reasoning_effort`, without a category: Low and High, and
    // Extra high on `fake-large`; with `legacyModels`, in each model's `_meta` instead. `reject` refuses every change to it.
    reasoningEffort?: 'accept' | 'reject';
    // Names each model's context window in its `_meta` (`totalContextTokens`): 128000 for `fake-small`, 1000000 for `fake-large`.
    contextWindows?: boolean;
    // The slash commands a new session lists, sent before the answer that names the session.
    commands?: readonly string[];
    // Lists `commands` a moment after answering a new or loaded session, as omp does, instead of before.
    commandsLater?: boolean;
    // Answers this many `session/set_config_option` requests with -32603 before taking one, counted across every
    // process of this fake.
    configFailures?: number;
    // Advertises `promptCapabilities.embeddedContext`, so a prompt may carry files as `resource` blocks.
    embeddedContext?: boolean;
    // The MCP transports `mcpCapabilities` advertises; absent advertises neither.
    mcp?: { http?: boolean; sse?: boolean };
    // Signed out on a machine where no browser opens, as agy 1.5.15 over SSH: session requests answer "authentication
    // required" and `authenticate` answers -32603 with agy's own message.
    noBrowser?: boolean;
    // The version `initialize` names in `agentInfo`; absent is `0.0.1`.
    version?: string;
    // Offers no `allow_once` on a permission request, only to allow always or to reject.
    onlyAllowAlways?: boolean;
    // Leaves a prompt open after `session/cancel`, as an agent that hangs does.
    ignoresCancel?: boolean;
    // Lists its models both as a config option and in the older field, and has no `session/set_config_option`.
    noConfigMethod?: boolean;
    // Refuses an `initialize` that asks for another version than 1, where an agent should answer with the one it speaks.
    refusesNewer?: boolean;
    // Advertises and answers `session/fork`: the new session starts with the prompts of the one it copies.
    fork?: boolean;
    // Takes a JSON Schema with a prompt: `announced` by the proposal of the protocol, `grok` in the `_meta` Grok reads
    // without a word in `initialize`. Absent ignores one, as an agent does that knows no such field.
    outputSchemas?: 'announced' | 'grok';
    // The version `initialize` names in its `_meta`, as Grok does; `agentInfo` stays away then unless `version` is set too.
    metaVersion?: string;
}

// What agy 1.5.15 answers `authenticate` with where no browser opens (`antigravity-1.5.15-no-browser.json`).
const NO_BROWSER_MESSAGE =
    "No browser is available here (this is a remote (SSH) session, so the browser's sign-in redirect can't reach this machine). Run `agy acp --login` in a terminal on this machine, then retry; or use a Gemini API key.";

export function fakeAcpWith(options: FakeAcpOptions): FakeCli {
    let configFailures = options.configFailures ?? 0;

    return (io) => {
        const modes = options.modes ?? ['ask', 'edit', 'yolo'];
        let authenticated = options.authMethod === undefined && options.noBrowser !== true;
        let sessionId = '';
        let mode = modes[0] ?? '';
        let model = 'fake-small';
        let effort = 'low';
        let serverRequestId = 0;
        let callCounter = 0;
        let prompt: { rpcId: number | string } | null = null;
        let permission: { rpcId: number; onAnswer(outcome: Frame): void } | null = null;

        const { send, respond, refuse, update } = acpWire(io, () => sessionId);

        const listCommands = (): void => {
            if (options.commands !== undefined) {
                update({ sessionUpdate: 'available_commands_update', availableCommands: options.commands.map((name) => ({ name, description: name })) });
            }
        };

        const say = (text: string): void => {
            const half = Math.ceil(text.length / 2);
            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.slice(0, half) } });
            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: text.slice(half) } });
        };

        const endTurn = (stopReason: string, answer: Frame = {}): void => {
            if (prompt === null) {
                return;
            }

            update({ sessionUpdate: 'usage_update', used: 1200, size: 200000, cost: { amount: 0.01, currency: 'USD' } });
            respond(prompt.rpcId, { stopReason, ...(options.turnUsage === undefined ? {} : { usage: options.turnUsage }), ...answer });
            prompt = null;
        };

        const sessionState = (): Frame => {
            const meta = (totalContextTokens: number): Frame => (options.contextWindows ? { _meta: { totalContextTokens } } : {});

            const modelChoices = [
                { value: 'fake-small', name: 'Fake small', ...meta(128000) },
                { value: 'fake-large', name: 'Fake large', ...meta(1000000) }
            ];

            const effortsOf = (modelId: string) => [
                { value: 'low', name: 'Low', description: 'Answers quickly' },
                { value: 'high', name: 'High' },
                ...(modelId === 'fake-large' ? [{ value: 'xhigh', name: 'Extra high' }] : [])
            ];

            const effortChoices = effortsOf(model);

            // Grok over protocol 1: each model lists its efforts in its `_meta`, and the one it runs at.
            const legacyEffort = (modelId: string): Frame =>
                options.reasoningEffort === undefined
                    ? {}
                    : {
                          reasoningEffort: modelId === model ? effort : 'low',
                          reasoningEfforts: effortsOf(modelId).map((choice) => ({
                              id: choice.value,
                              value: choice.value,
                              label: choice.name,
                              default: choice.value === 'low'
                          }))
                      };

            const effortOption =
                options.reasoningEffort === undefined
                    ? []
                    : [{ id: 'reasoning_effort', name: 'Reasoning effort', type: 'select', currentValue: effort, options: effortChoices }];

            return {
                ...(modes.length === 0 ? {} : { modes: { currentModeId: mode, availableModes: modes.map((id) => ({ id, name: id })) } }),
                ...(options.legacyModels
                    ? {
                          models: {
                              currentModelId: model,
                              availableModels: modelChoices.map(({ value, ...choice }) => ({
                                  modelId: value,
                                  ...choice,
                                  _meta: { ...((choice as Frame)._meta as Frame | undefined), ...legacyEffort(value) }
                              }))
                          }
                      }
                    : {
                          configOptions: [
                              { id: 'model', name: 'Model', type: 'select', category: 'model', currentValue: model, options: modelChoices },
                              ...effortOption
                          ]
                      }),
                ...(options.noConfigMethod === true
                    ? { models: { currentModelId: model, availableModels: modelChoices.map(({ value, name }) => ({ modelId: value, name })) } }
                    : {})
            };
        };

        const askPermission = (toolCall: Frame, onAnswer: (outcome: Frame) => void): void => {
            const rpcId = serverRequestId++;
            permission = { rpcId, onAnswer };

            send({
                id: rpcId,
                method: 'session/request_permission',
                params: {
                    sessionId,
                    toolCall,
                    options: [
                        ...(options.onlyAllowAlways === true ? [] : [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }]),
                        { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
                        { optionId: 'no', name: 'Reject', kind: 'reject_once' }
                    ]
                }
            });
        };

        const handlePrompt = (id: unknown, params: Frame): void => {
            const text = promptText(params);
            const images = promptBlocks(params).filter((block) => block.type === 'image').length;
            const history = sessionHistory.get(sessionId) ?? [];
            sessionHistory.set(sessionId, [...history, text]);
            prompt = { rpcId: id as number | string };
            const last = text.split('\n\n').at(-1) ?? text;

            if (last === 'history?') {
                say(`prompts before: ${history.length}`);
                endTurn('end_turn');

                return;
            }

            // The answer the prompt names, in the place this agent has for it when the prompt carried a schema.
            if (last.startsWith('answer:')) {
                const value: unknown = JSON.parse(last.slice(7));
                const asked = options.outputSchemas === 'grok' ? (params._meta as Frame | undefined)?.outputSchema : params.responseFormat;
                const given = options.outputSchemas !== undefined && asked !== undefined;
                say('answered');
                endTurn('end_turn', !given ? {} : options.outputSchemas === 'grok' ? { _meta: { structuredOutput: value } } : { output: value });

                return;
            }

            // Grok's end of a turn whose answer never fit the schema, or whose schema it could not use.
            if (last.startsWith('no answer:')) {
                endTurn('end_turn', { _meta: { structuredOutputError: last.slice(10).trim() } });

                return;
            }

            if (last.startsWith('invalid params:')) {
                prompt = null;
                refuse(id, -32602, last.slice(15).trim());

                return;
            }

            if (last === 'mode?') {
                say(`mode: ${mode}, model: ${model}`);
                endTurn('end_turn');

                return;
            }

            if (last === 'crash') {
                io.exit(1);

                return;
            }

            if (last === 'slow') {
                say('working');

                return;
            }

            // One message that goes on under its id after a thought, as ACP says chunks of one `messageId` append.
            if (last === 'continued') {
                const chunk = (sessionUpdate: string, text: string, messageId?: string): void => {
                    update({ sessionUpdate, content: { type: 'text', text }, ...(messageId === undefined ? {} : { messageId }) });
                };

                chunk('agent_message_chunk', 'First. ', 'm1');
                chunk('agent_thought_chunk', 'Then the rest.');
                chunk('agent_message_chunk', 'Second.', 'm1');
                endTurn('end_turn');

                return;
            }

            // A subagent in a session of its own: announced on this one, then heard under its own session id.
            if (last === 'delegate' || last === 'delegate:ask') {
                const child = `${sessionId}-child`;

                const childUpdate = (fields: Frame): void => {
                    send({ method: 'session/update', params: { sessionId: child, update: fields } });
                };

                const finish = (): void => {
                    childUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Found it.' } });
                    update({ sessionUpdate: 'subagent_update', sessionId: child, state: { state: 'idle', stopReason: 'end_turn' } });
                    say('delegated');
                    endTurn('end_turn');
                };

                update({ sessionUpdate: 'subagent_update', sessionId: child, title: 'Look around', state: { state: 'running' } });
                childUpdate({
                    sessionUpdate: 'tool_call',
                    toolCallId: 'call-1',
                    title: 'Read notes.md',
                    kind: 'read',
                    status: 'pending',
                    rawInput: { path: 'notes.md' }
                });

                if (last === 'delegate') {
                    childUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed' });
                    finish();

                    return;
                }

                const rpcId = serverRequestId++;

                permission = {
                    rpcId,
                    onAnswer: (outcome) => {
                        childUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: outcome.optionId === 'once' ? 'completed' : 'failed' });
                        finish();
                    }
                };

                send({
                    id: rpcId,
                    method: 'session/request_permission',
                    params: {
                        sessionId: child,
                        toolCall: { toolCallId: 'call-1' },
                        options: [
                            { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
                            { optionId: 'no', name: 'Reject', kind: 'reject_once' }
                        ]
                    }
                });

                return;
            }

            if (last === 'plan') {
                update({
                    sessionUpdate: 'plan',
                    entries: [
                        { content: 'Read the code', priority: 'high', status: 'completed' },
                        { content: 'Write the fix', priority: 'medium', status: 'in_progress' }
                    ]
                });

                endTurn('end_turn');

                return;
            }

            if (last === 'refuse' || last === 'max tokens') {
                say('no');
                endTurn(last === 'refuse' ? 'refusal' : 'max_tokens');

                return;
            }

            if (last.startsWith('edit:')) {
                const path = last.slice(5).trim();
                const toolCallId = `call-${++callCounter}`;
                const content = [{ type: 'diff', path, oldText: 'one\ntwo\n', newText: 'one\nthree\n' }];
                update({ sessionUpdate: 'tool_call', toolCallId, title: `Edit ${path}`, kind: 'edit', status: 'pending', locations: [{ path }] });

                askPermission({ toolCallId, title: `Edit ${path}`, kind: 'edit', content }, (outcome) => {
                    const allowed = outcome.outcome === 'selected' && outcome.optionId !== 'no';
                    update({ sessionUpdate: 'tool_call_update', toolCallId, status: allowed ? 'completed' : 'failed', content });
                    endTurn(outcome.outcome === 'cancelled' ? 'cancelled' : 'end_turn');
                });

                return;
            }

            if (last.startsWith('tool:')) {
                const command = last.slice(5).trim();
                const toolCallId = `call-${++callCounter}`;
                update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'I should run it.' } });
                update({ sessionUpdate: 'tool_call', toolCallId, title: `Run ${command}`, kind: 'execute', status: 'pending', rawInput: { command } });

                askPermission({ toolCallId }, (outcome) => {
                    if (outcome.outcome === 'cancelled') {
                        update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
                        endTurn('cancelled');

                        return;
                    }

                    if (outcome.optionId === 'no') {
                        update({
                            sessionUpdate: 'tool_call_update',
                            toolCallId,
                            status: 'failed',
                            content: [{ type: 'content', content: { type: 'text', text: 'rejected' } }]
                        });

                        say('not run');
                        endTurn('end_turn');

                        return;
                    }

                    update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' });

                    update({
                        sessionUpdate: 'tool_call_update',
                        toolCallId,
                        status: 'completed',
                        content: [{ type: 'content', content: { type: 'text', text: `ran ${command} (${String(outcome.optionId)})` } }]
                    });

                    say('done');
                    endTurn('end_turn');
                });

                return;
            }

            // A tool of an MCP server, marked the way Antigravity's ACP server marks one, or run through Grok's `use_tool`.
            if (last.startsWith('mcp:') || last.startsWith('use_tool:')) {
                const toolCallId = `call-${++callCounter}`;
                const [server = '', tool = ''] = last.slice(4).trim().split(' ');
                const toolName = last.slice(9).trim();

                const toolCall = last.startsWith('mcp:')
                    ? { toolCallId, title: `${server}_${tool}`, kind: 'other', rawInput: {}, _meta: { mcp: { server, tool } } }
                    : {
                          toolCallId,
                          title: toolName,
                          kind: 'other',
                          rawInput: { variant: 'UseTool', tool_name: toolName, tool_input: {} },
                          _meta: { 'x.ai/tool': { name: 'use_tool' } }
                      };

                update({ sessionUpdate: 'tool_call', status: 'pending', ...toolCall });

                askPermission(toolCall, (outcome) => {
                    update({ sessionUpdate: 'tool_call_update', toolCallId, status: outcome.optionId === 'no' ? 'failed' : 'completed' });
                    endTurn(outcome.outcome === 'cancelled' ? 'cancelled' : 'end_turn');
                });

                return;
            }

            update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking.' } });
            say(`echo: ${text}${images > 0 ? ` (${images} images)` : ''}`);
            endTurn('end_turn');
        };

        const handle = (frame: Frame): void => {
            const id = frame.id;
            const params = (typeof frame.params === 'object' && frame.params !== null ? frame.params : {}) as Frame;

            if (frame.method === undefined) {
                // The client's answer to a permission request.
                if (permission !== null && id === permission.rpcId) {
                    const answered = permission;
                    permission = null;
                    const result = frame.result as { outcome?: Frame } | undefined;
                    answered.onAnswer(result?.outcome ?? { outcome: 'cancelled' });
                }

                return;
            }

            switch (frame.method) {
                case 'initialize':
                    if (options.refusesNewer === true && params.protocolVersion !== 1) {
                        refuse(id, -32602, 'Invalid params: protocolVersion');

                        return;
                    }

                    respond(id, {
                        protocolVersion: 1,
                        agentCapabilities: {
                            loadSession: options.loadSession ?? true,
                            promptCapabilities: {
                                image: true,
                                audio: false,
                                embeddedContext: options.embeddedContext === true,
                                ...(options.outputSchemas === 'announced' ? { responseFormat: { jsonSchema: {} } } : {})
                            },
                            mcpCapabilities: { http: options.mcp?.http === true, sse: options.mcp?.sse === true },
                            sessionCapabilities: {
                                ...(options.resumeSession ? { resume: {} } : {}),
                                ...(options.closeSession ? { close: {} } : {}),
                                ...(options.deleteSession ? { delete: {} } : {}),
                                ...(options.fork ? { fork: {} } : {})
                            }
                        },
                        authMethods: [...(options.authMethod === undefined ? [] : [{ id: options.authMethod, name: 'Sign in' }]), ...(options.signIns ?? [])],
                        ...(options.metaVersion === undefined || options.version !== undefined
                            ? { agentInfo: { name: 'fake-acp', title: 'Fake ACP', version: options.version ?? '0.0.1' } }
                            : {}),
                        ...(options.metaVersion === undefined ? {} : { _meta: { agentVersion: options.metaVersion } })
                    });

                    return;
                case 'authenticate':
                    if (options.noBrowser === true) {
                        refuse(id, -32603, NO_BROWSER_MESSAGE);

                        return;
                    }

                    authenticated = params.methodId === options.authMethod;
                    respond(id, {});

                    return;
                case 'session/new':
                    if (!authenticated) {
                        refuse(id, -32000, 'Authentication required');

                        return;
                    }

                    sessionId = `fake-session-${Math.random().toString(36).slice(2, 8)}`;
                    sessionHistory.set(sessionId, []);

                    if (options.commandsLater !== true) {
                        listCommands();
                    }

                    respond(id, { sessionId, ...sessionState() });

                    if (options.commandsLater === true) {
                        io.later(listCommands);
                    }

                    return;
                case 'session/load':
                case 'session/resume': {
                    const history = sessionHistory.get(String(params.sessionId));

                    if (!authenticated) {
                        refuse(id, -32000, 'Authentication required');

                        return;
                    }

                    if (history === undefined) {
                        refuse(id, -32002, 'Session not found');

                        return;
                    }

                    sessionId = String(params.sessionId);

                    if (frame.method === 'session/load') {
                        for (const earlier of history) {
                            update({ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: earlier } });
                            update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'replayed' } });
                        }
                    }

                    respond(id, sessionState());

                    if (options.commandsLater === true) {
                        io.later(listCommands);
                    }

                    return;
                }
                case 'session/fork': {
                    const history = sessionHistory.get(String(params.sessionId));

                    if (options.fork !== true) {
                        refuse(id, -32601, 'Method not found: session/fork');

                        return;
                    }

                    if (history === undefined) {
                        refuse(id, -32002, 'Session not found');

                        return;
                    }

                    const forked = `${String(params.sessionId)}-fork-${sessionHistory.size}`;
                    sessionHistory.set(forked, [...history]);
                    respond(id, { sessionId: forked, ...sessionState() });

                    return;
                }
                case 'session/close':
                case 'session/delete':
                    if (!(frame.method === 'session/close' ? options.closeSession : options.deleteSession)) {
                        refuse(id, -32601, `Method not found: ${frame.method}`);

                        return;
                    }

                    sessionHistory.delete(String(params.sessionId));
                    respond(id, {});

                    return;
                case 'session/set_mode':
                    mode = String(params.modeId);
                    respond(id, {});
                    update({ sessionUpdate: 'current_mode_update', currentModeId: mode });

                    return;
                case 'session/set_model': {
                    const wanted = (params._meta as Frame | undefined)?.reasoningEffort;

                    if (wanted !== undefined && options.reasoningEffort === 'reject') {
                        refuse(id, -32602, 'Reasoning effort is locked');

                        return;
                    }

                    model = String(params.modelId);
                    effort = wanted === undefined ? effort : String(wanted);
                    respond(id, {});

                    return;
                }
                case 'session/set_config_option':
                    if (options.noConfigMethod === true) {
                        refuse(id, -32601, 'Method not found: session/set_config_option');

                        return;
                    }

                    if (configFailures > 0) {
                        configFailures -= 1;
                        refuse(id, -32603, 'Internal error');

                        return;
                    }

                    if (params.configId === 'model') {
                        model = String(params.value);
                    }

                    if (params.configId === 'reasoning_effort') {
                        if (options.reasoningEffort === 'reject') {
                            refuse(id, -32602, 'Reasoning effort is locked');

                            return;
                        }

                        effort = String(params.value);
                    }

                    respond(id, { configOptions: sessionState().configOptions ?? [] });

                    return;
                case 'session/prompt':
                    handlePrompt(id, params);

                    return;
                case 'session/cancel':
                    if (permission === null && options.ignoresCancel !== true) {
                        endTurn('cancelled');
                    }

                    return;
                default:
                    if (id !== undefined) {
                        refuse(id, -32601, `Method not found: ${String(frame.method)}`);
                    }
            }
        };

        return {
            onLine: (line) => {
                handle(JSON.parse(line) as Frame);
            }
        };
    };
}

export const fakeAcp: FakeCli = fakeAcpWith({});
