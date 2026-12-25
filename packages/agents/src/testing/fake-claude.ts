/*
 * Network-free Claude stream-json fake. Prompt commands exercise permissions, tools, questions,
 * compaction, edits, subagents, interrupts and crashes through the real frame shapes.
 */
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { FakeCli, FakeIo, FakeProgram } from './fake-cli.ts';

const COMPACT_WINDOW = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';
// What every `init` of the fake says it runs.
export const FAKE_CLAUDE_VERSION = '2.1.322';

/* The `env` of a settings blob, or of a settings file's JSON; nothing when it holds none. */
function settingsEnv(json: string | undefined): Record<string, unknown> {
    if (json === undefined) {
        return {};
    }

    try {
        const settings = JSON.parse(json) as { env?: unknown };

        return typeof settings.env === 'object' && settings.env !== null ? (settings.env as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

function readOrUndefined(path: string): string | undefined {
    try {
        return readFileSync(path, 'utf8');
    } catch {
        return undefined;
    }
}

/*
 * Where the session compacts, in the order Claude Code ranks its sources: the `env` of the `--settings` blob, then that
 * of the person's settings.json, then the process environment. Reported in `init` as `compact_window`, a field of the fake.
 */
function compactWindow(io: FakeIo): number | null {
    const configDir = io.env.CLAUDE_CONFIG_DIR ?? (io.env.HOME === undefined ? undefined : join(io.env.HOME, '.claude'));
    const fileEnv = configDir === undefined ? {} : settingsEnv(readOrUndefined(join(configDir, 'settings.json')));
    const value = settingsEnv(flagValue(io.argv, '--settings'))[COMPACT_WINDOW] ?? fileEnv[COMPACT_WINDOW] ?? io.env[COMPACT_WINDOW];
    const window = Number(value);

    return value !== undefined && Number.isInteger(window) && window > 0 ? window : null;
}

/* The value of a flag the CLI takes as `--flag value` or `--flag=value`. */
function flagValue(args: readonly string[], flag: string): string | undefined {
    const at = args.indexOf(flag);

    if (at >= 0) {
        return args[at + 1];
    }

    return args.find((arg) => arg.startsWith(`${flag}=`))?.slice(flag.length + 1);
}

export function fakeClaude(io: FakeIo): FakeProgram {
    const args = io.argv;
    const newSessionId = (): string => `fake-${Math.random().toString(36).slice(2, 8)}`;
    // `/clear` moves the session to a new conversation.
    let sessionId = flagValue(args, '--resume') ?? newSessionId();
    let model = flagValue(args, '--model') ?? 'fake-model';
    let switched = false;
    const out = io.out;
    // What the handshake appended to the system prompt.
    let initializedPrompt: string | null = null;

    let messageCounter = 0;
    // A real message id is unique across processes, which a fork's thread holding a resumed CLI's replies relies on.
    const nonce = Math.random().toString(36).slice(2, 6);
    const usage = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 };
    const noUsage = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };

    const assistantText = (text: string): void => {
        const id = `msg_${nonce}_${++messageCounter}`;
        out({ type: 'stream_event', event: { type: 'message_start', message: { id, model } }, session_id: sessionId });

        out({
            type: 'stream_event',
            event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
            session_id: sessionId
        });

        out({
            type: 'stream_event',
            event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'weighing it' } },
            session_id: sessionId
        });

        out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 }, session_id: sessionId });
        out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }, session_id: sessionId });
        const half = Math.ceil(text.length / 2);

        out({
            type: 'stream_event',
            event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(0, half) } },
            session_id: sessionId
        });

        out({
            type: 'stream_event',
            event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(half) } },
            session_id: sessionId
        });

        // Every frame carries the uuid of its line in the transcript, which is what a fork is cut at.
        out({
            type: 'assistant',
            uuid: `${id}-thinking`,
            message: { id, model, role: 'assistant', content: [{ type: 'thinking', thinking: '' }], usage },
            session_id: sessionId
        });

        out({
            type: 'assistant',
            uuid: `${id}-text`,
            message: { id, model, role: 'assistant', content: [{ type: 'text', text }], usage },
            session_id: sessionId
        });

        out({ type: 'stream_event', event: { type: 'message_stop' }, session_id: sessionId });
    };

    // `origin` says why a turn the CLI opened by itself ran, as in `{ kind: 'task-notification' }`.
    const result = (origin?: { kind: string }): void => {
        out({
            type: 'result',
            subtype: 'success',
            is_error: false,
            num_turns: 1,
            total_cost_usd: 0.01,
            usage,
            // The real CLI reports the model's maximum here whatever `[1m]` said, so the fake does too.
            modelUsage: { [model]: { contextWindow: 1000000 } },
            ...(origin === undefined ? {} : { origin }),
            session_id: sessionId
        });
    };

    // A request the API turned away: a synthetic message with the reason, then a result that failed without saying which error.
    const refusal = (text: string, error: string, status: number): void => {
        const id = `msg_${nonce}_${++messageCounter}`;

        out({
            type: 'assistant',
            uuid: `${id}-text`,
            message: { id, model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] },
            parent_tool_use_id: null,
            error,
            session_id: sessionId
        });

        out({
            type: 'result',
            subtype: 'success',
            is_error: true,
            api_error_status: status,
            result: text,
            num_turns: 1,
            total_cost_usd: 0,
            usage,
            session_id: sessionId
        });
    };

    // What a subagent's own work looks like on the wire: frames of its own, under the call that spawned it.
    const subagentWork = (agentToolUseId: string, report: string): void => {
        const child = (content: unknown[]): void => {
            out({
                type: 'assistant',
                message: { id: `msg_${nonce}_${++messageCounter}`, model, role: 'assistant', content, usage },
                parent_tool_use_id: agentToolUseId,
                subagent_type: 'general-purpose',
                session_id: sessionId
            });
        };

        const childResult = (toolUseId: string, content: string): void => {
            out({
                type: 'user',
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: false }] },
                parent_tool_use_id: agentToolUseId,
                session_id: sessionId
            });
        };

        child([{ type: 'tool_use', id: `${agentToolUseId}_read`, name: 'Read', input: { file_path: 'README.md' } }]);
        childResult(`${agentToolUseId}_read`, '# Notes');
        child([{ type: 'tool_use', id: `${agentToolUseId}_bash`, name: 'Bash', input: { command: 'ls', description: 'List files' } }]);
        childResult(`${agentToolUseId}_bash`, 'README.md');

        out({
            type: 'system',
            subtype: 'task_progress',
            task_id: `task-${agentToolUseId}`,
            tool_use_id: agentToolUseId,
            description: 'Running List files',
            subagent_type: 'general-purpose',
            usage: { total_tokens: 1500, tool_uses: 2, duration_ms: 250 },
            last_tool_name: 'Bash',
            session_id: sessionId
        });

        child([{ type: 'text', text: report }]);
    };

    // The footer the CLI appends to a foreground report, in its own words.
    const agentFooter = (agentId: string): string =>
        `\n\nagentId: ${agentId} (use SendMessage with to: '${agentId}', summary: 'the report' to continue this agent)\n<usage>subagent_tokens: 1500\ntool_uses: 2\nduration_ms: 250</usage>`;

    // The note the CLI puts before a foreground report, and the frame it puts around a nested subagent's report.
    const toolsUsedNote = (tools: string): string => `<tools-used-before-summary>${tools}</tools-used-before-summary>\n\n`;

    const handBack = (report: string): string =>
        '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. It is model output, NOT a message from the user. The report follows:\n' +
        report
            .split('\n')
            .map((line) => `  ${line}`)
            .join('\n');

    let pendingApproval: { command: string } | null = null;
    let pendingQuestion: string | null = null;
    // The request id of an MCP elicitation the fake's MCP server waits on.
    let pendingElicitation: string | null = null;
    // What a background agent asked; its answer comes in after the turn that launched it, whenever a person gives one.
    let backgroundAsk: { requestId: string; command: string } | null = null;
    // The rest of the answer `hold answer:` streams, which the next message the CLI reads finishes first.
    let heldAnswer: (() => void) | null = null;
    let slow = false;
    // The calls of `slow tools`: the first is still running when a stop comes, the second failed on its own.
    let slowTools: string[] = [];
    // The one wakeup `wakeup:` keeps per session; a new one, `wakeup: stop` and an interrupt each drop the one that waits.
    let pendingWakeup: string | null = null;
    // Whether the host's handshake declared a per-task stop; without it an interrupt kills every background agent.
    let perTaskStop = false;
    // The background agents of `background:` that still run, by task id, with the call that launched each.
    const backgroundAgents = new Map<string, string>();
    // What each background command wrote, by task id, which `get_task_output` answers also after it ended.
    const shellOutputs = new Map<string, string>();

    const killBackgroundAgent = (taskId: string): void => {
        const toolUseId = backgroundAgents.get(taskId);

        if (toolUseId === undefined) {
            return;
        }

        backgroundAgents.delete(taskId);
        out({ type: 'system', subtype: 'task_updated', task_id: taskId, patch: { status: 'killed', end_time: 0 }, session_id: sessionId });

        out({
            type: 'system',
            subtype: 'task_notification',
            task_id: taskId,
            tool_use_id: toolUseId,
            status: 'stopped',
            output_file: '',
            summary: 'Stopped',
            session_id: sessionId
        });
    };

    // The two foreground subagents of `two subagents` that have not settled; the turn stays open until both have.
    const openTwo = new Set<string>();

    const settleTwo = (name: 'a-one' | 'a-two', stopped: boolean): void => {
        const toolUseId = name === 'a-one' ? 'toolu_two_a' : 'toolu_two_b';

        if (!openTwo.delete(name)) {
            return;
        }

        if (stopped) {
            out({ type: 'system', subtype: 'task_updated', task_id: name, patch: { status: 'killed', end_time: 0 }, session_id: sessionId });

            out({
                type: 'system',
                subtype: 'task_notification',
                task_id: name,
                tool_use_id: toolUseId,
                status: 'stopped',
                output_file: '',
                summary: 'Stopped',
                session_id: sessionId
            });
        }

        out({
            type: 'user',
            message: {
                role: 'user',
                content: [{ type: 'tool_result', tool_use_id: toolUseId, content: stopped ? 'Stopped' : `${name} done`, is_error: stopped }]
            },
            session_id: sessionId
        });

        if (openTwo.size === 0) {
            assistantText('summarized B');
            result();
        }
    };

    // The rest of a background agent once its request was answered: its call's result, its report, and the turn the CLI opens about it.
    const finishBackgroundAgent = (command: string, allowed: boolean, message: string | undefined): void => {
        const toolUseId = 'toolu_bgask';

        out({
            type: 'user',
            message: {
                role: 'user',
                content: [
                    {
                        type: 'tool_result',
                        tool_use_id: `${toolUseId}_bash`,
                        content: allowed ? `ran: ${command}` : (message ?? 'denied by user'),
                        is_error: !allowed
                    }
                ]
            },
            parent_tool_use_id: toolUseId,
            session_id: sessionId
        });

        const report = allowed ? `the agent ran ${command}` : 'the agent could not run it';

        out({
            type: 'assistant',
            message: { id: `msg_${nonce}_${++messageCounter}`, model, role: 'assistant', content: [{ type: 'text', text: report }], usage },
            parent_tool_use_id: toolUseId,
            session_id: sessionId
        });

        out({
            type: 'system',
            subtype: 'task_notification',
            task_id: 'task-bgask',
            tool_use_id: toolUseId,
            status: 'completed',
            output_file: '',
            summary: report,
            session_id: sessionId
        });

        out({
            type: 'system',
            subtype: 'init',
            session_id: sessionId,
            model,
            claude_code_version: FAKE_CLAUDE_VERSION,
            cwd: io.cwd,
            tools: ['Bash'],
            slash_commands: [],
            argv: args
        });
        assistantText(report);
        result();
    };

    const handleUser = (text: string): void => {
        if (text === 'crash') {
            io.exit(1);

            return;
        }

        // Two foreground subagents beside each other; the turn ends once both settled: a-two when the test runs what is put off, a-one by a `stop_task`.
        if (text === 'two subagents') {
            openTwo.add('a-one').add('a-two');

            for (const [name, toolUseId] of [
                ['a-one', 'toolu_two_a'],
                ['a-two', 'toolu_two_b']
            ] as const) {
                out({
                    type: 'assistant',
                    message: {
                        id: `msg_${nonce}_${++messageCounter}`,
                        model,
                        role: 'assistant',
                        content: [
                            { type: 'tool_use', id: toolUseId, name: 'Agent', input: { description: name, subagent_type: 'general-purpose', prompt: name } }
                        ],
                        usage
                    },
                    session_id: sessionId
                });

                out({
                    type: 'system',
                    subtype: 'task_started',
                    task_id: name,
                    tool_use_id: toolUseId,
                    description: name,
                    subagent_type: 'general-purpose',
                    is_backgrounded: false,
                    spawn_depth: 1,
                    task_type: 'local_agent',
                    prompt: name,
                    session_id: sessionId
                });
            }

            io.later(() => settleTwo('a-two', false));

            return;
        }

        if (text === 'crash loudly') {
            io.err(`${'warming up\n'.repeat(2000)}Error: the fake lost its key\n    at handleUser (fake-claude.ts)\n`);
            io.exit(1);

            return;
        }

        // Over stdio only: a process of the CLI's own, as a dev server an agent started would be.
        if (text === 'start a grandchild') {
            const grandchild = spawn('sleep', ['600'], { stdio: 'ignore' });
            assistantText(`grandchild ${grandchild.pid}`);
            result();

            return;
        }

        /*
         * A background agent that asks to run a command while the turn that launched it ends, framed the way Claude
         * Code 2.1.282 sends it: the request names the agent's own call and its `agent_id`, the result of the turn
         * comes anyway, and the request stays open until it is answered or the CLI takes it back. A line `slow`
         * under it keeps the turn open instead, for a person to stop it; a line `late` holds the agent's command
         * and its request until after the result, when the CLI runs no turn.
         */
        if (text.startsWith('background approval:')) {
            const [first = '', ...rest] = text.split('\n');
            const command = first.slice(20).trim() || 'ls';
            const toolUseId = 'toolu_bgask';

            out({
                type: 'assistant',
                message: {
                    id: `msg_${nonce}_${++messageCounter}`,
                    model,
                    role: 'assistant',
                    content: [
                        { type: 'tool_use', id: toolUseId, name: 'Agent', input: { description: 'check files', prompt: command, run_in_background: true } }
                    ],
                    usage
                },
                session_id: sessionId
            });

            out({
                type: 'system',
                subtype: 'task_started',
                task_id: 'task-bgask',
                tool_use_id: toolUseId,
                description: 'check files',
                subagent_type: 'general-purpose',
                is_backgrounded: true,
                task_type: 'local_agent',
                session_id: sessionId
            });

            out({
                type: 'user',
                message: {
                    role: 'user',
                    content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'Async agent launched successfully.', is_error: false }]
                },
                session_id: sessionId
            });

            const ask = (): void => {
                out({
                    type: 'assistant',
                    message: {
                        id: `msg_${nonce}_${++messageCounter}`,
                        model,
                        role: 'assistant',
                        content: [{ type: 'tool_use', id: `${toolUseId}_bash`, name: 'Bash', input: { command } }],
                        usage
                    },
                    parent_tool_use_id: toolUseId,
                    session_id: sessionId
                });

                backgroundAsk = { requestId: 'req-bg', command };

                out({
                    type: 'control_request',
                    request_id: 'req-bg',
                    request: {
                        subtype: 'can_use_tool',
                        tool_name: 'Bash',
                        display_name: 'Bash',
                        input: { command },
                        description: `Run ${command}`,
                        tool_use_id: `${toolUseId}_bash`,
                        agent_id: 'a-bgask'
                    }
                });
            };

            if (rest.includes('late')) {
                assistantText('the agent runs');
                result();
                io.later(ask);

                return;
            }

            ask();

            if (rest.includes('slow')) {
                slow = true;

                return;
            }

            assistantText('the agent runs');
            result();

            return;
        }

        // Two commands that run until a person stops the turn; the interrupt below answers for them.
        if (text.split('\n').some((line) => line === 'slow tools')) {
            slowTools = [`toolu_${nonce}_${++messageCounter}_running`, `toolu_${nonce}_${messageCounter}_failing`];

            out({
                type: 'assistant',
                message: {
                    id: `msg_${nonce}_${messageCounter}`,
                    model,
                    role: 'assistant',
                    content: slowTools.map((id) => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'sleep 60' } })),
                    usage
                },
                session_id: sessionId
            });

            return;
        }

        // A line of its own, so a prompt with a task brief under it or a message above it still waits.
        if (text.split('\n').some((line) => line === 'slow')) {
            slow = true;
            out({ type: 'stream_event', event: { type: 'message_start', message: { id: `msg_${nonce}_${++messageCounter}`, model } }, session_id: sessionId });

            return;
        }

        // Lines of their own, as the two ways Claude Code 2.1.281 ends a turn it could not get an answer for.
        const limit = text.split('\n').find((line) => line.startsWith('limit:'));

        if (limit !== undefined) {
            const resetsAt = Number(limit.slice(6));

            out({
                type: 'rate_limit_event',
                rate_limit_info: { status: 'rejected', resetsAt, rateLimitType: 'five_hour', utilization: 1 },
                uuid: `rate-${nonce}`,
                session_id: sessionId
            });

            refusal("You've hit your session limit · resets 3pm", 'rate_limit', 429);

            return;
        }

        // A line of its own as well: a tool call whose result is that many bytes, the way a long log or a big file reads back.
        const output = text.split('\n').find((line) => line.startsWith('output:'));

        if (output !== undefined) {
            const bytes = Number(output.slice(7));
            const toolUseId = `toolu_${nonce}_${++messageCounter}`;

            out({
                type: 'assistant',
                message: {
                    id: `msg_${nonce}_${messageCounter}`,
                    model,
                    role: 'assistant',
                    content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command: 'cat build.log' } }],
                    usage
                },
                session_id: sessionId
            });

            const line = 'build step finished without warnings\n';

            out({
                type: 'user',
                message: {
                    role: 'user',
                    content: [
                        { type: 'tool_result', tool_use_id: toolUseId, content: line.repeat(Math.ceil(bytes / line.length)).slice(0, bytes), is_error: false }
                    ]
                },
                session_id: sessionId
            });

            assistantText(`read ${bytes} bytes of build log`);
            result();

            return;
        }

        if (text.split('\n').includes('overloaded')) {
            refusal('API Error: Repeated 529 Overloaded errors', 'overloaded', 529);

            return;
        }

        // From here on the API answers with another model than the CLI was asked for, as an allowlist on Bedrock or Vertex does.
        if (text.startsWith('answer as:')) {
            model = text.slice(10).trim();
            assistantText('swapped');
            result();

            return;
        }

        // A local command answers with a synthetic message and a result that spent nothing, as `/goal` does.
        if (text.startsWith('/goal ')) {
            const id = `msg_${nonce}_${++messageCounter}`;

            out({
                type: 'assistant',
                message: { id, model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: `Goal set: ${text.slice(6).trim()}` }] },
                parent_tool_use_id: null,
                session_id: sessionId
            });

            out({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0, usage: noUsage, session_id: sessionId });

            return;
        }

        // The turn the CLI ends itself, after its Stop hooks sent the agent back too many times in a row.
        if (text === 'stop hook limit') {
            assistantText('Two tests still fail.');

            out({
                type: 'system',
                subtype: 'informational',
                level: 'warning',
                content: 'A hook blocked the turn from ending 9 consecutive times',
                session_id: sessionId
            });

            result();

            return;
        }

        // `/clear` discards the conversation: the reset, a result that spent nothing, and an init under a new session id.
        if (text === '/clear') {
            const previous = sessionId;
            sessionId = newSessionId();
            out({ type: 'conversation_reset', new_conversation_id: sessionId, uuid: `reset-${nonce}`, session_id: previous, trigger: 'clear' });
            out({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, total_cost_usd: 0, usage: noUsage, session_id: sessionId });
            out({
                type: 'system',
                subtype: 'init',
                session_id: sessionId,
                model,
                claude_code_version: FAKE_CLAUDE_VERSION,
                cwd: io.cwd,
                tools: ['Bash'],
                slash_commands: [],
                argv: args
            });

            return;
        }

        if (text === 'compact') {
            out({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 5000 }, session_id: sessionId });
            assistantText('compacted');
            result();

            return;
        }

        if (text.startsWith('ask:')) {
            const question = text.slice(4).trim();
            pendingQuestion = question;

            out({
                type: 'control_request',
                request_id: 'req-q',
                request: {
                    subtype: 'can_use_tool',
                    tool_name: 'AskUserQuestion',
                    input: {
                        questions: [
                            {
                                question,
                                header: 'Choice',
                                options: [
                                    { label: 'Red', description: 'Warm' },
                                    { label: 'Blue', description: 'Cool' }
                                ],
                                multiSelect: false
                            }
                        ]
                    },
                    tool_use_id: 'toolu_q'
                }
            });

            return;
        }

        if (text.startsWith('write:')) {
            const [path = '', ...rest] = text.slice(6).trim().split(' ');
            const content = `${rest.join(' ')}\n`;
            // Against the CLI's own folder: in a test the fake shares the test runner's working directory.
            writeFileSync(resolve(io.cwd, path), content);
            const id = `msg_${nonce}_${++messageCounter}`;

            out({
                type: 'assistant',
                message: {
                    id,
                    model,
                    role: 'assistant',
                    content: [{ type: 'tool_use', id: 'toolu_write', name: 'Write', input: { file_path: path, content } }],
                    usage
                },
                session_id: sessionId
            });

            out({
                type: 'user',
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_write', content: `wrote ${path}`, is_error: false }] },
                session_id: sessionId
            });

            assistantText('written');
            result();

            return;
        }

        // `delegate late:` sends the subagent's first work before `task_started`, an order the CLI does not promise to avoid.
        const late = text.startsWith('delegate late:');

        if (late || text.startsWith('delegate:')) {
            const description = text.slice(text.indexOf(':') + 1).trim();
            const report = '# Report\n\n- one\n- two';

            out({
                type: 'assistant',
                message: {
                    id: `msg_${nonce}_${++messageCounter}`,
                    model,
                    role: 'assistant',
                    content: [
                        {
                            type: 'tool_use',
                            id: 'toolu_delegate',
                            name: 'Agent',
                            input: { description, subagent_type: 'general-purpose', prompt: `Do this: ${description}` }
                        }
                    ],
                    usage
                },
                session_id: sessionId
            });

            const taskStarted = (): void => {
                out({
                    type: 'system',
                    subtype: 'task_started',
                    task_id: 'task-delegate',
                    tool_use_id: 'toolu_delegate',
                    description,
                    subagent_type: 'general-purpose',
                    is_backgrounded: false,
                    spawn_depth: 1,
                    task_type: 'local_agent',
                    prompt: `Do this: ${description}`,
                    session_id: sessionId
                });
            };

            if (!late) {
                taskStarted();
            }

            subagentWork('toolu_delegate', report);

            if (late) {
                taskStarted();
            }

            out({
                type: 'user',
                message: {
                    role: 'user',
                    content: [
                        {
                            type: 'tool_result',
                            tool_use_id: 'toolu_delegate',
                            content: `${toolsUsedNote('Read, Bash')}${report}${agentFooter('agent_fake')}`,
                            is_error: false
                        }
                    ]
                },
                session_id: sessionId
            });

            assistantText('summarized');
            result();

            return;
        }

        /*
         * A background agent that opens a foreground one of its own, in the order Claude Code 2.1.282 streams it:
         * the grandchild's call and result come as frames of its parent, its own steps not at all, and its
         * `task_started` says how deep it runs and nothing of whose it is.
         */
        if (text.startsWith('nested:')) {
            const summary = text.slice(7).trim() || 'done';

            const task = (frame: Record<string, unknown>): void => {
                out({ type: 'system', session_id: sessionId, ...frame });
            };

            const underMiddle = (message: Record<string, unknown>, type: 'assistant' | 'user'): void => {
                out({ type, message, parent_tool_use_id: 'toolu_middle', session_id: sessionId });
            };

            out({
                type: 'assistant',
                message: {
                    id: `msg_${nonce}_${++messageCounter}`,
                    model,
                    role: 'assistant',
                    content: [
                        {
                            type: 'tool_use',
                            id: 'toolu_middle',
                            name: 'Agent',
                            input: { description: 'middle agent', subagent_type: 'general-purpose', prompt: summary, run_in_background: true }
                        }
                    ],
                    usage
                },
                session_id: sessionId
            });

            task({
                subtype: 'task_started',
                task_id: 'a-middle',
                tool_use_id: 'toolu_middle',
                description: 'middle agent',
                subagent_type: 'general-purpose',
                is_backgrounded: true,
                spawn_depth: 1,
                task_type: 'local_agent',
                prompt: summary
            });

            out({
                type: 'user',
                message: {
                    role: 'user',
                    content: [{ type: 'tool_result', tool_use_id: 'toolu_middle', content: 'Async agent launched successfully.', is_error: false }]
                },
                session_id: sessionId
            });

            assistantText('sent');
            result();

            io.later(() => {
                underMiddle(
                    {
                        id: `msg_${nonce}_${++messageCounter}`,
                        model,
                        role: 'assistant',
                        content: [{ type: 'tool_use', id: 'toolu_leaf', name: 'Agent', input: { description: 'leaf agent', prompt: 'echo PONG' } }],
                        usage
                    },
                    'assistant'
                );

                task({
                    subtype: 'task_started',
                    task_id: 'a-leaf',
                    tool_use_id: 'toolu_leaf',
                    description: 'leaf agent',
                    subagent_type: 'general-purpose',
                    is_backgrounded: false,
                    spawn_depth: 2,
                    task_type: 'local_agent',
                    prompt: 'echo PONG'
                });

                task({ subtype: 'task_updated', task_id: 'a-leaf', patch: { status: 'completed', end_time: 0 } });
                task({ subtype: 'task_notification', task_id: 'a-leaf', tool_use_id: 'toolu_leaf', status: 'completed', output_file: '', summary: 'PONG' });

                underMiddle(
                    {
                        role: 'user',
                        content: [{ type: 'tool_result', tool_use_id: 'toolu_leaf', content: `${handBack('PONG')}${agentFooter('a-leaf')}`, is_error: false }]
                    },
                    'user'
                );

                underMiddle(
                    { id: `msg_${nonce}_${++messageCounter}`, model, role: 'assistant', content: [{ type: 'text', text: `the leaf said PONG` }], usage },
                    'assistant'
                );

                task({ subtype: 'task_updated', task_id: 'a-middle', patch: { status: 'completed', end_time: 0 } });

                task({
                    subtype: 'task_notification',
                    task_id: 'a-middle',
                    tool_use_id: 'toolu_middle',
                    status: 'completed',
                    output_file: '',
                    summary,
                    usage: { total_tokens: 1500, tool_uses: 1, duration_ms: 250 }
                });

                out({
                    type: 'system',
                    subtype: 'init',
                    session_id: sessionId,
                    model,
                    claude_code_version: FAKE_CLAUDE_VERSION,
                    cwd: io.cwd,
                    tools: ['Bash'],
                    slash_commands: [],
                    argv: args
                });
                assistantText(`done: ${summary}`);
                result();
            });

            return;
        }

        /*
         * A self-paced loop: `wakeup: <epoch ms>` schedules a wakeup for that time, `wakeup: stop` cancels the one that
         * waits. The turn the wakeup starts comes later, with no user frame of the host's.
         */
        if (text.startsWith('wakeup:')) {
            const at = text.slice(7).trim();
            const stop = at === 'stop';
            const toolUseId = `toolu_wakeup_${++messageCounter}`;
            pendingWakeup = stop ? null : toolUseId;
            const input = stop ? { stop: true } : { delaySeconds: 60, reason: 'check the build', prompt: '/loop check the build' };
            const output = stop
                ? { scheduledFor: 0, clampedDelaySeconds: 0, wasClamped: false, stopped: true, cancelledWakeups: 1 }
                : { scheduledFor: Number(at), clampedDelaySeconds: 60, wasClamped: false };

            out({
                type: 'assistant',
                message: {
                    id: `msg_${nonce}_${++messageCounter}`,
                    model,
                    role: 'assistant',
                    content: [{ type: 'tool_use', id: toolUseId, name: 'ScheduleWakeup', input }],
                    usage
                },
                session_id: sessionId
            });

            out({
                type: 'user',
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: stop ? 'Loop ended.' : 'Wakeup scheduled.' }] },
                tool_use_result: output,
                session_id: sessionId
            });

            assistantText(stop ? 'loop ended' : 'back soon');
            result();

            if (!stop) {
                io.later(() => {
                    if (pendingWakeup !== toolUseId) {
                        return;
                    }

                    pendingWakeup = null;
                    out({
                        type: 'system',
                        subtype: 'init',
                        session_id: sessionId,
                        model,
                        claude_code_version: FAKE_CLAUDE_VERSION,
                        cwd: io.cwd,
                        tools: ['Bash'],
                        slash_commands: [],
                        argv: args
                    });
                    assistantText('the build is green');
                    result();
                });
            }

            return;
        }

        if (text.startsWith('background:')) {
            const summary = text.slice(11).trim() || 'done';
            const id = `msg_${nonce}_${++messageCounter}`;

            out({
                type: 'assistant',
                message: {
                    id,
                    model,
                    role: 'assistant',
                    content: [
                        { type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: { description: summary, prompt: summary, run_in_background: true } }
                    ],
                    usage
                },
                session_id: sessionId
            });

            out({
                type: 'system',
                subtype: 'task_started',
                task_id: 'task-agent',
                tool_use_id: 'toolu_agent',
                description: summary,
                subagent_type: 'general-purpose',
                is_backgrounded: true,
                task_type: 'local_agent',
                session_id: sessionId
            });

            out({
                type: 'user',
                message: {
                    role: 'user',
                    content: [{ type: 'tool_result', tool_use_id: 'toolu_agent', content: 'Async agent launched successfully.', is_error: false }]
                },
                session_id: sessionId
            });

            backgroundAgents.set('task-agent', 'toolu_agent');
            assistantText('I will report back');
            result();

            // What the real CLI does after the turn ended: the subagent works on, and only later come a
            // notification, a fresh init, an assistant message of its own and a result, with no user frame.
            io.later(() => {
                if (!backgroundAgents.delete('task-agent')) {
                    return;
                }

                subagentWork('toolu_agent', `the subagent says: ${summary}`);

                io.later(() => {
                    out({
                        type: 'system',
                        subtype: 'task_notification',
                        task_id: 'task-agent',
                        tool_use_id: 'toolu_agent',
                        status: 'completed',
                        output_file: '',
                        summary,
                        usage: { total_tokens: 1500, tool_uses: 2, duration_ms: 250 },
                        session_id: sessionId
                    });

                    out({
                        type: 'system',
                        subtype: 'init',
                        session_id: sessionId,
                        model,
                        claude_code_version: FAKE_CLAUDE_VERSION,
                        cwd: io.cwd,
                        tools: ['Bash'],
                        slash_commands: [],
                        argv: args
                    });
                    assistantText(`the subagent says: ${summary}`);
                    result();
                });
            });

            return;
        }

        /*
         * A background subagent that sends a command to the background and answers at once, the way Claude
         * Code 2.1.282 runs one: its notification opens a turn with that answer while the command runs on.
         * The command's end takes the subagent up again, which notifies once more, and only the turn that
         * opens then has what the command came to.
         */
        if (text.startsWith('background command:')) {
            // The first line only: a task brief follows it.
            const command = text.split('\n')[0]!.slice(19).trim() || 'sleep 30';
            const agentUse = 'toolu_cmd_agent';
            const bashUse = 'toolu_cmd_bash';

            const subagent = (content: unknown[]): void => {
                out({
                    type: 'assistant',
                    message: { id: `msg_${nonce}_${++messageCounter}`, model, role: 'assistant', content, usage },
                    parent_tool_use_id: agentUse,
                    session_id: sessionId
                });
            };

            const subagentResult = (toolUseId: string, content: string): void => {
                out({
                    type: 'user',
                    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content, is_error: false }] },
                    parent_tool_use_id: agentUse,
                    session_id: sessionId
                });
            };

            const agentNotified = (summary: string): void => {
                out({
                    type: 'system',
                    subtype: 'task_notification',
                    task_id: 'task-cmd-agent',
                    status: 'completed',
                    output_file: '',
                    summary,
                    usage: { total_tokens: 1500, tool_uses: 1, duration_ms: 250 },
                    session_id: sessionId
                });

                out({
                    type: 'system',
                    subtype: 'init',
                    session_id: sessionId,
                    model,
                    claude_code_version: FAKE_CLAUDE_VERSION,
                    cwd: io.cwd,
                    tools: ['Bash'],
                    slash_commands: [],
                    argv: args
                });
            };

            out({
                type: 'assistant',
                message: {
                    id: `msg_${nonce}_${++messageCounter}`,
                    model,
                    role: 'assistant',
                    content: [{ type: 'tool_use', id: agentUse, name: 'Agent', input: { description: 'Run it', prompt: command, run_in_background: true } }],
                    usage
                },
                session_id: sessionId
            });

            out({
                type: 'system',
                subtype: 'task_started',
                task_id: 'task-cmd-agent',
                tool_use_id: agentUse,
                description: 'Run it',
                subagent_type: 'general-purpose',
                is_backgrounded: true,
                task_type: 'local_agent',
                session_id: sessionId
            });

            out({
                type: 'user',
                message: {
                    role: 'user',
                    content: [{ type: 'tool_result', tool_use_id: agentUse, content: 'Async agent launched successfully.', is_error: false }]
                },
                session_id: sessionId
            });

            assistantText('started');
            result();

            io.later(() => {
                subagent([{ type: 'tool_use', id: bashUse, name: 'Bash', input: { command, run_in_background: true } }]);

                out({
                    type: 'system',
                    subtype: 'task_started',
                    task_id: 'b-cmd',
                    tool_use_id: bashUse,
                    description: command,
                    task_type: 'local_bash',
                    is_backgrounded: true,
                    session_id: sessionId
                });

                subagentResult(bashUse, 'Command running in background with ID: b-cmd.');
                subagent([{ type: 'text', text: 'Command started in the background.' }]);
                agentNotified('Agent "Run it" finished');
                assistantText('the subagent says: Command started in the background.');
                result();

                io.later(() => {
                    out({ type: 'system', subtype: 'task_updated', task_id: 'b-cmd', patch: { status: 'completed', end_time: 30000 }, session_id: sessionId });

                    out({
                        type: 'system',
                        subtype: 'task_notification',
                        task_id: 'b-cmd',
                        tool_use_id: bashUse,
                        status: 'completed',
                        output_file: '',
                        summary: `Background command "${command}" completed (exit code 0)`,
                        session_id: sessionId
                    });

                    subagent([{ type: 'tool_use', id: 'toolu_cmd_read', name: 'Read', input: { file_path: 'b-cmd.output' } }]);
                    subagentResult('toolu_cmd_read', 'DONE');
                    subagent([{ type: 'text', text: 'The command printed DONE.' }]);
                    agentNotified('Agent "Run it" finished');
                    assistantText('the subagent reports: DONE');
                    result();
                });
            });

            return;
        }

        /*
         * A command the main agent sends to the background, framed the way Claude Code 2.1.322 runs one. It ends
         * before the turn's last answer with `background bash: early`, after the turn otherwise. Either way its
         * notification opens a turn of the CLI's own once the turn that started it ended, which says what it came to.
         * With `background bash: refused` the API refuses the login in that turn.
         */
        if (text.startsWith('background bash:')) {
            const how = text.slice(16).trim();
            const early = how === 'early';
            const toolUseId = 'toolu_bg_bash';

            const ended = (): void => {
                out({ type: 'system', subtype: 'task_updated', task_id: 'b-bash', patch: { status: 'completed', end_time: 30000 }, session_id: sessionId });

                out({
                    type: 'system',
                    subtype: 'task_notification',
                    task_id: 'b-bash',
                    tool_use_id: toolUseId,
                    status: 'completed',
                    output_file: '',
                    summary: 'Background command "make build" completed (exit code 0)',
                    session_id: sessionId
                });
            };

            out({
                type: 'assistant',
                message: {
                    id: `msg_${nonce}_${++messageCounter}`,
                    model,
                    role: 'assistant',
                    content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input: { command: 'make build', run_in_background: true } }],
                    usage
                },
                session_id: sessionId
            });

            out({
                type: 'system',
                subtype: 'task_started',
                task_id: 'b-bash',
                tool_use_id: toolUseId,
                description: 'make build',
                task_type: 'local_bash',
                is_backgrounded: true,
                session_id: sessionId
            });

            shellOutputs.set('b-bash', 'compiling\n');

            out({
                type: 'user',
                message: {
                    role: 'user',
                    content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'Command running in background with ID: b-bash.', is_error: false }]
                },
                session_id: sessionId
            });

            if (early) {
                ended();
            }

            assistantText('the build runs');
            result();

            io.later(() => {
                if (!early) {
                    ended();
                }

                out({
                    type: 'system',
                    subtype: 'init',
                    session_id: sessionId,
                    model,
                    claude_code_version: FAKE_CLAUDE_VERSION,
                    cwd: io.cwd,
                    tools: ['Bash'],
                    slash_commands: [],
                    argv: args
                });

                if (how === 'refused') {
                    refusal('OAuth token has expired. Please run /login', 'authentication_failed', 401);

                    return;
                }

                assistantText('the build passed');
                result({ kind: 'task-notification' });
            });

            return;
        }

        /*
         * A two-phase workflow, framed the way Claude Code 2.1.282 streams one: the call answers at launch,
         * and its agents send no frames of their own; only some progress frames carry a report of the whole run.
         */
        if (text.startsWith('workflow:')) {
            const summary = text.slice(9).trim() || 'Write a file, then read it';

            const task = (frame: Record<string, unknown>): void => {
                out({ type: 'system', task_id: 'wf-task', session_id: sessionId, ...frame });
            };

            const phases = [
                { type: 'workflow_phase', index: 1, title: 'Write' },
                { type: 'workflow_phase', index: 2, title: 'Read' }
            ];

            const writer = { type: 'workflow_agent', index: 1, label: 'write-file', phaseIndex: 1, phaseTitle: 'Write', agentId: 'a-writer', startedAt: 1000 };
            const reader = { type: 'workflow_agent', index: 2, label: 'read-file', phaseIndex: 2, phaseTitle: 'Read', agentId: 'a-reader', startedAt: 6000 };
            const writerDone = { ...writer, state: 'done', lastToolName: 'Write', tokens: 16264, toolCalls: 1, durationMs: 5000 };

            const progress = (description: string, report?: unknown[]): void => {
                task({
                    subtype: 'task_progress',
                    tool_use_id: 'toolu_wf',
                    description,
                    usage: { total_tokens: 16264, tool_uses: 1, duration_ms: 5000 },
                    last_tool_name: description.split(': ')[1],
                    summary,
                    ...(report === undefined ? {} : { workflow_progress: report })
                });
            };

            out({
                type: 'assistant',
                message: {
                    id: `msg_${nonce}_${++messageCounter}`,
                    model,
                    role: 'assistant',
                    content: [{ type: 'tool_use', id: 'toolu_wf', name: 'Workflow', input: { script: 'export const meta = { name: "write-and-read" }' } }],
                    usage
                },
                session_id: sessionId
            });

            out({
                type: 'system',
                subtype: 'background_tasks_changed',
                tasks: [{ task_id: 'wf-task', task_type: 'local_workflow', description: summary }],
                session_id: sessionId
            });

            task({ subtype: 'task_started', tool_use_id: 'toolu_wf', description: summary, task_type: 'local_workflow', workflow_name: 'write-and-read' });

            out({
                type: 'user',
                message: {
                    role: 'user',
                    content: [
                        {
                            type: 'tool_result',
                            tool_use_id: 'toolu_wf',
                            content: `Workflow launched in background. Task ID: wf-task\nSummary: ${summary}\nRun ID: wf_fake`,
                            is_error: false
                        }
                    ]
                },
                session_id: sessionId
            });

            progress('Write: write-file', [...phases, { ...writer, state: 'start' }]);
            assistantText('the workflow runs');
            result();

            io.later(() => {
                progress('Write: write-file');
                progress('Read: read-file', [...phases, writerDone, { ...reader, state: 'start' }]);
                progress('Read: read-file', [...phases, writerDone, { ...reader, state: 'done', lastToolName: 'Read', durationMs: 4000 }]);
                out({ type: 'system', subtype: 'background_tasks_changed', tasks: [], session_id: sessionId });
                task({ subtype: 'task_updated', patch: { status: 'completed', end_time: 10000 } });

                task({
                    subtype: 'task_notification',
                    tool_use_id: 'toolu_wf',
                    status: 'completed',
                    output_file: '',
                    summary: `Dynamic workflow "${summary}" completed`,
                    usage: { total_tokens: 32403, tool_uses: 2, duration_ms: 9000 }
                });

                out({
                    type: 'system',
                    subtype: 'init',
                    session_id: sessionId,
                    model,
                    claude_code_version: FAKE_CLAUDE_VERSION,
                    cwd: io.cwd,
                    tools: ['Bash'],
                    slash_commands: [],
                    argv: args
                });
                assistantText('the workflow is done');
                result();
            });

            return;
        }

        if (text.startsWith('run:')) {
            const command = text.slice(4).trim();
            const id = `msg_${nonce}_${++messageCounter}`;

            out({
                type: 'assistant',
                message: { id, model, role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_run', name: 'Bash', input: { command } }], usage },
                session_id: sessionId
            });

            // The frames the real CLI emits around a long Bash call, in its order and shape.
            out({
                type: 'system',
                subtype: 'task_started',
                task_id: 'task-1',
                tool_use_id: 'toolu_run',
                description: `Run ${command}`,
                is_backgrounded: false,
                task_type: 'local_bash',
                session_id: sessionId
            });

            out({
                type: 'tool_progress',
                tool_use_id: 'toolu_run',
                tool_name: 'Bash',
                parent_tool_use_id: null,
                elapsed_time_seconds: 30,
                task_id: 'task-1',
                session_id: sessionId
            });

            out({
                type: 'system',
                subtype: 'task_notification',
                task_id: 'task-1',
                tool_use_id: 'toolu_run',
                status: 'completed',
                output_file: '',
                summary: `Run ${command}`,
                session_id: sessionId
            });

            out({
                type: 'user',
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_run', content: `ran: ${command}`, is_error: false }] },
                session_id: sessionId
            });

            assistantText('done');
            result();

            return;
        }

        // An MCP server asking the person something: `elicit:` a yes or no, `elicit form:` a field, `elicit url:` a sign-in link.
        if (text.startsWith('elicit')) {
            const [kind, message = ''] = text.split(/:\s*/, 2);
            const requestedSchema =
                kind === 'elicit form' ? { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } : { type: 'object', properties: {} };
            pendingElicitation = 'req-elicit';

            out({
                type: 'control_request',
                request_id: pendingElicitation,
                request: {
                    subtype: 'elicitation',
                    mcp_server_name: 'tracker',
                    message,
                    ...(kind === 'elicit url'
                        ? { mode: 'url', url: 'https://tracker.example/sign-in', elicitation_id: 'el-1' }
                        : { mode: 'form', requested_schema: requestedSchema }),
                    display_name: 'Tracker'
                }
            });

            return;
        }

        if (text.startsWith('tool:')) {
            const command = text.slice(5).trim();
            const id = `msg_${nonce}_${++messageCounter}`;

            out({
                type: 'assistant',
                message: { id, model, role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command } }], usage },
                session_id: sessionId
            });

            pendingApproval = { command };

            out({
                type: 'control_request',
                request_id: 'req-1',
                request: {
                    subtype: 'can_use_tool',
                    tool_name: 'Bash',
                    input: { command },
                    tool_use_id: 'toolu_1',
                    description: 'Run a command',
                    permission_suggestions: [
                        { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: `${command}:*` }], behavior: 'allow', destination: 'session' }
                    ]
                }
            });

            return;
        }

        // A steer that comes while the model still writes is read once the answer is done, as Claude Code does.
        if (text.startsWith('hold answer:')) {
            const answer = text.slice('hold answer:'.length).trim();
            const id = `msg_${nonce}_${++messageCounter}`;
            const half = Math.ceil(answer.length / 2);
            out({ type: 'stream_event', event: { type: 'message_start', message: { id, model } }, session_id: sessionId });
            out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, session_id: sessionId });

            out({
                type: 'stream_event',
                event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer.slice(0, half) } },
                session_id: sessionId
            });

            heldAnswer = () => {
                out({
                    type: 'stream_event',
                    event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer.slice(half) } },
                    session_id: sessionId
                });

                out({
                    type: 'assistant',
                    uuid: `${id}-text`,
                    message: { id, model, role: 'assistant', content: [{ type: 'text', text: answer }], usage },
                    session_id: sessionId
                });

                out({ type: 'stream_event', event: { type: 'message_stop' }, session_id: sessionId });
            };

            return;
        }

        if (text === 'system?') {
            assistantText(initializedPrompt ?? 'none');
            result();

            return;
        }

        assistantText(`echo: ${text}`);
        result();
    };

    const handleControlResponse = (response: Record<string, unknown>): void => {
        const inner = response.response as
            | { behavior?: string; message?: string; updatedInput?: { answers?: Record<string, string> }; updatedPermissions?: unknown[]; action?: string }
            | undefined;

        if (pendingElicitation !== null && response.request_id === pendingElicitation) {
            pendingElicitation = null;
            assistantText(`the MCP server heard ${inner?.action ?? 'nothing'}`);
            result();

            return;
        }

        if (backgroundAsk !== null && response.request_id === backgroundAsk.requestId) {
            const { command } = backgroundAsk;
            backgroundAsk = null;
            finishBackgroundAgent(command, inner?.behavior === 'allow', inner?.message);

            return;
        }

        if (pendingQuestion) {
            const answer = inner?.updatedInput?.answers?.[pendingQuestion] ?? 'no answer';
            pendingQuestion = null;
            assistantText(`you chose ${answer}`);
            result();

            return;
        }

        const approval = pendingApproval;
        pendingApproval = null;

        if (!approval) {
            return;
        }

        if (inner?.behavior === 'allow') {
            const always = Array.isArray(inner.updatedPermissions) && inner.updatedPermissions.length > 0;

            out({
                type: 'user',
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: `ran: ${approval.command}`, is_error: false }] },
                session_id: sessionId
            });

            assistantText(always ? 'done, remembered' : 'done');
        } else {
            out({
                type: 'user',
                // The CLI hands the deny message to the model as the tool's result.
                message: {
                    role: 'user',
                    content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: inner?.message ?? 'denied by user', is_error: true }]
                },
                session_id: sessionId
            });

            assistantText('denied');
        }

        result();
    };

    out({
        type: 'system',
        subtype: 'init',
        session_id: sessionId,
        model,
        claude_code_version: FAKE_CLAUDE_VERSION,
        cwd: io.cwd,
        tools: ['Bash'],
        slash_commands: ['compact', 'review'],
        argv: args,
        compact_window: compactWindow(io)
    });

    return {
        onLine: (line) => {
            const frame = JSON.parse(line) as Record<string, unknown>;

            if (frame.type === 'user') {
                const finishAnswer = heldAnswer;
                heldAnswer = null;
                finishAnswer?.();

                if (args.includes('--replay-user-messages') && typeof frame.uuid === 'string') {
                    out(frame);
                }

                // The CLI opens a turn with its init frame, which names the model a `set_model` switched to.
                if (switched) {
                    switched = false;
                    out({
                        type: 'system',
                        subtype: 'init',
                        session_id: sessionId,
                        model,
                        claude_code_version: FAKE_CLAUDE_VERSION,
                        cwd: io.cwd,
                        tools: ['Bash'],
                        slash_commands: ['compact', 'review'],
                        argv: args
                    });
                }

                const message = frame.message as { content: Array<{ text?: string }> };
                // Attached pictures stand in front of the text.
                handleUser(message.content.find((block) => block.text !== undefined)?.text ?? '');
            } else if (frame.type === 'control_response') {
                handleControlResponse(frame.response as Record<string, unknown>);
            } else if (frame.type === 'control_request') {
                const request = frame.request as {
                    subtype: string;
                    task_id?: string;
                    appendSystemPrompt?: unknown;
                    model?: unknown;
                    perTaskStopAffordance?: unknown;
                };

                // Answers from here on come from the model the host switched to.
                if (request.subtype === 'set_model' && typeof request.model === 'string') {
                    model = request.model;
                    switched = true;
                }

                // The handshake a host opens with before its first message; the answer says what this CLI offers.
                if (request.subtype === 'initialize') {
                    initializedPrompt = typeof request.appendSystemPrompt === 'string' ? request.appendSystemPrompt : null;
                    perTaskStop = request.perTaskStopAffordance === true;

                    out({
                        type: 'control_response',
                        response: {
                            subtype: 'success',
                            request_id: frame.request_id,
                            response: {
                                commands: [
                                    { name: 'compact', description: 'Clear conversation history but keep a summary in context', argumentHint: '' },
                                    { name: 'review', description: 'Review a pull request', argumentHint: '' }
                                ],
                                agents: [{ name: 'general-purpose', description: 'General-purpose agent' }],
                                output_style: 'default',
                                available_output_styles: ['default'],
                                models: [{ value: model, displayName: model, description: 'The fake model' }],
                                account: { subscriptionType: 'max' },
                                pid: 1
                            }
                        }
                    });

                    return;
                }

                if (request.subtype === 'get_task_output') {
                    const output = request.task_id === undefined ? undefined : shellOutputs.get(request.task_id);

                    out({
                        type: 'control_response',
                        response:
                            output === undefined
                                ? { subtype: 'error', request_id: frame.request_id, error: `No background task ${request.task_id}` }
                                : {
                                      subtype: 'success',
                                      request_id: frame.request_id,
                                      response: { output, total_bytes: Buffer.byteLength(output), truncated: false }
                                  }
                    });

                    return;
                }

                out({ type: 'control_response', response: { subtype: 'success', request_id: frame.request_id, response: {} } });

                if (request.subtype === 'stop_task' && (request.task_id === 'a-one' || request.task_id === 'a-two')) {
                    settleTwo(request.task_id, true);
                }

                if (request.subtype === 'stop_task' && request.task_id !== undefined) {
                    killBackgroundAgent(request.task_id);
                }

                // An interrupt spares background agents only for a host that declared a stop for each (Claude Agent SDK 0.3.330).
                if (request.subtype === 'interrupt' && !perTaskStop) {
                    for (const taskId of [...backgroundAgents.keys()]) {
                        killBackgroundAgent(taskId);
                    }
                }

                if (request.subtype === 'interrupt') {
                    pendingWakeup = null;
                }

                // The CLI takes back what the MCP server asked once its turn is interrupted.
                if (request.subtype === 'interrupt' && pendingElicitation !== null) {
                    out({ type: 'control_cancel_request', request_id: pendingElicitation });
                    pendingElicitation = null;
                    assistantText('[interrupted]');
                    result();
                }

                if (request.subtype === 'interrupt' && slow) {
                    slow = false;
                    assistantText('[interrupted]');
                    result();
                }

                // How Claude Code answers a stop during a call: the running call rejected, then a result for the aborted tools.
                if (request.subtype === 'interrupt' && slowTools.length > 0) {
                    const [running = '', failing = ''] = slowTools;
                    slowTools = [];

                    out({
                        type: 'user',
                        message: {
                            role: 'user',
                            content: [
                                { type: 'tool_result', tool_use_id: running, content: "The user doesn't want to proceed with this tool use.", is_error: true },
                                { type: 'tool_result', tool_use_id: failing, content: 'Process exited with code 1', is_error: true }
                            ]
                        },
                        parent_tool_use_id: null,
                        tool_result_meta: [{ id: running, non_execution_kind: 'user-rejected' }],
                        session_id: sessionId
                    });

                    out({
                        type: 'result',
                        subtype: 'error_during_execution',
                        is_error: true,
                        terminal_reason: 'aborted_tools',
                        errors: ['Error: Request was aborted.'],
                        num_turns: 1,
                        total_cost_usd: 0.01,
                        usage,
                        session_id: sessionId
                    });
                }
            }
        }
    };
}

/*
 * The fake, except that resuming one of `sessionIds` stops at once. `missing` is what Claude Code 2.1.281
 * does for a session it has no transcript of: one error result, a line on stderr and exit 1, before it
 * reads any input. `exit` is a CLI that did resume and then went on the first prompt.
 */
export function claudeStoppingOnResume(sessionIds: ReadonlySet<string>, how: 'missing' | 'exit'): FakeCli {
    return (io) => {
        const sessionId = flagValue(io.argv, '--resume');

        if (sessionId === undefined || !sessionIds.has(sessionId)) {
            return fakeClaude(io);
        }

        if (how === 'exit') {
            fakeClaude(io);

            return { onLine: () => io.exit(1) };
        }

        const message = `No conversation found with session ID: ${sessionId}`;

        io.out({
            type: 'result',
            subtype: 'error_during_execution',
            duration_ms: 0,
            is_error: true,
            num_turns: 0,
            stop_reason: null,
            session_id: sessionId,
            total_cost_usd: 0,
            usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 },
            modelUsage: {},
            permission_denials: [],
            errors: [message]
        });

        io.err(`${message}\n`);
        io.exit(1);

        return { onLine: () => undefined };
    };
}
