import { expect, test } from 'bun:test';
import type { ChatTurnItem, RuntimeMode } from '@adecore/agent-contracts';
import { ANTIGRAVITY_PRINT } from '../backends/antigravity-print.ts';
import { answers, COUNT, failure, qwenChat, result, SESSION, type Run } from './acp-print.fixture.test.ts';

test('a turn with a schema runs in the print mode once the agent said it takes none over ACP', async () => {
    const chat = qwenChat({ answer: answers(result({ structured_result: { count: 7 } })) });

    // The host has yet to hear from the agent, so the first turn starts it and moves on once it says it takes none.
    expect(chat.provider.structuredOutputKnown?.()).toBe(false);
    expect(chat.provider.capabilities).toMatchObject({ structuredOutputMcp: false });
    expect(chat.provider.capabilities.structuredOutput).toBeUndefined();
    expect((await chat.ask('count them', COUNT)).structuredOutput).toEqual({ state: 'valid', value: { count: 7 } });
    expect(chat.provider.capabilities).toMatchObject({ structuredOutput: 'session', structuredOutputMcp: false });
    expect(chat.agent.started).toHaveLength(1);
    expect(chat.session.info.agentSessionId).toBe(SESSION);

    expect((await chat.ask('again', COUNT)).structuredOutput).toEqual({ state: 'valid', value: { count: 7 } });
    expect(chat.agent.started).toHaveLength(1);

    const shared = [`--json-schema=${JSON.stringify(COUNT)}`, '--output-format=stream-json', '--approval-mode=default'];

    expect(chat.runs.map((run) => [run.argv, run.stdin, run.besides])).toEqual([
        [shared, 'count them', 0],
        [[...shared, `--resume=${SESSION}`], 'again', 0]
    ]);

    await chat.session.dispose();
});

test('turns with and without a schema share one session, and never two processes', async () => {
    const chat = qwenChat({ answer: answers(result({ structured_result: { count: 7 } })) });

    await chat.ask('hello');
    const session = chat.session.info.agentSessionId;
    expect((await chat.ask('count', COUNT)).structuredOutput).toEqual({ state: 'valid', value: { count: 7 } });
    expect(chat.runs[0]!.argv).toContain(`--resume=${session}`);
    expect(chat.runs[0]!.besides).toBe(0);
    expect((await chat.ask('hello again')).structuredOutput).toBeUndefined();
    expect(chat.agent.started).toHaveLength(2);
    expect(chat.session.info.agentSessionId).toBe(session);
    await chat.session.dispose();
});

test('an agent that takes a schema over ACP never runs its print mode', async () => {
    const chat = qwenChat({ acp: { outputSchemas: 'announced' } });
    expect(chat.provider.capabilities.structuredOutputMcp).toBe(false);

    expect((await chat.ask('answer: {"count":7}', COUNT)).structuredOutput).toEqual({ state: 'valid', value: { count: 7 } });
    expect(chat.provider.capabilities.structuredOutput).toBe('turn');
    expect(chat.provider.capabilities).not.toHaveProperty('structuredOutputMcp');
    expect(chat.runs).toHaveLength(0);
    await chat.session.dispose();
});

test('the end of a run says what came of the schema', async () => {
    const cases: Array<[(run: Run) => void, Partial<ChatTurnItem>, string?]> = [
        [
            answers(result({ structured_result: { count: 'seven' } })),
            { state: 'done', structuredOutput: { state: 'invalid', errors: expect.any(Array), value: { count: 'seven' } } }
        ],
        [answers(result({ result: 'no answer' })), { state: 'done', structuredOutput: { state: 'missing' } }],
        [answers(failure('structured_output_missing')), { state: 'done', structuredOutput: { state: 'missing' } }],
        [answers(failure('max_turns')), { state: 'done', structuredOutput: { state: 'missing' } }],
        [answers(failure('api_error', 'the API is down')), { state: 'error' }, 'the API is down'],
        // A subagent that failed has a result of its own before the last one.
        [
            answers(failure('execution_error'), 'no JSON', result({ structured_result: { count: 1 } })),
            { structuredOutput: { state: 'valid', value: { count: 1 } } }
        ],
        [(run) => run.exit(52, '--json-schema root must accept object-typed values'), { state: 'error', errorCode: 'output-schema-refused' }, 'object-typed'],
        [(run) => run.exit(1, 'Unknown argument: json-schema'), { state: 'error' }, 'Unknown argument'],
        [(run) => run.exit(3), { state: 'error' }, 'code 3']
    ];

    for (const [answer, turn, reason] of cases) {
        const chat = qwenChat({ answer });
        const ended = await chat.ask('count', COUNT);
        expect(ended).toMatchObject(turn);
        expect(ended.errorCode).toBe(turn.errorCode);
        expect(chat.notes().join()).toContain(reason ?? '');
        await chat.session.dispose();
    }
});

