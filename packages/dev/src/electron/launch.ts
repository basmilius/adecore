import { spawn, type SpawnOptions } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const WAIT_MS = 120_000;
const REQUEST_MS = 2_000;
const POLL_MS = 100;

export interface ElectronLaunch {
    /** What the `electron` package or `prepareMacDevelopmentApp` returned. */
    readonly executable: string;

    /** The environment for Electron, `process.env` without it. */
    readonly env?: NodeJS.ProcessEnv;

    /** Addresses that must answer first, one after another and each for at most two minutes. An undefined one is skipped. */
    readonly waitFor?: readonly (string | undefined)[];

    /**
     * The variable that tells Electron the descriptor of a pipe to watch. Stopping the launcher then closes the pipe
     * instead of sending Electron the signal, and so does a launcher that is killed. The app quits when the pipe closes.
     */
    readonly quitPipe?: string;
}

/* The part of a child process the launcher uses. */
export interface ElectronProcess {
    readonly stdio: readonly unknown[];
    kill(signal: NodeJS.Signals): unknown;
    on(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): unknown;
    on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface LaunchHost {
    readonly args: readonly string[];
    spawn(executable: string, args: readonly string[], options: SpawnOptions): ElectronProcess;
    request(url: string): Promise<unknown>;
    now(): number;
    pause(ms: number): Promise<unknown>;
    onSignal(signal: NodeJS.Signals, listener: () => void): void;
    warn(message: string): void;
    exit(code: number): void;
}

/**
 * Starts Electron on the current folder with the arguments of this process, and ends this process with Electron's
 * exit code. A crash or a kill ends it with 1.
 *
 * Electron starts without `ELECTRON_RUN_AS_NODE`, which a terminal inside another Electron app exports and which
 * would make it a plain Node process.
 */
export function launchElectron(launch: ElectronLaunch): Promise<void> {
    return launchOn(launch, {
        args: process.argv.slice(2),
        spawn,
        request: (url) => fetch(url, { signal: AbortSignal.timeout(REQUEST_MS) }),
        now: () => performance.now(),
        pause: sleep,
        onSignal: (signal, listener) => process.on(signal, listener),
        warn: (message) => console.error(message),
        exit: (code) => process.exit(code)
    });
}

export async function launchOn({ executable, env: given = process.env, waitFor = [], quitPipe }: ElectronLaunch, host: LaunchHost): Promise<void> {
    for (const url of waitFor) {
        // A window that loads before its server listens stays blank.
        if (url !== undefined && !(await answers(url, host))) {
            host.warn(`Nothing answered on ${url} within ${WAIT_MS / 60_000} minutes. Electron starts anyway.`);
        }
    }

    const env = { ...given, ...(quitPipe === undefined ? {} : { [quitPipe]: '3' }) };
    delete env.ELECTRON_RUN_AS_NODE;

    const child = host.spawn(executable, ['.', ...host.args], {
        stdio: quitPipe === undefined ? 'inherit' : ['inherit', 'inherit', 'inherit', 'pipe'],
        env
    });

    const passedOn = new Set<NodeJS.Signals | null>();

    // The code is null when a signal ended Electron. One this launcher passed on is a stop, any other a crash or a kill.
    child.on('exit', (code, signal) => host.exit(code ?? (passedOn.has(signal) ? 0 : 1)));

    child.on('error', (error) => {
        host.warn(`Electron did not start: ${error.message}`);
        host.exit(1);
    });

    for (const signal of SIGNALS) {
        host.onSignal(signal, () => {
            if (quitPipe === undefined) {
                passedOn.add(signal);
                child.kill(signal);
            } else {
                // This process stays, so it still ends with Electron's own code.
                (child.stdio[3] as { destroy(): void }).destroy();
            }
        });
    }
}

async function answers(url: string, host: LaunchHost): Promise<boolean> {
    const deadline = host.now() + WAIT_MS;

    while (host.now() < deadline) {
        try {
            await host.request(url);

            return true;
        } catch {
            await host.pause(POLL_MS);
        }
    }

    return false;
}
