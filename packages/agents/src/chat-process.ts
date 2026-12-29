import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { Readable } from 'node:stream';
import { spawnTarget } from './windows-command.ts';

/*
 * The part of a child process a chat backend talks to: lines in over stdin, lines out over stdout,
 * a signal and an exit. A test hands in a CLI that runs in the same process instead of a real one.
 */
export interface ChatProcess {
    readonly pid: number;
    readonly stdin: {
        write(chunk: string): unknown;
        flush(): unknown;
        end(): unknown;
    };
    readonly stdout: ReadableStream<Uint8Array>;
    // Only read for the tail a crash note carries; a fake that never writes there may leave it out.
    readonly stderr?: ReadableStream<Uint8Array>;
    // Reaches every process the CLI started as well, which share its process group.
    kill(signal: 'SIGTERM' | 'SIGKILL'): void;
}

export interface ChatSpawnOptions {
    command: string[];
    cwd: string;
    env: Record<string, string>;
    onExit(exitCode: number | null, signal?: string | null): void;
    onError?(error: Error): void;
}

export type SpawnChatProcess = (options: ChatSpawnOptions) => ChatProcess;

// How long an exit waits for the rest of stdout; a process the CLI started may hold the pipe open.
const STDOUT_DRAIN_MS = 250;

/* Why a spawn got no process. Its own error comes after the call and names the command for a missing folder too. */
function startFailure(command: string, cwd: string): string {
    if (!existsSync(cwd)) {
        return `the folder ${cwd} does not exist`;
    }

    if (isAbsolute(command) && existsSync(command)) {
        return 'the system refused to run it';
    }

    return 'no such executable';
}

export function spawnChatProcess(options: ChatSpawnOptions): ChatProcess {
    const [command, ...args] = options.command;

    if (command === undefined) {
        throw new Error('No command to start');
    }

    const target = spawnTarget(command, args, { env: options.env });

    const child = spawn(target.file, target.args, {
        cwd: options.cwd,
        env: options.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsVerbatimArguments: target.windowsVerbatimArguments ?? false,
        // A group of its own, so ending the chat also ends what its agent started (a dev server, a watcher).
        // On Windows that would open a console window of its own instead; `taskkill` reaches the tree there.
        detached: process.platform !== 'win32',
        windowsHide: true
    });

    // Node reports a missing executable as an event after the call; a start that failed says so on the spot.
    child.on('error', () => undefined);
    const pid = child.pid;

    if (pid === undefined) {
        throw new Error(`Could not start ${command}: ${startFailure(command, options.cwd)}`);
    }

    child.stdin.on('error', (error) => options.onError?.(error));

    child.on('exit', (exitCode, signal) => {
        // The last lines may still be on their way through the pipe; they belong before the exit.
        const report = (): void => {
            clearTimeout(timer);
            child.stdout.off('end', report);
            setImmediate(() => options.onExit(exitCode, signal));
        };

        const timer = setTimeout(report, STDOUT_DRAIN_MS);

        if (child.stdout.readableEnded) {
            report();

            return;
        }

        child.stdout.once('end', report);
    });

    return {
        pid,
        stdin: {
            write: (chunk) => child.stdin.write(chunk),
            flush: () => undefined,
            end: () => child.stdin.end()
        },
        stdout: Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
        stderr: Readable.toWeb(child.stderr) as unknown as ReadableStream<Uint8Array>,
        kill: (signal) => killProcessTree(pid, signal)
    };
}

interface ProcessTreeKillOptions {
    platform?: NodeJS.Platform;
    kill?(pid: number, signal: NodeJS.Signals): void;
    run?(command: string[]): void;
}

/* Signals a process and everything it started. Windows has no process groups and no SIGTERM, so there the tree is ended at once. */
export function killProcessTree(pid: number, signal: 'SIGTERM' | 'SIGKILL', options: ProcessTreeKillOptions = {}): void {
    const { platform = process.platform, kill = process.kill, run = runQuietly } = options;

    if (platform === 'win32') {
        run(['taskkill', '/pid', String(pid), '/t', '/f']);

        return;
    }

    try {
        kill(-pid, signal);
    } catch {
        // Nothing of the group is left to signal.
    }
}

