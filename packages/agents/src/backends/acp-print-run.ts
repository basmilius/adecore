import { ChatChild, KILL_GRACE_MS, processGroupAlive, readStreamLines, spawnChatProcess, type SpawnChatProcess } from '../chat-process.ts';
import { errorText } from '../error-text.ts';
import type { AcpPrintEnd, AcpPrintExit, AcpPrintLine, AcpPrintRun, AcpPrintUpdate } from './acp-print-mode.ts';

// How long the end of a run waits for the rest of its output; a process it started may hold the pipe open.
const OUTPUT_DRAIN_MS = 250;

interface PrintRunOptions {
    plan: AcpPrintRun;
    command: string[];
    cwd: string;
    env: Record<string, string>;
    spawn?: SpawnChatProcess;
    // Once, at the first line that names the session of the run. A later id is another agent's, such as a subagent's own.
    onSession(sessionId: string): void;
    onUpdate(update: AcpPrintUpdate): void;
    // Once, after everything else the run said.
    onEnd(end: AcpPrintEnd): void;
}

async function withinDrain(reading: Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;

    const drained = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, OUTPUT_DRAIN_MS);
    });

    await Promise.race([reading, drained]);
    clearTimeout(timer);
}

/* A process whose stderr `onLine` reads as it comes, beside the tail that is kept for its end. */
function withStderrLines(spawn: SpawnChatProcess, onLine: (line: string) => void): SpawnChatProcess {
    return (launch) => {
        const started = spawn(launch);

        if (started.stderr === undefined) {
            return started;
        }

        const [tail, lines] = started.stderr.tee();
        void readStreamLines(lines, onLine, () => undefined).catch(() => undefined);

        return { pid: started.pid, stdin: started.stdin, stdout: started.stdout, stderr: tail, kill: (signal) => started.kill(signal) };
    };
}

/*
 * One run of a print mode from its start to its end, with the process group it runs in. What a run started ends with it:
 * no later run knows of it, and nothing in the thread shows it still runs.
 */
export class PrintRun {
    // Set once a person stopped the turn, whatever the run says after it.
    cancelled = false;
    private readonly options: PrintRunOptions;
    private readonly child: ChatChild;
    private readonly reading: Promise<void>;
    private named = false;

    /* Throws where the process does not start. */
    constructor(options: PrintRunOptions) {
        this.options = options;
        const { plan } = options;

        this.child = new ChatChild({
            command: options.command,
            cwd: options.cwd,
            env: options.env,
            spawn: withStderrLines(options.spawn ?? spawnChatProcess, (line) => {
                if (plan.waits?.(line) === true) {
                    this.end();
                }
            }),
            onExit: (exitCode, stderr) => void this.finish({ exitCode, stderr })
        });

        this.reading = readStreamLines(
            this.child.process.stdout,
            (line) => this.read(line),
            () => undefined
        ).catch(() => undefined);

        this.prompt(plan.stdin);
    }

    get pid(): number {
        return this.child.pid;
    }

    cancel(): void {
        this.cancelled = true;
        this.end();
    }

    /* A SIGTERM to the group now and a SIGKILL after the grace, also where the agent left in time. */
    end(): void {
        void this.child.end();
    }

    private prompt(text: string | undefined): void {
        const { stdin } = this.child.process;

        try {
            if (text !== undefined) {
                stdin.write(text);
                stdin.flush();
            }

            stdin.end();
        } catch {
            // A run that left before it read its prompt says why at its end.
        }
    }

    private read(line: string): void {
        let said: AcpPrintLine;

        try {
            said = this.options.plan.line(line);
        } catch {
            // A line nobody can read costs that line; the end of the run says what came of it.
            return;
        }

        if (said.session !== undefined && !this.named) {
            this.named = true;
            this.options.onSession(said.session);
        }

        for (const update of said.updates ?? []) {
            this.options.onUpdate(update);
        }
    }

    private async finish(exit: AcpPrintExit): Promise<void> {
        this.endLeftovers();
        await withinDrain(this.reading);
        let end: AcpPrintEnd;

        try {
            end = this.options.plan.end(exit);
        } catch (error) {
            end = { error: errorText(error) };
        }

        this.options.onEnd(end);
    }

    /*
     * `ChatChild.end` does nothing once the agent left by itself, so what it left behind is ended here. Only a group that
     * still has a process in it is signaled: the agent's own pid is free by now, and on Windows, where there are no groups,
     * it may already be another program's.
     */
    private endLeftovers(): void {
        const { pid, process } = this.child;

        if (this.child.signaled || !processGroupAlive(pid)) {
            return;
        }

        process.kill('SIGTERM');

        setTimeout(() => {
            if (processGroupAlive(pid)) {
                process.kill('SIGKILL');
            }
        }, KILL_GRACE_MS).unref?.();
    }
}
