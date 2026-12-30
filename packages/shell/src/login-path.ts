import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { WindowStateStorage } from './window-state.ts';

const MARKER = '__LOGIN_SHELL_PATH__';
const ANSWER = new RegExp(`${MARKER}(.*?)${MARKER}`, 's');

export interface LoginPathOptions {
    /* Where the last answer lives, such as a `fileStorage` in the app's own folder. */
    storage: WindowStateStorage;
    /* The person's login shell, `$SHELL` by default. */
    shell?: string;
    platform?: NodeJS.Platform;
    /* How long the shell gets to answer, 15 seconds by default. One that takes longer is killed. */
    timeoutMs?: number;
    spawn?: (shell: string, args: readonly string[]) => Pick<ChildProcess, 'kill' | 'on'> & { stdout: Readable };
    setTimeout?: (run: () => void, ms: number) => unknown;
    clearTimeout?: (timer: unknown) => void;
}

function askShell(shell: string, options: LoginPathOptions): Promise<string | null> {
    const start = options.spawn ?? ((command, args) => spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] }));
    const later = options.setTimeout ?? ((run, ms) => setTimeout(run, ms));
    const cancel = options.clearTimeout ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));

    return new Promise((resolve) => {
        const child = start(shell, ['-ilc', `printf '${MARKER}%s${MARKER}' "$PATH"`]);
        let output = '';

        // An interactive shell ignores SIGTERM. What a profile leaves running can hold the pipe open after the
        // shell is gone, so a complete answer settles at once instead of at close.
        const settle = (path: string | null): void => {
            cancel(timer);
            child.stdout.destroy();
            child.kill('SIGKILL');
            resolve(path);
        };

        const timer = later(() => settle(null), options.timeoutMs ?? 15_000);

        child.stdout.setEncoding('utf8');

        child.stdout.on('data', (chunk: string) => {
            output += chunk;

            const answer = ANSWER.exec(output);

            if (answer) {
                settle(answer[1] || null);
            }
        });

        child.on('error', () => settle(null));
        child.on('close', () => settle(null));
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
