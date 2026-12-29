/*
 * Network-free ACP agent that speaks version 2 of the protocol (schema 2.0.0-alpha.3): `info` and `capabilities` in
 * `initialize`, config options under `configId`, a prompt answered at once with the turn ending on `state_update`,
 * messages sent whole, a call's content in pieces and a command's output under its terminal.
 */
import { acpWire, promptText, type Frame } from './acp-wire.ts';
import type { FakeCli } from './fake-cli.ts';

export interface FakeAcpV2Options {
    // Answers session requests with "authentication required" until `auth/login` names this method.
    authMethod?: string;
    // Advertises and answers `session/fork`.
    fork?: boolean;
    // Announces that a prompt may carry a JSON Schema, by the proposal of the protocol, and gives the answer on its idle.
    outputSchemas?: boolean;
}

function base64(text: string): string {
    return Buffer.from(text, 'utf8').toString('base64');
}

export function fakeAcpV2With(options: FakeAcpV2Options = {}): FakeCli {
    // The sessions of this fake, outside any one process, as a real agent keeps them on disk.
    const sessions = new Set<string>();

    return (io) => {
        let authenticated = options.authMethod === undefined;
        let sessionId = '';
        let mode = 'ask';
        let model = 'fake-small';
        let serverRequestId = 0;
        let callCounter = 0;
        let running = false;
        let permission: { rpcId: number; onAnswer(outcome: Frame): void } | null = null;

        const { send, respond, refuse, update } = acpWire(io, () => sessionId);

        const say = (messageId: string, text: string): void => {
            update({ sessionUpdate: 'agent_message', messageId, content: [{ type: 'text', text }] });
        };

        const idle = (stopReason: string, error?: unknown, answer: Frame = {}): void => {
            if (!running) {
                return;
            }

            running = false;

            update({
                sessionUpdate: 'state_update',
                state: 'idle',
                stopReason,
                usage: { totalTokens: 30, inputTokens: 20, outputTokens: 10 },
                ...(error === undefined ? {} : { error }),
                ...answer
            });
        };

        const configOptions = (): Frame[] => [
            {
                configId: 'model',
                name: 'Model',
                type: 'select',
                category: 'model',
                currentValue: model,
                options: [
                    { value: 'fake-small', name: 'Fake small' },
                    { value: 'fake-large', name: 'Fake large' }
                ]
            },
            {
                configId: 'mode',
                name: 'Mode',
                type: 'select',
                category: 'mode',
                currentValue: mode,
                options: ['ask', 'edit', 'yolo'].map((value) => ({ value, name: value }))
            }
        ];

        const ask = (title: string, subject: Frame, onAnswer: (outcome: Frame) => void): void => {
            const rpcId = serverRequestId++;
            permission = { rpcId, onAnswer };
            update({ sessionUpdate: 'state_update', state: 'requires_action' });

            send({
                id: rpcId,
                method: 'session/request_permission',
                params: {
                    sessionId,
                    title,
                    subject,
                    options: [
                        { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
                        { optionId: 'no', name: 'Reject', kind: 'reject_once' }
                    ]
                }
            });
        };

        const handlePrompt = (id: unknown, params: Frame): void => {
            const text = promptText(params);
            const last = text.split('\n\n').at(-1) ?? text;
            running = true;
            respond(id, {});
            update({ sessionUpdate: 'state_update', state: 'running' });

            if (last === 'slow') {
                return;
            }

            if (last === 'mode?') {
                say('m1', `mode: ${mode}, model: ${model}`);
                idle('end_turn');

                return;
            }

            if (last.startsWith('answer:')) {
                say('m1', 'answered');
                idle('end_turn', undefined, params.responseFormat === undefined ? {} : { output: JSON.parse(last.slice(7)) });

                return;
            }

            // A turn that fails after its prompt was taken, with the JSON-RPC error the prompt names, if any.
            if (last.startsWith('fail:')) {
                const error = last.slice(5).trim();
                say('m1', 'half a reply');
                idle('error', error === '' ? undefined : JSON.parse(error));

                return;
            }

            // A message in chunks that the agent then sends whole, as version 2 lets it.
            if (last === 'streamed') {
                update({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'one ' } });
                update({ sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'two' } });
                say('m1', 'one two');
                idle('end_turn');

                return;
            }

            if (last.startsWith('run:')) {
                const command = last.slice(4).trim();
                const toolCallId = `call-${++callCounter}`;
                const terminalId = `term-${callCounter}`;

                ask(`Run ${command}`, { type: 'command', command, cwd: io.cwd, toolCallId, terminalId }, (outcome) => {
                    if (outcome.outcome !== 'selected' || outcome.optionId === 'no') {
                        update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' });
                        idle(outcome.outcome === 'cancelled' ? 'cancelled' : 'end_turn');

                        return;
                    }

                    update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress', content: [{ type: 'terminal', terminalId }] });
                    update({ sessionUpdate: 'terminal_update', terminalId, command, cwd: io.cwd, output: { data: base64('first\n') } });
                    update({ sessionUpdate: 'terminal_output_chunk', terminalId, data: base64('second\n') });
                    update({ sessionUpdate: 'terminal_update', terminalId, exitStatus: { exitCode: 0 } });
                    update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
                    say('m1', 'ran it');
                    idle('end_turn');
                });

                return;
            }

            // The output of a call that comes piece by piece.
            if (last === 'pieces') {
                const toolCallId = `call-${++callCounter}`;
                update({
                    sessionUpdate: 'tool_call_update',
                    toolCallId,
                    title: 'Look it up',
                    kind: 'search',
                    status: 'in_progress',
                    rawInput: { query: 'it' }
                });
                update({ sessionUpdate: 'tool_call_content_chunk', toolCallId, content: { type: 'content', content: { type: 'text', text: 'found ' } } });
                update({ sessionUpdate: 'tool_call_content_chunk', toolCallId, content: { type: 'content', content: { type: 'text', text: 'it' } } });
                update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' });
                idle('end_turn');

                return;
            }

            if (last.startsWith('edit:')) {
                const path = last.slice(5).trim();
                const name = path.split('/').at(-1) ?? path;
                const toolCallId = `call-${++callCounter}`;

                const patch = [
                    `diff --git a/${name} b/${name}`,
                    'index 1111111..2222222 100644',
                    `--- a/${name}`,
                    `+++ b/${name}`,
                    '@@ -1,2 +1,2 @@',
                    ' one',
                    '-two',
                    '+three',
                    ''
                ].join('\n');

                update({
                    sessionUpdate: 'tool_call_update',
                    toolCallId,
                    title: `Edit ${name}`,
                    kind: 'edit',
                    status: 'completed',
                    content: [{ type: 'diff', changes: [{ operation: 'modify', path }], patch: { format: 'git_patch', text: patch } }]
                });

                idle('end_turn');

                return;
            }

            if (last === 'plan') {
                update({
                    sessionUpdate: 'plan_update',
                    plan: { type: 'items', planId: 'plan-1', entries: [{ content: 'Read the code', priority: 'high', status: 'completed' }] }
                });

                idle('end_turn');

                return;
            }

            say('m1', `echo: ${text}`);
            idle('end_turn');
        };

        const handle = (frame: Frame): void => {
            const id = frame.id;
            const params = (typeof frame.params === 'object' && frame.params !== null ? frame.params : {}) as Frame;

            if (frame.method === undefined) {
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
                    respond(id, {
                        protocolVersion: 2,
                        info: { name: 'fake-acp-v2', title: 'Fake ACP 2', version: '0.0.1' },
                        capabilities: {
                            session: {
                                prompt: { image: {}, embeddedContext: {}, ...(options.outputSchemas ? { responseFormat: { jsonSchema: {} } } : {}) },
                                mcp: { http: {} },
                                ...(options.fork ? { fork: {} } : {})
                            }
                        },
                        authMethods: options.authMethod === undefined ? [] : [{ type: 'agent', methodId: options.authMethod, name: 'Sign in' }]
                    });

                    return;
                case 'auth/login':
                    authenticated = params.methodId === options.authMethod;
                    respond(id, {});

                    return;
                case 'session/new':
                    if (!authenticated) {
                        refuse(id, -32000, 'Authentication required');

                        return;
                    }

                    sessionId = `fake-v2-${Math.random().toString(36).slice(2, 8)}`;
                    sessions.add(sessionId);
                    respond(id, { sessionId, configOptions: configOptions() });

                    return;
                case 'session/resume':
                    if (!sessions.has(String(params.sessionId))) {
                        refuse(id, -32002, 'Session not found');

                        return;
                    }

                    sessionId = String(params.sessionId);
                    respond(id, { configOptions: configOptions() });

                    return;
                case 'session/fork': {
                    if (options.fork !== true || !sessions.has(String(params.sessionId))) {
                        refuse(id, options.fork === true ? -32002 : -32601, options.fork === true ? 'Session not found' : 'Method not found: session/fork');

                        return;
                    }

                    const forked = `${String(params.sessionId)}-fork-${sessions.size}`;
                    sessions.add(forked);
                    respond(id, { sessionId: forked, configOptions: configOptions() });

                    return;
                }
                case 'session/close':
                    respond(id, {});

                    return;
                case 'session/set_config_option':
                    // Version 2 takes a value only with its kind beside it.
                    if (params.type !== 'id') {
                        refuse(id, -32602, 'Invalid params: type');

                        return;
                    }

                    if (params.configId === 'model') {
                        model = String(params.value);
                    } else if (params.configId === 'mode') {
                        mode = String(params.value);
                    }

                    respond(id, { configOptions: configOptions() });

                    return;
                case 'session/prompt':
                    handlePrompt(id, params);

                    return;
                case 'session/cancel':
                    if (permission === null) {
                        idle('cancelled');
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
