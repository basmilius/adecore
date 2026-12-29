import { expect, test } from 'bun:test';
import type { RuntimeMode } from '@adecore/agent-contracts';
import type { AcpPrintEnd, AcpPrintRequest } from './acp-print-mode.ts';
import { ANTIGRAVITY_PRINT } from './antigravity-print.ts';

const REQUEST: AcpPrintRequest = {
    cwd: '/work',
    additionalDirectories: [],
    sessionId: null,
    prompt: [{ type: 'text', text: 'count' }],
    responseFormat: { type: 'jsonSchema', schema: { type: 'object' } },
    model: null,
    effort: null,
    runtimeMode: 'supervised'
};

function run(request: Partial<AcpPrintRequest> = {}) {
    return ANTIGRAVITY_PRINT.run({ ...REQUEST, ...request });
}

/* What agy 1.6.5 wrote for a run of one answer that continued a conversation; its result counts the run before it too. */
const RESUMED = [
    { event: 'init', conversation_id: 'c1', init: { cwd: '/work', tools: [], permission_mode: 'request-review' } },
    { event: 'step_update', step_update: { conversation_id: 'c1', step_index: 3, state: 'DONE', step_type: 'user_input' } },
    {
        event: 'step_update',
        step_update: {
            conversation_id: 'c1',
            step_index: 5,
            state: 'DONE',
            step_type: 'agent_response',
            text_delta: '{"count":7}\n',
            usage: { input_tokens: 1, output_tokens: 1, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 2 }
        }
    },
    {
        event: 'result',
        result: {
            conversation_id: 'c1',
            status: 'SUCCESS',
            response: '{"count":7}\n',
            num_turns: 2,
            structured_output: { count: 7 },
            usage: { input_tokens: 2, output_tokens: 2, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 4 }
        }
    }
];

function play(
    frames: readonly object[],
    exit: { exitCode: number | null; stderr: string | null } = { exitCode: 0, stderr: null },
    request: Partial<AcpPrintRequest> = {}
) {
    const made = run(request);
    const lines = frames.map((frame) => made.line(JSON.stringify(frame)));

    return { updates: lines.flatMap(({ updates }) => updates ?? []), sessions: lines.map(({ session }) => session), end: made.end(exit) };
}

function ended(result: object): AcpPrintEnd {
    return play([{ event: 'result', result }]).end;
}

test('the prompt goes over stdin, and the rest of the request on the command line', () => {
    const made = run({ sessionId: 'c1', model: 'gemini', effort: 'high', additionalDirectories: ['/shared'] });

    expect(made.stdin).toBe('{"event":"user","message":{"content":"count"}}\n');
    expect(made.args).toEqual([
        '--json-schema={"type":"object"}',
        '--input-format=stream-json',
        '--output-format=stream-json',
        '--settings={"agentMode":"","toolPermission":"request-review"}',
        '--model=gemini',
        '--effort=high',
        '--conversation=c1',
        '--add-dir=/shared'
    ]);
});

test('a run may edit without asking where the chat may, and a note says what it goes without', () => {
    const rights = (runtimeMode: RuntimeMode) => {
        const { args, notes } = run({ runtimeMode });

        return [args.includes('--mode=accept-edits'), args.includes('--dangerously-skip-permissions'), notes?.[0]?.split(' that ')[0]];
    };

    expect(rights('supervised')).toEqual([false, false, undefined]);
    expect(rights('auto-accept-edits')).toEqual([true, false, 'Ran without the commands']);
    expect(rights('auto')).toEqual([true, false, 'Ran without the commands']);
    expect(rights('full-access')).toEqual([false, true, undefined]);
});

test('an effort agy does not know is noted and left out', () => {
    const made = run({ effort: 'ultra' });
    expect(made.args.join()).not.toContain('--effort');
    expect(made.notes).toEqual(['Ran without the effort "ultra". Antigravity does not take it when it answers in a schema.']);
});

test('the first line names the conversation, also of a run that never comes to its end', () => {
    const { sessions, end } = play(RESUMED.slice(0, 3), { exitCode: null, stderr: null });
    expect(sessions).toEqual(['c1', 'c1', 'c1']);

    expect(end).toEqual({
        error: 'agy ended with a signal and no answer',
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, cachedReadTokens: 0, thoughtTokens: 0 }
    });
});

test('a conversation agy no longer has is told apart from a run that failed', () => {
    const gone = { event: 'result', result: { conversation_id: 'c1', status: 'ERROR', error: 'conversation "c1" not found' } };
    const exit = { exitCode: 1, stderr: null };
    expect(play([gone], exit, { sessionId: 'c1' })).toEqual({ updates: [], sessions: [undefined], end: { sessionLost: true } });
    expect(play([RESUMED[0]!, gone], exit, { sessionId: 'c1' }).end).toEqual({ error: 'conversation "c1" not found' });
});