/* Whether anything of a process group still runs. Windows has no groups, so there nothing is ever waited for. */
export function processGroupAlive(pid: number): boolean {
    if (process.platform === 'win32') {
        return false;
    }

    try {
        process.kill(-pid, 0);

        return true;
    } catch (error) {
        // EPERM is a member that runs as another user, which still runs.
        return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
}

function runQuietly([command, ...args]: string[]): void {
    const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
    // A tree that already ended makes taskkill fail, which is what the caller wanted anyway.
    child.on('error', () => undefined);
}

// After stdin closed, a CLI that is still around is not going to say more.
const EXIT_GRACE_MS = 3000;
// What a CLI and everything it started get between the SIGTERM and the SIGKILL.
export const KILL_GRACE_MS = 2000;
// How long a crash note waits for the last of stderr; a process the CLI started may hold the pipe open.
const STDERR_DRAIN_MS = 250;
// What of stderr goes into the note, which the log and every client carry. A pipe nobody reads is buffered in memory for as
// long as the CLI lives, so it is read all along, and no more than this is kept.
const NOTE_TAIL_LINES = 10;
const NOTE_TAIL_CHARS = 2000;

/* The last lines a stream carried. */
export class StreamTail {
    readonly done: Promise<void>;
    private closed: string[] = [];
    private open = '';

    constructor(stream: ReadableStream<Uint8Array>) {
        this.done = this.read(stream);
    }

    /*
     * The last lines, short enough for a note; null when nothing but whitespace came. A line that does not fit keeps its
     * start, where a CLI says what went wrong before it lists every place.
     */
    lines(): string | null {
        const lines = [...this.closed, this.open].map((line) => line.trimEnd()).filter((line) => line.trim() !== '');
        const kept: string[] = [];
        let room = NOTE_TAIL_CHARS;

        for (const line of lines.slice(-NOTE_TAIL_LINES).reverse()) {
            if (room <= 0) {
                break;
            }

            kept.unshift(line.slice(0, room));
            room -= line.length + 1;
        }

        return kept.length === 0 ? null : kept.join('\n');
    }

    /* Only lines that can still end up in the note are kept, each no longer than the note. */
    private add(text: string): void {
        // A lone `\r` starts a line as well, since a CLI that redraws its progress can print an error over it. A `\r\n` then
        // leaves an empty line, which is not kept.
        const [rest = '', ...lines] = text.split(/[\r\n]/);
        this.open = (this.open + rest).slice(0, NOTE_TAIL_CHARS);

        for (const line of lines) {
            if (this.open.trim() !== '') {
                this.closed = [...this.closed, this.open].slice(-NOTE_TAIL_LINES);
            }

            this.open = line.slice(0, NOTE_TAIL_CHARS);
        }
    }

    private async read(stream: ReadableStream<Uint8Array>): Promise<void> {
        const reader = stream.getReader();
        const decoder = new TextDecoder();

        try {
            while (true) {
                const { value, done } = await reader.read();

                if (done) {
                    break;
                }

                this.add(decoder.decode(value, { stream: true }));
            }
        } catch {
            // The pipe went with the process; what came before it is still the tail.
        }
    }
}

// Far above any frame either CLI writes, a base64 document in a tool result included; it only bounds a CLI that stopped breaking lines.
export const MAX_LINE_LENGTH = 64_000_000;

/*
 * Cuts decoded output into lines. A chunk is searched only for itself and a partial line is joined
 * once, when its line break comes, so a long line costs its length once. A line longer than `max`
 * UTF-16 units is dropped whole, with `onOverflow` called once for it, and the next line reads as usual.
 */
export class LineSplitter {
    private readonly onLine: (line: string) => void;
    private readonly onOverflow: () => void;
    private readonly max: number;
    private parts: string[] = [];
    private length = 0;
    private dropping = false;

    constructor(onLine: (line: string) => void, onOverflow: () => void, max = MAX_LINE_LENGTH) {
        this.onLine = onLine;
        this.onOverflow = onOverflow;
        this.max = max;
    }

    push(text: string): void {
        let start = 0;
        let newline = text.indexOf('\n');

        while (newline >= 0) {
            this.add(text.slice(start, newline));
            const line = this.take();

            if (line !== null) {
                this.onLine(line);
            }

            start = newline + 1;
            newline = text.indexOf('\n', start);
        }

        this.add(text.slice(start));
    }

    /* Hands on what came after the last line break, for a stream that ended without one. */
    end(): void {
        const line = this.take();

        if (line !== null && line !== '') {
            this.onLine(line);
        }
    }

    private add(piece: string): void {
        if (this.dropping || piece === '') {
            return;
        }

        this.length += piece.length;

        if (this.length > this.max) {
            this.parts = [];
            this.dropping = true;
            this.onOverflow();

            return;
        }

        this.parts.push(piece);
    }

    private take(): string | null {
        const line = this.dropping ? null : this.parts.join('');
        this.parts = [];
        this.length = 0;
        this.dropping = false;

        return line;
    }
}

/*
 * Hands every line of a CLI's output to `onLine` until the stream ends, through a `LineSplitter`.
 * A read that fails rejects, after every line that came before it was handed on.
 */
export async function readStreamLines(
    stream: ReadableStream<Uint8Array>,
    onLine: (line: string) => void,
    onOverflow: () => void,
    max = MAX_LINE_LENGTH
): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    const lines = new LineSplitter(onLine, onOverflow, max);

    try {
        while (true) {
            const { value, done } = await reader.read();

            if (done) {
                break;
            }

            lines.push(decoder.decode(value, { stream: true }));
        }

        lines.end();
    } finally {
        reader.releaseLock();
    }
}

