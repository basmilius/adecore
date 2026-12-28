import { withTimeout } from '@adecore/utils/async';
import { spawnChatProcess, type SpawnChatProcess } from '../chat-process.ts';
import { definedEnv } from './accounts/launch.ts';

export interface CliDetection {
    installed: boolean;
    version: string | null;
}

// A CLI that hangs would keep every other one off the list; long enough for the first start of a cold machine.
const DETECT_TIMEOUT_MS = 20_000;

/*
 * Asks a CLI for its version; a missing binary, or one that never answers, is a plain "not installed", never an
 * error. `flags` go before `--version`, for a CLI that would otherwise look for an update of itself on any start.
 */
export async function detectCli(
    command: string,
    env: Record<string, string | undefined> = process.env,
    spawn: SpawnChatProcess = spawnChatProcess,
    flags: readonly string[] = []
): Promise<CliDetection> {
    try {
        let exited: (code: number | null) => void = () => undefined;

        const code = new Promise<number | null>((resolve) => {
            exited = resolve;
        });

        const proc = spawn({ command: [command, ...flags, '--version'], cwd: process.cwd(), env: definedEnv(env), onExit: (exitCode) => exited(exitCode) });
        proc.stdin.end();
        const answer = Promise.all([new Response(proc.stdout).text(), code]);

        const [output, exitCode] = await withTimeout(answer, DETECT_TIMEOUT_MS, `${command} did not say its version in time`).catch((e: unknown) => {
            proc.kill('SIGKILL');

            throw e;
        });

        if (exitCode !== 0) {
            return { installed: false, version: null };
        }

        const version = /\d+\.\d+\.\d+(?:-[\dA-Za-z-]+(?:\.[\dA-Za-z-]+)*)?/.exec(output)?.[0] ?? output.trim();

        return { installed: true, version };
    } catch {
        return { installed: false, version: null };
    }
}
