import { expect, test } from 'bun:test';
import type { AcpPrintBlock, AcpPrintRequest } from './acp-print-mode.ts';
import { QWEN_PRINT } from './qwen-print.ts';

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

function added(request: Partial<AcpPrintRequest>): string[] {
    const plain = new Set(QWEN_PRINT.run(REQUEST).args);

    return QWEN_PRINT.run({ ...REQUEST, ...request }).args.filter((arg) => !plain.has(arg));
}

test('a model id of the ACP session is taken apart for the command line', () => {
    expect(added({ model: 'coder' })).toEqual(['--model=coder']);
    expect(added({ model: 'coder(openai)' })).toEqual(['--model=coder', '--auth-type=openai']);
    expect(added({ model: '$runtime|openai|coder(openai)' })).toEqual(['--model=coder', '--auth-type=openai']);
    expect(added({ model: 'coder(large)' })).toEqual(['--model=coder(large)']);
});

test('a folder Qwen would read as two others stays out, and a note names it', () => {
    const request = { ...REQUEST, additionalDirectories: ['/shared', '/one,/two'] };
    expect(added(request)).toEqual(['--include-directories=/shared']);

    expect(QWEN_PRINT.run(request).notes).toEqual([
        'Ran without these folders: /one,/two. Qwen Code cannot take a path with a comma when it answers in a schema.'
    ]);
});

test('an effort the run cannot apply is noted', () => {
    expect(QWEN_PRINT.run({ ...REQUEST, effort: 'high' }).notes).toEqual([
        'Ran without the effort "high". Qwen Code does not take it when it answers in a schema.'
    ]);
    expect(QWEN_PRINT.run(REQUEST).notes).toEqual([]);
});

test('the first message names the session, and a run that never opened one names none', () => {
    const said = (message: object) => QWEN_PRINT.run(REQUEST).line(JSON.stringify(message)).session;
    expect(said({ type: 'system', subtype: 'init', session_id: 's1' })).toBe('s1');
    expect(said({ type: 'result', session_id: 's1', is_error: true, error: { message: 'no model' } })).toBeUndefined();
});

test('a session Qwen no longer has is told apart from a run that failed', () => {
    const exit = { exitCode: 1, stderr: 'No saved session found with ID s1. Run `qwen --resume` without an ID to choose from existing sessions.' };
    expect(QWEN_PRINT.run({ ...REQUEST, sessionId: 's1' }).end(exit)).toEqual({ sessionLost: true });
    expect(QWEN_PRINT.run(REQUEST).end(exit)).toEqual({ error: exit.stderr });
});

test('a failed run still says what it spent', () => {
    const made = QWEN_PRINT.run(REQUEST);
    made.line(JSON.stringify({ type: 'system', session_id: 's1' }));
    made.line(JSON.stringify({ type: 'result', is_error: true, error: { message: 'down' }, usage: { input_tokens: 5, output_tokens: 1 } }));

    expect(made.end({ exitCode: 1, stderr: null })).toEqual({
        error: 'down',
        usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6, cachedReadTokens: 0 }
    });
});

test('a prompt goes over stdin, and a linked file by the path in its text', () => {
    const prompt: AcpPrintBlock[] = [
        { type: 'text', text: 'read /tmp/a.txt' },
        { type: 'resource_link', uri: 'file:///tmp/a.txt', name: 'a.txt' }
    ];

    expect(QWEN_PRINT.run({ ...REQUEST, prompt }).stdin).toBe('read /tmp/a.txt');
});

test('a run nobody is signed in for ends as signed out, and an answer with the same words does not', () => {
    const failed = (message: string) => JSON.stringify({ type: 'result', session_id: 's1', is_error: true, num_turns: 0, error: { message } });
    const message = 'No auth type is selected. Please configure an auth type (e.g. via settings or `--auth-type`) before running in non-interactive mode.';

    const end = (...lines: string[]) => {
        const made = QWEN_PRINT.run(REQUEST);
        lines.forEach((line) => made.line(line));

        return made.end({ exitCode: 1, stderr: null });
    };

    expect(end(failed(message))).toEqual({ signedOut: true });
    expect(end(failed('Qwen OAuth credentials expired. Please use /auth to re-authenticate with qwen-oauth.'))).toEqual({ signedOut: true });
    expect(end(failed('Missing API key for OpenAI-compatible auth.'))).toEqual({ error: 'Missing API key for OpenAI-compatible auth.' });

    const answered = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: message }] } });
    expect(end(answered, failed(message))).toEqual({ error: message });
});
