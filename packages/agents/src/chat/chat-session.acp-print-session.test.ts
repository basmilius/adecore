import { expect, test } from 'bun:test';
import type { AcpPrintMode } from '../backends/acp-print-mode.ts';
import { ANTIGRAVITY_PRINT } from '../backends/antigravity-print.ts';
import { QWEN_PRINT } from '../backends/qwen-print.ts';
import { answers, COUNT, failure, qwenChat, result, SESSION, type Run } from './acp-print.fixture.test.ts';

const COUNTED = answers(result({ structured_result: { count: 7 } }));
const VALID = { state: 'valid', value: { count: 7 } } as const;

/* Answers the runs of a chat in turn, each its own way. */
function inTurn(...answer: Array<(run: Run) => void>): (run: Run) => void {
    return (run) => answer.shift()?.(run);
}

function resumed(run: Run | undefined): string | undefined {
    return run?.argv.find((arg) => arg.startsWith('--resume='))?.slice('--resume='.length);
}

test('a first run that failed leaves no session to go on in, and the next one hears the instructions again', async () => {
    const chat = qwenChat({
        instructions: 'Be brief.',
        answer: inTurn(
            (run) => run.exit(1, 'it broke'),
            (run) => run.exit(1, 'still down'),
            COUNTED,
            COUNTED
        )
    });

    // The agent opened a session before it said that it takes no schema, and nothing was ever sent to it.
    expect((await chat.ask('count', COUNT)).state).toBe('error');
    expect(chat.agent.started).toHaveLength(1);
    expect(chat.session.info.agentSessionId).toBeNull();
    expect((await chat.ask('again', COUNT)).state).toBe('error');
    expect((await chat.ask('once more', COUNT)).structuredOutput).toEqual(VALID);

    expect(chat.runs.map(resumed)).toEqual([undefined, undefined, undefined]);
    expect(chat.runs.map((run) => run.stdin.includes('Be brief.'))).toEqual([true, true, true]);
    expect(chat.session.info.agentSessionId).toBe(SESSION);

    expect((await chat.ask('and on', COUNT)).structuredOutput).toEqual(VALID);
    expect(resumed(chat.runs[3])).toBe(SESSION);
    expect(chat.runs[3]!.stdin).toBe('and on');
    await chat.session.dispose();
});

test('a run that was killed after its first line is still continued', async () => {
    const chat = qwenChat({
        answer: inTurn((run) => {
            run.say({ type: 'system', subtype: 'init', session_id: SESSION });
            run.exit(null);
        }, COUNTED)
    });

    expect((await chat.ask('count', COUNT)).state).toBe('error');
    expect(chat.session.info.agentSessionId).toBe(SESSION);
    expect((await chat.ask('again', COUNT)).structuredOutput).toEqual(VALID);
    expect(resumed(chat.runs[1])).toBe(SESSION);
    await chat.session.dispose();
});

test('a session the agent no longer has costs one turn, and the next goes on in a new one that reads the conversation', async () => {
    const gone = (run: Run): void => run.exit(1, `No saved session found with ID ${resumed(run)}. Run \`qwen --resume\` without an ID.`);
    const chat = qwenChat({ instructions: 'Be brief.', answer: inTurn(COUNTED, gone, COUNTED) });
    await chat.ask('the number is seven', COUNT);

    expect((await chat.ask('count', COUNT)).state).toBe('error');
    expect(chat.notes().join('\n')).toContain('Qwen Code no longer has its session. The next message starts a new one.');
    expect(chat.notes().join('\n')).toContain('Send your message again to go on in a new one.');
    expect(chat.session.info.agentSessionId).toBeNull();

    expect((await chat.ask('count once more', COUNT)).structuredOutput).toEqual(VALID);
    expect(resumed(chat.runs[2])).toBeUndefined();
    expect(chat.runs[2]!.stdin).toContain('Be brief.');
    expect(chat.runs[2]!.stdin).toContain('the number is seven');
    await chat.session.dispose();
});

test('a run that answers in another session keeps its answer, and the next message starts one that hears it all', async () => {
    const elsewhere = (run: Run): void => {
        run.say(result({ session_id: 'another', structured_result: { count: 7 } }));
        run.exit(0);
    };

    const chat = qwenChat({ instructions: 'Be brief.', answer: inTurn(COUNTED, elsewhere, COUNTED) });
    await chat.ask('the number is seven', COUNT);
    expect(chat.notes()).toEqual([]);
    expect((await chat.ask('count', COUNT)).structuredOutput).toEqual(VALID);
    expect(chat.notes().join()).toContain('Qwen Code did not continue its session and took this message without the conversation before it');
    expect(chat.usage.at(-1)?.sessionId).toBe('another');

    await chat.ask('and on', COUNT);
    expect(resumed(chat.runs[2])).toBeUndefined();
    expect(chat.runs[2]!.stdin).toContain('Be brief.');
    expect(chat.runs[2]!.stdin).toContain('the number is seven');
    await chat.session.dispose();
});