test('an error never carries a link agy printed', () => {
    const stderr = 'Please sign in: https://accounts.google.com/o/oauth2/auth?state=placeholder then try again';
    expect(play([], { exitCode: 1, stderr }).end).toEqual({ error: 'Please sign in: (link left out) then try again' });
});

test('a run answers with its result, and counts only its own tokens', () => {
    const { updates, end } = play(RESUMED);

    expect(updates).toEqual([{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"count":7}\n' } }]);
    expect(end).toEqual({
        stopReason: 'end_turn',
        output: { count: 7 },
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, cachedReadTokens: 0, thoughtTokens: 0 }
    });
});

test('a denied tool ends as failed, and a run without an answer says so', () => {
    const step = { conversation_id: 'c1', step_index: 2, step_type: 'tool', tool_name: 'run_command' };
    const info = { name: 'run_command', parameters: { CommandLine: 'touch it' } };

    const { updates, end } = play([
        { event: 'step_update', step_update: { ...step, state: 'ACTIVE', tool_info: info } },
        { event: 'step_update', step_update: { ...step, state: 'ERROR', tool_info: { ...info, error: { type: 'TOOL_ERROR', message: 'denied' } } } },
        { event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', response: '', denied_actions: [{ action: 'command' }] } }
    ]);

    expect(updates).toMatchObject([
        { sessionUpdate: 'tool_call', toolCallId: 'c1-2', name: 'run_command', status: 'in_progress' },
        { sessionUpdate: 'tool_call_update', toolCallId: 'c1-2', status: 'failed' }
    ]);

    expect(end).toEqual({ stopReason: 'end_turn' });
});

test('a run that failed says why, and a schema agy turned down is told apart', () => {
    expect(ended({ conversation_id: 'c1', status: 'ERROR', error: 'interrupted' })).toEqual({ error: 'interrupted' });
    expect(ended({ conversation_id: '', status: 'ERROR', error: 'invalid model selection' })).toEqual({ error: 'invalid model selection' });

    const refusal = 'Error: invalid --json-schema: schema root "type" must be "object", got string';
    expect(play([], { exitCode: 1, stderr: refusal }).end).toEqual({ error: refusal, schemaRefused: true });
    expect(play([], { exitCode: 1, stderr: null }).end).toEqual({ error: 'agy ended with code 1 and no answer' });
});

/* What agy 1.6.5 wrote with nobody signed in: with a terminal, where it waits, and without one. The link is made up. */
const WAITING = [
    'Authentication required. Please visit the URL to log in:',
    '  https://accounts.google.com/o/oauth2/auth?client_id=placeholder&state=placeholder',
    '',
    'Waiting for authentication (timeout 60s)...',
    'Or, paste the authorization code here and press Enter:'
];
const REFUSED = "Error: authentication required. Run 'antigravity' to log in, then retry.\nerror: authentication failed or timed out";
const SIGNED_OUT = {
    event: 'result',
    result: { conversation_id: '', status: 'ERROR', response: '', error: 'authentication failed or timed out', num_turns: 0, finished_reason: 'error' }
};

test('a run nobody is signed in for ends as signed out, whether it waits or leaves', () => {
    expect(play([SIGNED_OUT], { exitCode: 1, stderr: REFUSED }).end).toEqual({ signedOut: true });
    // A run that continued a conversation names it.
    expect(play([{ ...SIGNED_OUT, result: { ...SIGNED_OUT.result, conversation_id: 'c1' } }]).end).toEqual({ signedOut: true });

    const waiting = run();
    expect(waiting.waits?.(WAITING[0]!)).toBe(true);
    // Ended by a signal before it said anything more.
    expect(waiting.end({ exitCode: null, stderr: WAITING.join('\n') })).toEqual({ signedOut: true });
});

test('nothing a model writes ends a run as signed out', () => {
    const said = [...WAITING, REFUSED, SIGNED_OUT.result.error].join('\n');
    const made = run();
    made.line(JSON.stringify(RESUMED[0]));
    made.line(JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'c1', step_type: 'agent_response', text_delta: said } }));

    for (const line of said.split('\n')) {
        expect(made.waits?.(line)).toBe(false);
    }

    made.line(JSON.stringify({ event: 'result', result: { conversation_id: 'c1', status: 'ERROR', response: said, error: SIGNED_OUT.result.error } }));
    expect(made.end({ exitCode: 1, stderr: said })).toEqual({ error: SIGNED_OUT.result.error });

    // Only the whole line counts, also before the first answer.
    expect(run().waits?.(`warning: ${WAITING[0]}`)).toBe(false);
});
