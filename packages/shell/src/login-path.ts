import { spawn, type ChildProcess } from 'node:child_process';
import type { WindowStateStorage } from './window-state.ts';

const MARKER = '__LOGIN_SHELL_PATH__';

// The command holds the marker in two halves, so a profile that echoes each command never prints a whole one.
const HALVES = `'${MARKER.slice(0, 8)}' '${MARKER.slice(8)}'`;
const COMMAND = `printf '%s%s%s%s%s' ${HALVES} "$PATH" ${HALVES}`;

// No system starts a process with a longer variable by default.
const LONGEST_PATH = 1024 * 1024;

export interface LoginPathOptions {
    /* Where the last answer lives, such as a `fileStorage` in the app's own folder. */
    storage: WindowStateStorage;
    /* The person's login shell, `$SHELL` by default. */
    shell?: string;
    platform?: NodeJS.Platform;
    /* How long the shell gets to answer, 15 seconds by default. One that takes longer is killed. */
    timeoutMs?: number;
    spawn?: (shell: string, args: readonly string[]) => Pick<ChildProcess, 'kill' | 'on' | 'stdout'>;
    setTimeout?: (run: () => void, ms: number) => unknown;
    clearTimeout?: (timer: unknown) => void;
}

/* Reads the output of the shell chunk by chunk. Undefined until the answer is complete, null for one that is no PATH. */
function answerReader(): (chunk: string) => string | null | undefined {
    let pending = '';
    let begun = false;

    return (chunk) => {
        // The end of what was read before can be the first part of a marker.
        let from = Math.max(0, pending.length - MARKER.length + 1);
        pending += chunk;

        if (!begun) {
            const start = pending.indexOf(MARKER);

            if (start === -1) {
                pending = pending.slice(1 - MARKER.length);

                return undefined;
            }

            begun = true;
            from = 0;
            pending = pending.slice(start + MARKER.length);
        }

        const end = pending.indexOf(MARKER, from);

        if (end !== -1) {
            return pending.slice(0, end) || null;
        }

        return pending.length > LONGEST_PATH ? null : undefined;
    };
}

function askShell(shell: string, options: LoginPathOptions): Promise<string | null> {
    const start = options.spawn ?? ((command, args) => spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] }));
    const later = options.setTimeout ?? ((run, ms) => setTimeout(run, ms));
    const cancel = options.clearTimeout ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));

    return new Promise((resolve) => {
        const child = start(shell, ['-ilc', COMMAND]);
        const read = answerReader();
        let settled = false;

        const settle = (path: string | null): void => {
            if (settled) {
                return;
            }

            settled = true;
            cancel(timer);
            child.stdout?.destroy();
            // An interactive shell ignores SIGTERM.
            child.kill('SIGKILL');
            resolve(path);
        };

        const timer = later(() => settle(null), options.timeoutMs ?? 15_000);

        child.on('error', () => settle(null));
        child.on('close', () => settle(null));

        // A shell that could not start for want of file descriptors has no output at all, only an error that follows.
        child.stdout?.on('error', () => settle(null));
        child.stdout?.setEncoding('utf8');

        // What a profile leaves running can hold the pipe open after the shell is gone, so a complete answer
        // settles at once instead of at close.
        child.stdout?.on('data', (chunk: string) => {
            const path = read(chunk);

            if (path !== undefined) {
                settle(path);
            }
        });
    });
}

function readStored(storage: WindowStateStorage): string | null {
    try {
        const stored = JSON.parse(storage.read() ?? 'null') as { path?: unknown } | null;

        return typeof stored?.path === 'string' && stored.path !== '' ? stored.path : null;
    } catch {
        return null;
    }
}

/*
 * The PATH of the person's login shell. An app opened from the Dock inherits a bare one, without what a shell
 * profile adds, and finds none of the tools a terminal finds. A profile can take seconds, so only a start with
 * nothing stored waits for the shell. A later one gets the stored answer at once, and the shell is asked behind
 * it for the start after. Null on Windows, without a shell, and when the first answer does not come in time.
 */
export async function loadLoginPath(options: LoginPathOptions): Promise<string | null> {
    const shell = options.shell ?? process.env.SHELL;

    if ((options.platform ?? process.platform) === 'win32' || !shell) {
        return null;
    }

    const stored = readStored(options.storage);

    const refresh = async (): Promise<string | null> => {
        const path = await askShell(shell, options).catch(() => null);

        if (path !== null && path !== stored) {
            try {
                options.storage.write(`${JSON.stringify({ path })}\n`);
            } catch (error) {
                console.warn('Could not save the PATH of the login shell', error);
            }
        }

        return path;
    };

    const refreshed = refresh();

    return stored ?? refreshed;
}
