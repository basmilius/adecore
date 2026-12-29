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
    type AcpPrintEnd,
    type AcpPrintMode,
    type AcpPrintUpdate,
    type AcpPrintUsage
} from './acp-print-mode.ts';

/*
 * Qwen Code's print mode (QwenLM/qwen-code, read at 0.34.0 and never run). Over ACP it refuses `--json-schema` itself, and
 * a run with one ends at the first answer that fits. It keeps its sessions where `qwen --acp` finds them.
 */

const NAME = 'Qwen Code';

// The tool Qwen gives its model for the answer, whose call is the answer itself and no work a person has to see.
const ANSWER_TOOL = 'structured_output';

// How a run ends that found nobody signed in. Qwen never waits for a sign-in outside its own terminal.
const SIGNED_OUT = /^(?:No auth type is selected\.|Qwen OAuth credentials expired\.)/;

// What Qwen says on stderr of a session it does not have, before it starts.
const NO_SESSION = /^No saved session found with ID\b/m;

// What Qwen puts after the id of a model it lists over ACP, which its command line takes apart from it.
const MODEL_ROUTE = /^(?:\$runtime\|[^|]*\|)?(.+?)(?:\((openai|openai-responses|qwen-oauth|qwen-subscription|gemini|vertex-ai|anthropic)\))?$/;

/*
 * Qwen's `auto-edit` approves every edit, and nothing shows that it stops at the folders of the chat, so the modes
 * between ask-first and full access run as the narrower `default`, in which a run denies what it would ask.
 */
function approvalMode(mode: RuntimeMode): 'default' | 'yolo' {
    return mode === 'full-access' ? 'yolo' : 'default';
}

function modelArgs(model: string | null): string[] {
    const [, id, authType] = (model === null ? null : MODEL_ROUTE.exec(model)) ?? [];

    return [...(id === undefined ? [] : [`--model=${id}`]), ...(authType === undefined ? [] : [`--auth-type=${authType}`])];
}

/* The session updates of ACP for one message of the stream; a subagent's stay out, as the run's last message has all that counts. */
function updatesOf(message: Record<string, unknown>, hidden: Set<string>): AcpPrintUpdate[] {
    const content = isRecord(message.message) && Array.isArray(message.message.content) ? message.message.content.filter(isRecord) : [];

    if (typeof message.parent_tool_use_id === 'string') {
        return [];
    }

    return content.flatMap((block): AcpPrintUpdate[] => {
        if (message.type === 'assistant' && block.type === 'text' && typeof block.text === 'string' && block.text !== '') {
            return [textUpdate(block.text)];
        }

        if (message.type === 'assistant' && block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
            if (block.name === ANSWER_TOOL) {
                hidden.add(block.id);

                return [];
            }

            return [toolStarted(block.id, block.name, block.input)];
        }

        if (message.type === 'user' && block.type === 'tool_result' && typeof block.tool_use_id === 'string' && !hidden.has(block.tool_use_id)) {
            const text = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '');

            return [toolEnded(block.tool_use_id, block.is_error === true, text)];
        }

        return [];
    });
}

function usageOf(usage: unknown): { usage?: AcpPrintUsage } {
    if (!isRecord(usage) || typeof usage.input_tokens !== 'number' || typeof usage.output_tokens !== 'number') {
        return {};
    }

    const count = (value: unknown): number => (typeof value === 'number' ? value : 0);
    const total = count(usage.total_tokens);

    return {
        usage: {
            inputTokens: usage.input_tokens,
            outputTokens: usage.output_tokens,
            totalTokens: total === 0 ? usage.input_tokens + usage.output_tokens : total,
            cachedReadTokens: count(usage.cache_read_input_tokens)
        }
    };
}

/* What the last message of a run says of the turn, in ACP's words. */
function endOf(result: Record<string, unknown>): AcpPrintEnd {
    const usage = usageOf(result.usage);

    if (result.is_error !== true) {
        const output = 'structured_result' in result ? { output: result.structured_result } : {};

        return { stopReason: result.terminal_reason === 'model_refusal' ? 'refusal' : 'end_turn', ...output, ...usage };
    }

    switch (result.terminal_reason) {
        case 'structured_output_missing':
            return { stopReason: 'end_turn', ...usage };
        case 'max_turns':
            return { stopReason: 'max_turn_requests', ...usage };
        case 'max_tokens':
            return { stopReason: 'max_tokens', ...usage };
        default: {
            const message = isRecord(result.error) && typeof result.error.message === 'string' ? result.error.message : 'Qwen Code gave no reason';

            return { error: message, ...usage };
        }
    }
}

export const QWEN_PRINT: AcpPrintMode = {
    acpArgs: ['--acp', '--experimental-acp'],
    run: ({ sessionId, runtimeMode, model, effort, additionalDirectories, ...request }) => {
        const hidden = new Set<string>();
        // Qwen splits the value on commas, which would name two other folders.
        const apart = additionalDirectories.filter((folder) => folder.includes(','));
        let result: Record<string, unknown> | null = null;
        let messages = 0;

        return {
            args: [
                `--json-schema=${JSON.stringify(request.responseFormat.schema)}`,
                '--output-format=stream-json',
                `--approval-mode=${approvalMode(runtimeMode)}`,
                ...modelArgs(model),
                ...(sessionId === null ? [] : [`--resume=${sessionId}`]),
                ...additionalDirectories.filter((folder) => !apart.includes(folder)).map((folder) => `--include-directories=${folder}`)
            ],
            stdin: promptText(request.prompt),
            notes: [
                ...(runtimeMode === 'auto-accept-edits' || runtimeMode === 'auto' ? [deniedNote(NAME, 'edits and commands')] : []),
                ...(apart.length === 0
                    ? []
                    : [`Ran without these folders: ${apart.join(' and ')}. ${NAME} cannot take a path with a comma when it answers in a schema.`]),
                ...(effort === null ? [] : [effortNote(NAME, effort)])
            ],
            line: (line) => {
                const message: unknown = JSON.parse(line);

                if (!isRecord(message)) {
                    return {};
                }

                messages += 1;

                // Only the last one is the run's; a subagent that failed has one of its own.
                if (message.type === 'result') {
                    result = message;
                }

                // A run that failed before anything else opened no session, whatever id its result has.
                const opened = typeof message.session_id === 'string' && !(messages === 1 && message.type === 'result' && message.is_error === true);

                return { ...(opened ? { session: String(message.session_id) } : {}), updates: updatesOf(message, hidden) };
            },
            end: (exit) => {
                if (result === null) {
                    if (sessionId !== null && messages === 0 && NO_SESSION.test(exit.stderr ?? '')) {
                        return { sessionLost: true };
                    }

                    // An option it does not know is an old Qwen, not a schema it turned down.
                    return endedWithoutResult(NAME, exit, (said) => /json-schema/i.test(said) && !/unknown argument/i.test(said));
                }

                const reason = isRecord(result.error) ? result.error.message : undefined;

                // Qwen signs in before it starts a session, so only a result with nothing before it can be about that.
                return messages === 1 && typeof reason === 'string' && SIGNED_OUT.test(reason) ? { signedOut: true } : endOf(result);
            }
        };
    }
};
