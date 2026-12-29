import type { RuntimeMode } from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import {
    deniedNote,
    effortNote,
    endedWithoutResult,
    promptText,
    textUpdate,
    toolEnded,
    toolStarted,
    type AcpPrintMode,
    type AcpPrintUpdate,
    type AcpPrintUsage
} from './acp-print-mode.ts';

/*
 * Antigravity's print mode, as agy 1.6.5 ran it. It keeps its conversations where `agy acp` finds them, ends cleanly on a
 * SIGTERM, and denies a call that would ask with exit code 0, so what it says decides and never the code.
 */

// The only agy the print mode was checked on. On 1.6.2 `accept-edits` did not keep every edit inside the folders it was given.
const CHECKED_ON = '1.6.5';

const NAME = 'Antigravity';

const EFFORTS: ReadonlySet<string> = new Set(['none', 'low', 'medium', 'high', 'xhigh', 'max']);

// Over a person's own `always-proceed`, which would let a run do more than the mode it is given.
const ASK_FIRST = JSON.stringify({ agentMode: '', toolPermission: 'request-review' });

/*
 * What agy 1.6.5 says when nobody is signed in. Without a terminal it leaves at once; with one, such as the console of a
 * Windows host, it first prints a link and waits a minute for a code nobody can paste. It signs in before anything else,
 * so these count only until its first line on stdout, and never once a model could have written them.
 */
const WAITS_FOR_SIGN_IN = 'Authentication required. Please visit the URL to log in:';
const SIGNED_OUT = 'authentication failed or timed out';

const EDIT_ARGS = ['--mode=accept-edits', `--settings=${ASK_FIRST}`];

/* `auto` gets the rights of accept-edits: agy's own auto mode was never compared with what it does over ACP. */
const RIGHTS_ARGS: Record<RuntimeMode, readonly string[]> = {
    supervised: [`--settings=${ASK_FIRST}`],
    'auto-accept-edits': EDIT_ARGS,
    auto: EDIT_ARGS,
    'full-access': ['--dangerously-skip-permissions']
};

// What agy says of a conversation it does not have, before anything else.
const NO_CONVERSATION = /^conversation ".*" not found$/;

type Usage = Required<AcpPrintUsage>;

const USAGE_FIELDS: ReadonlyArray<[keyof Usage, string]> = [
    ['inputTokens', 'input_tokens'],
    ['outputTokens', 'output_tokens'],
    ['totalTokens', 'total_tokens'],
    ['cachedReadTokens', 'cache_read_tokens'],
    ['thoughtTokens', 'thinking_tokens']
];

/* The session updates of ACP for one step. A tool comes twice, when it starts and when it ended, or once when it was quick. */
function updatesOf(step: Record<string, unknown>, started: Set<string>): AcpPrintUpdate[] {
    if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
        return [textUpdate(step.text_delta)];
    }

    if (step.step_type !== 'tool') {
        return [];
    }

    const info = isRecord(step.tool_info) ? step.tool_info : {};
    const toolCallId = `${String(step.conversation_id)}-${String(step.step_index)}`;
    const updates: AcpPrintUpdate[] = [];

    if (!started.has(toolCallId)) {
        started.add(toolCallId);
        updates.push(toolStarted(toolCallId, String(step.tool_name), info.parameters));
    }

    if (step.state === 'DONE' || step.state === 'ERROR') {
        const said = isRecord(info.error) ? info.error.message : info.output;
        updates.push(toolEnded(toolCallId, step.state === 'ERROR', typeof said === 'string' ? said : null));
    }

    return updates;
}

/* The conversation a frame names, at its top or in what it carries. */
function conversationOf(frame: Record<string, unknown>): string | undefined {
    return [frame, frame.step_update, frame.result]
        .map((part) => (isRecord(part) ? part.conversation_id : undefined))
        .find((id): id is string => typeof id === 'string' && id !== '');
}

export const ANTIGRAVITY_PRINT: AcpPrintMode = {
    since: CHECKED_ON,
    acpArgs: ['acp'],
    run: ({ sessionId, runtimeMode, model, effort, ...request }) => {
        const started = new Set<string>();
        const spent: Usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedReadTokens: 0, thoughtTokens: 0 };
        const takesEffort = effort === null || EFFORTS.has(effort);
        let result: Record<string, unknown> | null = null;
        let lines = 0;
        let waited = false;

        return {
            args: [
                `--json-schema=${JSON.stringify(request.responseFormat.schema)}`,
                // The prompt over stdin, since a command line has a limit and other users of the machine can read it.
                '--input-format=stream-json',
                '--output-format=stream-json',
                ...RIGHTS_ARGS[runtimeMode],
                ...(model === null ? [] : [`--model=${model}`]),
                ...(effort === null || !takesEffort ? [] : [`--effort=${effort}`]),
                ...(sessionId === null ? [] : [`--conversation=${sessionId}`]),
                ...request.additionalDirectories.map((folder) => `--add-dir=${folder}`)
            ],
            stdin: `${JSON.stringify({ event: 'user', message: { content: promptText(request.prompt) } })}\n`,
            notes: [
                ...(runtimeMode === 'auto-accept-edits' || runtimeMode === 'auto' ? [deniedNote(NAME, 'commands')] : []),
                ...(takesEffort ? [] : [effortNote(NAME, effort)])
            ],
            waits: (line) => {
                waited ||= lines === 0 && line.trim() === WAITS_FOR_SIGN_IN;

                return waited;
            },
            line: (line) => {
                lines += 1;
                const frame: unknown = JSON.parse(line);

                if (!isRecord(frame)) {
                    return {};
                }

                if (isRecord(frame.result)) {
                    result = frame.result;

                    // A run that failed before it opened a conversation names the one it was asked for, or none.
                    if (lines === 1 && result.status !== 'SUCCESS') {
                        return {};
                    }
                }

                const session = conversationOf(frame);
                const named = session === undefined ? {} : { session };

                if (!isRecord(frame.step_update)) {
                    return named;
                }

                const step = frame.step_update;

                // The result counts the whole conversation, so a run that continued one adds up its own steps.
                if (isRecord(step.usage)) {
                    for (const [field, name] of USAGE_FIELDS) {
                        const count = step.usage[name];
                        spent[field] += typeof count === 'number' ? count : 0;
                    }
                }

                return { ...named, updates: updatesOf(step, started) };
            },
            end: (exit) => {
                const usage = spent.totalTokens === 0 ? {} : { usage: spent };
                const reason = typeof result?.error === 'string' ? result.error : '';

                if (waited || (lines === 1 && result?.status === 'ERROR' && reason === SIGNED_OUT)) {
                    return { signedOut: true };
                }

                if (result === null) {
                    return { ...endedWithoutResult('agy', exit, (said) => /invalid --json-schema/i.test(said)), ...usage };
                }

                if (result.status !== 'SUCCESS') {
                    const lost = sessionId !== null && lines === 1 && NO_CONVERSATION.test(reason);

                    return lost ? { sessionLost: true } : { error: reason === '' ? 'agy gave no reason' : reason, ...usage };
                }

                return { stopReason: 'end_turn', ...('structured_output' in result ? { output: result.structured_output } : {}), ...usage };
            }
        };
    }
};