interface ChatChildOptions extends Omit<ChatSpawnOptions, 'onExit'> {
    spawn?: SpawnChatProcess;
    // `stderr` is the tail of what the CLI wrote there, for an exit with an error code only.
    onExit(exitCode: number | null, stderr: string | null, signal?: string | null): void;
}

/*
 * A spawned CLI and how it ends. Every signal goes to its process group, SIGTERM first and SIGKILL
 * after a grace, and only ever because a person stopped, removed or restarted something.
 */
export class ChatChild {
    readonly process: ChatProcess;
    // Settles when the CLI itself exited, not when its report of that was delivered.
    readonly exited: Promise<void>;
    private readonly tail: StreamTail | null;
    private hasExited = false;
    private graceTimer: ReturnType<typeof setTimeout> | null = null;
    private ending: Promise<void> | null = null;

    constructor(options: ChatChildOptions) {
        let settle: () => void = () => undefined;

        this.exited = new Promise((resolve) => {
            settle = resolve;
        });

        const spawn = options.spawn ?? spawnChatProcess;

        this.process = spawn({
            command: options.command,
            cwd: options.cwd,
            env: options.env,
            ...(options.onError ? { onError: options.onError } : {}),
            onExit: (exitCode, signal = null) => {
                this.hasExited = true;
                this.clearGrace();
                settle();
                void this.report(exitCode, signal, options.onExit);
            }
        });

        this.tail = this.process.stderr ? new StreamTail(this.process.stderr) : null;
    }

    get pid(): number {
        return this.process.pid;
    }

    // Whether this side sent the CLI a signal, so a signal it died of was not news.
    get signaled(): boolean {
        return this.ending !== null;
    }

    /* Ends the CLI once the grace is over and it has not left on its own; the caller closed its input. */
    endAfterGrace(): void {
        if (this.hasExited || this.graceTimer !== null || this.ending !== null) {
            return;
        }

        this.graceTimer = setTimeout(() => {
            this.graceTimer = null;
            void this.end();
        }, EXIT_GRACE_MS);

        this.graceTimer.unref?.();
    }

    /* SIGTERM to the group now and SIGKILL after the grace; settles once the CLI exited or was sent the SIGKILL. */
    end(): Promise<void> {
        this.clearGrace();

        if (this.hasExited) {
            return Promise.resolve();
        }

        if (this.ending === null) {
            this.process.kill('SIGTERM');

            this.ending = new Promise((resolve) => {
                // Sent even when the CLI left in time: what it started may still be shutting down, or ignoring the SIGTERM.
                const timer = setTimeout(() => {
                    this.process.kill('SIGKILL');
                    resolve();
                }, KILL_GRACE_MS);

                timer.unref?.();
                void this.exited.then(resolve);
            });
        }

        return this.ending;
    }

    private clearGrace(): void {
        if (this.graceTimer !== null) {
            clearTimeout(this.graceTimer);
            this.graceTimer = null;
        }
    }

    private async report(exitCode: number | null, signal: string | null, onExit: ChatChildOptions['onExit']): Promise<void> {
        if (exitCode === null || exitCode === 0 || this.tail === null) {
            onExit(exitCode, null, signal);

            return;
        }

        let release: () => void = () => undefined;

        const timer = setTimeout(() => release(), STDERR_DRAIN_MS);

        await Promise.race([
            this.tail.done,
            new Promise<void>((resolve) => {
                release = resolve;
            })
        ]);

        clearTimeout(timer);
        onExit(exitCode, this.tail.lines(), signal);
    }
}
