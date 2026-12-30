import { expect, test } from 'bun:test';
import type { SpawnOptions } from 'node:child_process';
import { launchOn, type ElectronLaunch } from './launch.ts';

/* A machine on which an address answers once the clock reaches the time it is given. */
function fakeHost(answersAt: Record<string, number> = {}) {
    const listeners = new Map<string, (...values: never[]) => void>();
    const signals = new Map<string, () => void>();
    const log = { asked: [] as string[], warnings: [] as string[], exits: [] as number[], kills: [] as string[], pipeClosed: false };
    let clock = 0;
    let started: { executable: string; args: readonly string[]; options: SpawnOptions; at: number } | undefined;

    return {
        ...{ log, signal: (name: string) => signals.get(name)!() },
        started: () => started!,
        exit: (code: number | null, signal: string | null = null) =>
            (listeners.get('exit') as (code: number | null, signal: string | null) => void)(code, signal),
        fail: (error: Error) => (listeners.get('error') as (error: Error) => void)(error),
        run: (launch: Partial<ElectronLaunch>) =>
            launchOn(
                { executable: '/Electron', env: {}, ...launch },
                {
                    args: ['--inspect'],
                    spawn(executable, args, options) {
                        started = { executable, args, options, at: clock };

                        return {
                            stdio: [null, null, null, { destroy: () => (log.pipeClosed = true) }],
                            kill: (name) => log.kills.push(name),
                            on: (event: string, listener: (...values: never[]) => void) => listeners.set(event, listener)
                        };
                    },
                    async request(url) {
                        log.asked.push(url);

                        if (clock < (answersAt[url] ?? Infinity)) {
                            throw new Error('Connection refused');
                        }
                    },
                    now: () => clock,
                    async pause(ms) {
                        clock += ms;
                    },
                    onSignal: (name, listener) => signals.set(name, listener),
                    warn: (message) => log.warnings.push(message),
                    exit: (code) => log.exits.push(code)
                }
            )
    };
}

test('starts Electron on the current folder with the arguments, without ELECTRON_RUN_AS_NODE', async () => {
    const host = fakeHost();
    const env = { ELECTRON_RUN_AS_NODE: '1', LANG: 'C' };

    await host.run({ env });

    expect(host.started()).toEqual({ executable: '/Electron', args: ['.', '--inspect'], options: { stdio: 'inherit', env: { LANG: 'C' } }, at: 0 });
    expect(env.ELECTRON_RUN_AS_NODE).toBe('1');
});

test('waits for each address in turn and skips one that is not set', async () => {
    const host = fakeHost({ 'http://page': 300, 'http://backend': 500 });

    await host.run({ waitFor: ['http://page', undefined, 'http://backend'] });

    expect(host.started().at).toBe(500);
    expect([...new Set(host.log.asked)]).toEqual(['http://page', 'http://backend']);
    expect(host.log.warnings).toEqual([]);
});

test('says so and starts anyway when an address does not answer within two minutes', async () => {
    const host = fakeHost();

    await host.run({ waitFor: ['http://page'] });

    expect(host.started().at).toBe(120_000);
    expect(host.log.warnings).toEqual(['Nothing answered on http://page within 2 minutes. Electron starts anyway.']);
});

test.each([
    [0, null, 0],
    [3, null, 3],
    [null, 'SIGSEGV', 1]
])('ends with the code of Electron, where %p and %p give %p', async (code, signal, expected) => {
    const host = fakeHost();
    await host.run({});

    host.exit(code, signal);

    expect(host.log.exits).toEqual([expected]);
});

test.each([
    ['SIGTERM', 0],
    ['SIGKILL', 1],
    ['SIGSEGV', 1]
])('passes SIGTERM on, after which an end by %s gives %p', async (signal, expected) => {
    const host = fakeHost();
    await host.run({});

    host.signal('SIGTERM');
    host.exit(null, signal);

    expect(host.log.kills).toEqual(['SIGTERM']);
    expect(host.log.exits).toEqual([expected]);
});

test('closes the pipe instead of passing the signal on, and still counts a kill as a crash', async () => {
    const host = fakeHost();
    await host.run({ quitPipe: 'EXAMPLE_PIPE' });

    expect(host.started().options).toEqual({ stdio: ['inherit', 'inherit', 'inherit', 'pipe'], env: { EXAMPLE_PIPE: '3' } });
    host.signal('SIGINT');
    host.exit(null, 'SIGINT');

    expect(host.log).toMatchObject({ pipeClosed: true, kills: [], exits: [1] });
});

test('ends with 1 and the reason when Electron does not start', async () => {
    const host = fakeHost();
    await host.run({});

    host.fail(new Error('spawn ENOENT'));

    expect(host.log).toMatchObject({ exits: [1], warnings: ['Electron did not start: spawn ENOENT'] });
});