test('a run that is not signed in and names another session leaves neither to go on in', async () => {
    const elsewhere = (run: Run): void => {
        run.say({ type: 'system', session_id: 'another' });
        run.exit(1);
    };

    const print: AcpPrintMode = {
        ...QWEN_PRINT,
        run: (request) => {
            const plan = QWEN_PRINT.run(request);

            return { ...plan, end: (exit) => (exit.exitCode === 1 ? { signedOut: true } : plan.end(exit)) };
        }
    };

    const chat = qwenChat({ spec: { print }, answer: inTurn(COUNTED, elsewhere, COUNTED) });
    await chat.ask('count', COUNT);
    expect((await chat.ask('count', COUNT)).state).toBe('error');
    expect(chat.notes().join()).toContain('is not signed in');
    expect(chat.session.info.agentSessionId).toBeNull();
    await chat.ask('and on', COUNT);
    expect(resumed(chat.runs[2])).toBeUndefined();
    await chat.session.dispose();
});

test('only the first session a run names is its own', async () => {
    const chat = qwenChat({
        answer: inTurn(
            answers(
                { type: 'system', session_id: SESSION },
                { type: 'assistant', session_id: 'of-a-subagent', message: { content: [] } },
                result({ structured_result: { count: 7 } })
            ),
            COUNTED
        )
    });

    await chat.ask('count', COUNT);
    expect(chat.session.info.agentSessionId).toBe(SESSION);
    await chat.ask('again', COUNT);
    expect(resumed(chat.runs[1])).toBe(SESSION);
    expect(chat.notes()).toEqual([]);
    await chat.session.dispose();
});

test('a plain message goes on over ACP, also when another chat meanwhile heard that the agent takes schemas there', async () => {
    const chat = qwenChat({ answer: COUNTED });
    await chat.ask('hello');
    const session = chat.session.info.agentSessionId;
    await chat.ask('count', COUNT);
    // The second one is on a process started for the schema.
    await chat.ask('count', COUNT);
    Object.assign(chat.provider.capabilities, { structuredOutput: 'turn' });

    const turn = await chat.ask('hello again');
    expect(turn.state).toBe('done');
    expect(turn.structuredOutput).toBeUndefined();
    expect(chat.agent.started).toHaveLength(2);
    expect(chat.session.info.agentSessionId).toBe(session);

    // The process was started for a schema, so the next message gets one that was not, and keeps it.
    Object.assign(chat.provider.capabilities, { structuredOutput: 'turn' });
    await chat.ask('and on');
    expect(chat.agent.started).toHaveLength(3);
    await chat.ask('and further');
    expect(chat.agent.started).toHaveLength(3);
    expect(chat.session.info.agentSessionId).toBe(session);
    await chat.session.dispose();
});

test('what a run spent is counted in the session it ran in, however it ended', async () => {
    const chat = qwenChat({
        answer: inTurn(COUNTED, answers({ type: 'system', session_id: SESSION }, failure('api_error', 'down')), (run) =>
            run.say(result({ session_id: SESSION, structured_result: { count: 7 } }))
        )
    });

    await chat.ask('count', COUNT);
    expect((await chat.ask('again', COUNT)).state).toBe('error');
    const started = chat.nextRun();
    chat.session.send('and stop', { outputSchema: COUNT });
    await started;
    chat.session.cancel();
    expect((await chat.settled()).state).toBe('aborted');

    expect(chat.usage.map(({ sessionId, input, output }) => [sessionId, input, output])).toEqual([
        [SESSION, 9, 3],
        [SESSION, 9, 3],
        [SESSION, 9, 3]
    ]);

    await chat.session.dispose();
});

test('a run keeps every argument of the launch but the one that starts the agent over ACP', async () => {
    const chat = qwenChat({ spec: { args: ['cli.js', '--sandbox', '--acp'], print: QWEN_PRINT }, answer: COUNTED });
    await chat.ask('count', COUNT);
    expect(chat.runs[0]!.argv.slice(0, 3)).toEqual(['cli.js', '--sandbox', `--json-schema=${JSON.stringify(COUNT)}`]);
    expect(chat.runs[0]!.argv).not.toContain('--acp');
    await chat.session.dispose();
});

test('an agent older than the one its print mode was checked on takes no schema', async () => {
    const outcomes: unknown[] = [];

    for (const version of ['1.6.4', '1.6.5', undefined]) {
        const chat = qwenChat({
            acp: version === undefined ? {} : { version },
            spec: { print: { ...ANTIGRAVITY_PRINT, acpArgs: ['--acp'] } },
            answer: (run) => run.exit(1, 'down')
        });
        const turn = await chat.ask('count', COUNT);
        outcomes.push([chat.runs.length, turn.errorCode, chat.provider.capabilities.structuredOutput, chat.provider.structuredOutputKnown?.()]);
        await chat.session.dispose();
    }

    expect(outcomes).toEqual([
        [0, 'output-schema-unsupported', undefined, false],
        [1, undefined, 'session', true],
        [0, 'output-schema-unsupported', undefined, false]
    ]);
});
