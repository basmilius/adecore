import { expect, test } from 'bun:test';
import type { ChatProcess } from '../chat-process.ts';
import { agentDefaultCatalog } from '../providers/acp-vendors.ts';
import { fakeAcpWith, type FakeAcpOptions } from '../testing/fake-acp.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { EventLog } from '../testing/watch.ts';
import type { AcpPrintRequest } from './acp-print-mode.ts';
import { createAcpPrintBackend } from './acp-print.ts';
import type { BackendEvent, BackendLaunch, TurnInput } from './backend.ts';

const COUNT: TurnInput = {
    promptId: 'p1',
    text: 'count',
    preamble: null,
    attachments: [],
    mentions: [],
    skills: [],
    outputSchema: { type: 'object' }
};

const { outputSchema: _schema, ...PLAIN } = COUNT;

/* The backend alone, on a fake ACP agent and runs that answer at once. Both processes leave only after the call that ended them. */
function backendWith({
    acp = {},
    since,
    launch = {},
    onAgentStart
}: { acp?: FakeAcpOptions; since?: string; launch?: Partial<BackendLaunch>; onAgentStart?(): void } = {}) {
    const agent = inProcess(fakeAcpWith(acp));
    const log = new EventLog<BackendEvent>();
    const requests: AcpPrintRequest[] = [];
    const signals: string[] = [];
    const selection = agentDefaultCatalog().normalize(undefined);

    const run = (onExit: (code: number | null) => void): ChatProcess => ({
        pid: 99_999_999,
        stdin: { write: () => 0, flush: () => 0, end: () => setImmediate(() => onExit(0)) },
        stdout: new ReadableStream({ start: (controller) => controller.close() }),
        kill: (signal) => void signals.push(signal)
    });

    const backend = createAcpPrintBackend(
        { name: 'Example', model: (picked) => picked.model },
        {
            acpArgs: ['--acp'],
            ...(since === undefined ? {} : { since }),
            run: (request) => {
                requests.push(request);

                return { args: ['--print'], line: () => ({}), end: () => ({ stopReason: 'end_turn', output: { count: 7 } }) };
            }
        }
    )(
        {
            command: ['example', '--acp'],
            cwd: '/',
            env: {},
            selection,
            modelName: 'Example',
            runtimeMode: 'full-access',
            resume: null,
            generation: 1,
            instructions: null,
            resumeNote: null,
            spawn: (started) => {
                if (!started.command.includes('--acp')) {
                    return run(started.onExit);
                }

                onAgentStart?.();

                return agent.spawn(started);
            },
            ...launch
        },
        { onEvent: (event) => log.push(event) }
    );

    const until = (type: BackendEvent['type']): Promise<void> => log.until((events) => events.some((event) => event.type === type));

    return { backend, requests, signals, selection, events: log.events, until };
}

test('a process says that it takes a schema when it does over ACP or in the print mode', async () => {
    const cases = [
        [{ acp: { version: '1.6.5' }, since: '1.6.5' }, true],
        [{ acp: { version: '1.6.4' }, since: '1.6.5' }, false],
        [{ acp: { version: '1.6.4', outputSchemas: 'announced' }, since: '1.6.5' }, true]
    ] as const;

    for (const [options, takesOutputSchema] of cases) {
        const { backend } = backendWith(options);
        await backend.start();
        expect(backend).toMatchObject({ takesOutputSchema });
        await backend.dispose();
    }
});

test('a change in place holds for the run that follows it, in the session the agent used', async () => {
    const { backend, requests, selection, events, until } = backendWith();
    await backend.start();

    // The host hears of a session once something was said in it.
    const named = (): Array<string | null> => events.flatMap((event) => (event.type === 'session' ? [event.agentSessionId] : []));
    expect(new Set(named())).toEqual(new Set([null]));
    backend.sendTurn(PLAIN);
    const session = named().at(-1);
    expect(session).toBeString();
    await until('turn.done');

    expect(await backend.reconfigure!({ selection, runtimeMode: 'supervised' })).toBe(true);
    events.length = 0;
    backend.sendTurn(COUNT);
    await until('turn.done');
    expect(requests).toMatchObject([{ runtimeMode: 'supervised', sessionId: session }]);
    await backend.dispose();
    expect(backend.running).toBe(false);
});

