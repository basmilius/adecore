import { clipText } from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import { ChatChild, MAX_LINE_LENGTH, readStreamLines, type SpawnChatProcess } from '../chat-process.ts';
import { errorText } from '../error-text.ts';
import { filledStr } from '../fields.ts';
import { AgentTimeoutError, ResumeFailedError } from './backend.ts';

export type JsonRpcFrame = Record<string, unknown>;

// The codes the JSON-RPC specification gives a request that was not done.
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

interface JsonRpcTransportOptions {
    command: string[];
    cwd: string;
    env: Record<string, string>;
    spawn?: SpawnChatProcess;
    // How the agent is named in the errors this transport raises.
    label: string;
    // The `name` of the {@link JsonRpcError} an error answer of the agent becomes.
    errorName?: string;
    // How long a request may go unanswered; null waits for as long as the process runs.
    requestTimeoutMs: number | null;
    // Whether every frame carries `"jsonrpc": "2.0"`; a protocol that leaves it out reads it as noise.
    versionField?: boolean;
    // Notifications and server requests; responses to our own requests settle their promise instead.
    onFrame(frame: JsonRpcFrame): void;
    onError?(error: Error): void;
    // `stderr` is the tail of what the process wrote there, for an exit with an error code only. `signal` is what killed
    // the process, null where this side sent it.
    onExit(exitCode: number | null, stderr: string | null, signal: string | null): void;
}

interface JsonRpcRequestOptions {
    // Overrides the transport's timeout for this request; null waits for as long as the process runs.
    timeoutMs?: number | null;
}

// An agent may put a whole response body in `data`.
const MAX_REASON_LENGTH = 1_000;

/* The reason in an error's `data`: Grok gives it as the text itself or under `message`, others under `details` or `detail`. */
function reasonOf(data: unknown): string | null {
    const reason = isRecord(data) ? (filledStr(data.message) ?? filledStr(data.details) ?? filledStr(data.detail)) : filledStr(data);

    return filledStr(reason?.trim());
}

/* What a JSON-RPC error object says: its message, then the reason in its `data` unless the message has it already. */
export function rpcErrorText(error: unknown): string {
    const detail = isRecord(error) ? error : {};
    const message = filledStr(detail.message) ?? JSON.stringify(error);
    const reason = reasonOf(detail.data);

    if (reason === null || message.includes(reason)) {
        return message;
    }

    return `${message}: ${reason.length > MAX_REASON_LENGTH ? `${clipText(reason, MAX_REASON_LENGTH)}…` : reason}`;
}

export class JsonRpcError extends Error {
    readonly code: number | null;
    readonly data: unknown;

    constructor(name: string, method: string, error: unknown) {
        super(`${method} failed: ${rpcErrorText(error)}`);
        const detail = isRecord(error) ? error : {};
        this.name = name;
        this.code = typeof detail.code === 'number' ? detail.code : null;
        this.data = detail.data;
    }
}

type Settle = { resolve(value: unknown): void; reject(reason: Error): void; method: string; timer: ReturnType<typeof setTimeout> | null };

/*
 * One child process and JSON-RPC on its stdio: newline-delimited JSON, a request carries an id and
 * gets a result or an error back under the same id, a notification has no id. The child also sends
 * requests of its own, answered with `respond` or `respondError`.
 */
export class JsonRpcTransport {
    private readonly child: ChatChild;
    private readonly options: JsonRpcTransportOptions;
    private readonly pending = new Map<number, Settle>();
    private nextId = 1;
    private closed = false;
    // Set once stdin ended or broke; a write after an EPIPE only raises the next one.
    private inputClosed = false;
    // Set once `kill` sent a signal, which `ChatChild.signaled` does not count.
    private killed = false;

    constructor(options: JsonRpcTransportOptions) {
        this.options = options;

        this.child = new ChatChild({
            command: options.command,
            cwd: options.cwd,
            env: options.env,
            ...(options.spawn ? { spawn: options.spawn } : {}),
            onError: (error) => this.broken(error),
            onExit: (exitCode, stderr, signal = null) => this.handleExit(exitCode, stderr, signal)
        });

        void this.readLines();
    }

    get pid(): number {
        return this.child.pid;
    }

    get alive(): boolean {
        return !this.closed;
    }

    request(method: string, params: unknown, options: JsonRpcRequestOptions = {}): Promise<unknown> {
        const label = this.options.label;
        const timeoutMs = options.timeoutMs === undefined ? this.options.requestTimeoutMs : options.timeoutMs;

        return new Promise((resolve, reject) => {
            if (this.closed) {
                reject(new Error(`${label} is not running`));

                return;
            }

            const id = this.nextId++;
            let timer: ReturnType<typeof setTimeout> | null = null;

            if (timeoutMs !== null) {
                timer = setTimeout(() => {
                    this.pending.delete(id);
                    reject(new AgentTimeoutError(`${method} failed: ${label} did not answer in ${timeoutMs / 1000} seconds`));
                }, timeoutMs);

                timer.unref?.();
            }

            this.pending.set(id, { resolve, reject, method, timer });

            try {
                this.write({ id, method, params });
            } catch (error) {
                if (timer !== null) {
                    clearTimeout(timer);
                }

                this.pending.delete(id);
                reject(error);
            }
        });
    }

    notify(method: string, params: unknown): void {
        this.write({ method, params });
    }