test('a run shows its text and its tools, and leaves out the call that holds the answer', async () => {
    const chat = qwenChat({
        answer: answers(
            { type: 'assistant', message: { content: [{ type: 'text', text: 'Looking.' }] } },
            { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'read', name: 'read_file', input: { path: 'a' } }] } },
            { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read', content: 'seven' }] } },
            { type: 'assistant', parent_tool_use_id: 'agent', message: { content: [{ type: 'text', text: 'from a subagent' }] } },
            { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'answer', name: 'structured_output', input: { count: 7 } }] } },
            { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'answer', content: 'session ends now' }] } },
            result({ structured_result: { count: 7 } })
        )
    });

    await chat.ask('count', COUNT);
    const items = chat.session.thread.list();
    expect(items.flatMap((item) => (item.kind === 'assistant' ? [item.text] : []))).toEqual(['Looking.']);
    expect(items.filter((item) => item.kind === 'tool')).toMatchObject([{ state: 'done', output: 'seven' }]);
    await chat.session.dispose();
});

test('a run gets the narrower rights where nobody can be asked, and says so', async () => {
    const modes: Array<[RuntimeMode, string, number]> = [
        ['supervised', 'default', 0],
        ['auto-accept-edits', 'default', 1],
        ['auto', 'default', 1],
        ['full-access', 'yolo', 0]
    ];

    for (const [runtimeMode, approval, notes] of modes) {
        const chat = qwenChat({ runtimeMode, answer: answers(result({ structured_result: { count: 7 } })) });
        await chat.ask('count', COUNT);
        expect(chat.runs[0]!.argv).toContain(`--approval-mode=${approval}`);
        expect(chat.notes().filter((note) => note.startsWith('Ran without the edits'))).toHaveLength(notes);
        await chat.session.dispose();
    }
});

test('a run goes without the MCP servers of the chat, which a note names, and never sees their tokens', async () => {
    const chat = qwenChat({
        acp: { mcp: { http: true } },
        spec: {
            launch: (launch) => ({
                ...launch,
                mcpServers: [{ name: 'notes', url: 'http://127.0.0.1/mcp', headers: { Authorization: 'Bearer placeholder' } }]
            })
        },
        answer: answers(result({ structured_result: { count: 7 } }))
    });

    await chat.ask('count', COUNT);
    expect(chat.notes()).toContain('Ran without these MCP servers: notes. Qwen Code cannot load them when it answers in a schema.');
    expect(JSON.stringify([chat.runs[0]!.argv, chat.runs[0]!.env, chat.runs[0]!.stdin])).not.toContain('placeholder');
    await chat.session.dispose();
});

test('a stop ends the run, and the next message goes on in a process of its own', async () => {
    const chat = qwenChat();
    const started = chat.nextRun();
    chat.session.send('count', { outputSchema: COUNT });
    const run = await started;
    chat.session.cancel();

    expect((await chat.settled()).state).toBe('aborted');
    expect(run.signals[0]).toBe('SIGTERM');
    await chat.ask('hello');
    expect(chat.agent.started).toHaveLength(2);
    await chat.session.dispose();
});

test('a stop while the ACP process still leaves starts no run', async () => {
    const chat = qwenChat({ onAgentExit: () => chat.session.cancel() });

    expect((await chat.ask('count', COUNT)).state).toBe('aborted');
    expect(chat.runs).toHaveLength(0);
    await chat.session.dispose();
});

test('the run of a chat that goes away is ended with it', async () => {
    const chat = qwenChat();
    const started = chat.nextRun();
    chat.session.send('count', { outputSchema: COUNT });
    const run = await started;
    await chat.session.dispose();
    expect(run.signals).toContain('SIGTERM');
});

test('a run that waits for a sign-in is ended, and the turn says to sign in without the link', async () => {
    const chat = qwenChat({
        acp: { version: '1.6.5' },
        spec: {
            name: 'Antigravity',
            print: { ...ANTIGRAVITY_PRINT, acpArgs: ['--acp'] },
            loginHint: 'Run `agy acp --login` in a terminal.',
            home: { env: 'AGENT_HOME', fallback: '.agent', loginEnv: [], loginCommand: 'agent login' }
        },
        // It never leaves by itself; only a signal ends it.
        answer: (run) =>
            run.warn(
                'Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth?state=placeholder\n\nWaiting for authentication (timeout 60s)...\n'
            )
    });

    const turn = await chat.ask('count', COUNT);
    expect(turn.state).toBe('error');
    expect(turn).not.toHaveProperty('structuredOutput');
    expect(chat.runs[0]!.signals[0]).toBe('SIGTERM');

    const note = chat.session.thread.list().find((item) => item.kind === 'note');
    expect(note).toMatchObject({ level: 'error', signIn: { account: 'qwen' } });
    expect(chat.notes()[0]!.split('\n').at(-1)).toBe('Antigravity is not signed in. Run `agy acp --login` in a terminal.');
    expect(JSON.stringify(chat.session.thread.list())).not.toContain('accounts.google');
    await chat.session.dispose();
});