test('a session that only heard a compact is not the one a run goes on in', async () => {
    const { backend, requests, events, until } = backendWith();
    await backend.start();
    backend.compact();
    backend.sendTurn(COUNT);
    await until('turn.done');
    expect(requests).toMatchObject([{ sessionId: null }]);
    expect(events.some((event) => event.type === 'session' && event.agentSessionId !== null)).toBe(false);
    await backend.dispose();
});

test('a run whose process group is gone gets no signal, since its pid may be another program by now', async () => {
    const { backend, signals, until } = backendWith();
    await backend.start();
    backend.sendTurn(COUNT);
    await until('turn.done');
    expect(signals).toEqual([]);
    await backend.dispose();
});

test('a plain turn on a process started for a schema whose session is gone ends with that', async () => {
    const { backend, events, until } = backendWith({ launch: { resume: 'gone', outputSchema: COUNT.outputSchema! } });
    await backend.start();
    backend.sendTurn(PLAIN);
    await until('turn.done');
    expect(events.map(({ type }) => type)).toContain('session.lost');
    expect(events.at(-1)).toMatchObject({ state: 'error', replaceProcess: true, error: expect.stringContaining('could not continue its session') });
    await backend.dispose();
});

test('a compact on a process started for a schema goes to the agent over ACP', async () => {
    const { backend, requests, events, until } = backendWith({ acp: { commands: ['compact'] }, launch: { outputSchema: COUNT.outputSchema! } });
    await backend.start();
    backend.compact();
    await until('turn.done');
    expect(events.at(-1)).toMatchObject({ state: 'done', replaceProcess: true });
    expect(events.some((event) => event.type === 'note' && event.text.includes('cannot compact'))).toBe(false);
    expect(requests).toEqual([]);
    await backend.dispose();
});

test('a compact on a process started for a schema whose session is gone says that nothing is left to compact', async () => {
    const { backend, events, until } = backendWith({ launch: { resume: 'gone', outputSchema: COUNT.outputSchema! } });
    await backend.start();
    backend.compact();
    await until('turn.done');
    expect(events.at(-1)).toMatchObject({ state: 'error', replaceProcess: true, error: expect.stringContaining('nothing to compact') });
    await backend.dispose();
});

test('a stop ends the turn at once while the ACP process starts for it', async () => {
    let starting!: () => void;
    const started = new Promise<void>((resolve) => (starting = resolve));
    const { backend, events } = backendWith({ launch: { outputSchema: COUNT.outputSchema! }, onAgentStart: () => starting() });
    await backend.start();
    backend.sendTurn(PLAIN);
    await started;
    backend.interrupt();
    expect(events.at(-1)).toMatchObject({ type: 'turn.done', promptId: 'p1', state: 'aborted', replaceProcess: true });
    const told = events.length;
    await backend.dispose();
    expect(events).toHaveLength(told);
    expect(backend.running).toBe(false);
});

test('a stop while the ACP process leaves keeps the run from starting', async () => {
    const { backend, requests, events, until } = backendWith();
    await backend.start();
    backend.sendTurn(COUNT);
    backend.stop();
    await until('exit');
    expect(requests).toEqual([]);
    expect(events.some((event) => event.type === 'turn.done')).toBe(false);
    expect(backend.running).toBe(false);
});

test('a host that disposes the backend after a stop hears of no exit', async () => {
    const { backend, events } = backendWith();
    await backend.start();
    backend.sendTurn(COUNT);
    backend.stop();
    await backend.dispose();
    expect(events.some((event) => event.type === 'exit')).toBe(false);
});

test('a backend that is disposed while the ACP process leaves is gone, and starts nothing', async () => {
    const { backend, requests } = backendWith();
    await backend.start();
    backend.sendTurn(COUNT);
    expect(backend.running).toBe(true);
    const disposed = backend.dispose();
    await disposed;
    expect(backend.running).toBe(false);
    expect(requests).toEqual([]);
});