    respond(id: number | string, result: unknown): void {
        this.write({ id, result });
    }

    respondError(id: number | string, code: number, message: string): void {
        this.write({ id, error: { code, message } });
    }

    /* Closes stdin; the child ends on its own once it has nothing more to say. */
    end(): void {
        this.inputClosed = true;

        try {
            this.child.process.stdin.end();
        } catch {
            // Already closed by the other side.
        }
    }

    kill(signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): void {
        this.killed = true;
        this.child.process.kill(signal);
    }

    stop(): void {
        this.end();
        this.child.endAfterGrace();
    }

    dispose(): Promise<void> {
        return this.child.end();
    }

    private write(frame: JsonRpcFrame): void {
        if (this.closed || this.inputClosed) {
            throw new Error(`${this.options.label} stdin is closed`);
        }

        try {
            const framed = this.options.versionField ? { jsonrpc: '2.0', ...frame } : frame;
            this.child.process.stdin.write(`${JSON.stringify(framed)}\n`);
            this.child.process.stdin.flush();
        } catch (error) {
            this.inputClosed = true;

            throw error;
        }
    }

    /* A pipe that failed takes no more writes; a frame a consumer choked on leaves it as it was. */
    private broken(error: unknown): void {
        this.inputClosed = true;
        this.failed(error);
    }

    private failed(error: unknown): void {
        const failure = new Error(`Lost the connection to ${this.options.label}: ${errorText(error)}`);
        this.rejectPending(() => failure);

        try {
            this.options.onError?.(failure);
        } catch (reportError) {
            console.error(`Reporting a ${this.options.label} transport failure failed:`, errorText(reportError));
        }
    }

    private readLine(line: string): void {
        try {
            this.handleLine(line);
        } catch (error) {
            this.failed(error);
        }
    }

    private async readLines(): Promise<void> {
        try {
            await readStreamLines(
                this.child.process.stdout,
                (line) => this.readLine(line),
                () =>
                    this.failed(
                        new Error(`${this.options.label} wrote a frame of more than ${MAX_LINE_LENGTH / 1_000_000} million characters, which was dropped`)
                    )
            );
        } catch (error) {
            if (!this.closed) {
                this.broken(error);
            }
        }
    }

    private handleLine(line: string): void {
        if (this.closed || line.trim() === '') {
            return;
        }

        let frame: unknown;

        try {
            frame = JSON.parse(line);
        } catch {
            return;
        }

        if (!isRecord(frame)) {
            return;
        }

        if (typeof frame.method === 'string') {
            this.deliver(frame);

            return;
        }

        const settle = typeof frame.id === 'number' ? this.pending.get(frame.id) : undefined;

        if (!settle) {
            return;
        }

        this.pending.delete(frame.id as number);

        if (settle.timer !== null) {
            clearTimeout(settle.timer);
        }

        if (frame.error !== undefined) {
            settle.reject(new JsonRpcError(this.options.errorName ?? 'JsonRpcError', settle.method, frame.error));
        } else {
            settle.resolve(frame.result);
        }
    }

    /* A server request the consumer threw on still gets an answer, or the agent waits on it forever. */
    private deliver(message: JsonRpcFrame): void {
        try {
            this.options.onFrame(message);
        } catch (error) {
            if (typeof message.id === 'number' || typeof message.id === 'string') {
                try {
                    this.respondError(message.id, INTERNAL_ERROR, errorText(error));
                } catch {
                    // The pipe is gone, which the throw below reports along with the cause.
                }
            }

            throw error;
        }
    }

    private handleExit(exitCode: number | null, stderr: string | null, signal: string | null): void {
        if (this.closed) {
            return;
        }

        this.closed = true;
        const foreign = this.killed || this.child.signaled ? null : signal;
        const code = exitCode === null ? '' : ` with code ${exitCode}`;
        const ended = foreign === null ? `exited${code}` : `was killed by ${foreign}`;
        // A CLI that exits before it answers says why only on stderr, so a start that fails on it keeps that.
        const said = stderr?.trim() ? `\n\n${stderr.trim()}` : '';
        this.rejectPending((method) => new Error(`${method} failed: ${this.options.label} ${ended}${said}`));
        this.options.onExit(exitCode, stderr, foreign);
    }

    private rejectPending(reason: (method: string) => Error): void {
        for (const settle of this.pending.values()) {
            if (settle.timer !== null) {
                clearTimeout(settle.timer);
            }

            settle.reject(reason(settle.method));
        }

        this.pending.clear();
    }
}

/* Answers a request from the agent for a client that advertises nothing, so the agent gets a refusal and not a silence it would wait on. */
export function refuseRequest(transport: JsonRpcTransport, frame: JsonRpcFrame): void {
    if (frame.id !== undefined && frame.id !== null && transport.alive) {
        transport.respondError(frame.id as number | string, METHOD_NOT_FOUND, `Method not found: ${String(frame.method)}`);
    }
}

/* The error a start fails with after a resume did. One the backend raised itself, such as a missing sign-in, says nothing about the session. */
export function resumeFailure(error: unknown, transport: JsonRpcTransport): unknown {
    const ofSession = error instanceof JsonRpcError || error instanceof AgentTimeoutError || !transport.alive;

    return ofSession && error instanceof Error ? new ResumeFailedError(error) : error;
}
