import { randomUUID } from 'node:crypto';
import { ChatOutputSchemaSchema } from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import { z } from 'zod';
import type { ChatProcess, ChatSpawnOptions, SpawnChatProcess } from '../chat-process.ts';
import { errorText } from '../error-text.ts';
import type { AcpPrintEnd, AcpPrintMode, AcpPrintRequest, AcpPrintUsage } from './acp-print-mode.ts';
import { PrintRun } from './acp-print-run.ts';
import { ACP_AUTH_REQUIRED } from './acp-protocol.ts';
import { refusesSchema } from './acp-structured-output.ts';
import { INTERNAL_ERROR, INVALID_PARAMS, METHOD_NOT_FOUND, type JsonRpcFrame } from './json-rpc-transport.ts';

/* What the backend asks of the stand-in; it is told of no images and no embedded files, so it sends none. */
const PromptSchema = z.object({
    sessionId: z.string(),
    prompt: z.array(
        z.discriminatedUnion('type', [
            z.object({ type: z.literal('text'), text: z.string() }),
            z.object({ type: z.literal('resource_link'), uri: z.string(), name: z.string() })
        ])
    ),
    responseFormat: z.object({ type: z.literal('jsonSchema'), schema: ChatOutputSchemaSchema })
});

interface PrintingAgentOptions {
    name: string;
    mode: AcpPrintMode;
    request: Pick<AcpPrintRequest, 'cwd' | 'additionalDirectories' | 'model' | 'effort' | 'runtimeMode'>;
    // The session the next run continues, asked per run.
    sessionId(): string | null;
    onSession(sessionId: string): void;
    onNote(text: string): void;
    // Before the turn hears of the end: what the run spent, that nobody is signed in, or that its session is gone.
    onUsage(usage: AcpPrintUsage): void;
    onSignedOut(): void;
    onSessionLost(): void;
    // The process of the run, null once it ended.
    onRun(pid: number | null): void;
    spawn?: SpawnChatProcess;
}

/* The launch's command for a run: without what starts the agent over ACP, and with everything else a host put there. */
export function printCommand(command: readonly string[], acpArgs: readonly string[]): string[] {
    const kept = [...command];

    for (const arg of acpArgs) {
        const at = kept.indexOf(arg, 1);

        if (at !== -1) {
            kept.splice(at, 1);
        }
    }

    return kept;
}

/* An agent that speaks ACP with no process behind it until a prompt comes, which runs the agent's print mode once. */
class PrintingAgent implements ChatProcess {
    readonly pid = 0;
    readonly stdout: ReadableStream<Uint8Array>;
    readonly stdin: ChatProcess['stdin'];
    private readonly launch: ChatSpawnOptions;
    private readonly options: PrintingAgentOptions;
    private readonly encoder = new TextEncoder();
    private output!: ReadableStreamDefaultController<Uint8Array>;
    private run: PrintRun | null = null;
    private leaving = false;
    private gone = false;

    constructor(launch: ChatSpawnOptions, options: PrintingAgentOptions) {
        this.launch = launch;
        this.options = options;

        this.stdout = new ReadableStream<Uint8Array>({
            start: (controller) => {
                this.output = controller;
            }
        });

        this.stdin = {
            // The backend writes one whole frame at a time.
            write: (chunk) => this.receive(chunk),
            flush: () => undefined,
            end: () => this.leave()
        };
    }

    /* Ends the run through its own process group, which gets its SIGKILL also when the agent itself left in time. */
    kill(): void {
        this.run?.end();
        this.leave();
    }

    /* Goes once no run is left. */
    private leave(): void {
        this.leaving = true;

        if (this.run !== null || this.gone) {
            return;
        }

        this.gone = true;
        this.output.close();
        // What was said last is read before the exit is heard, as with a real process.
        setImmediate(() => this.launch.onExit(0, null));
    }

    private say(frame: JsonRpcFrame): void {
        if (!this.gone) {
            this.output.enqueue(this.encoder.encode(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`));
        }
    }

    private receive(line: string): void {
        const frame: unknown = JSON.parse(line);

        if (!isRecord(frame)) {
            return;
        }

        const { id, method } = frame;

        switch (method) {
            case 'initialize':
                this.say({
                    id,
                    result: {
                        protocolVersion: 1,
                        agentCapabilities: { sessionCapabilities: { resume: {} }, promptCapabilities: { responseFormat: { jsonSchema: {} } } }
                    }
                });

                break;
            case 'session/new':
                // The run names the session, so this id is only ever said between the backend and this process.
                this.say({ id, result: { sessionId: randomUUID() } });

                break;
            case 'session/resume':
                // Only the run opens the session, and says so if it is gone.
                this.say({ id, result: {} });

                break;
            case 'session/prompt':
                this.prompt(id, frame.params);

                break;
            case 'session/cancel':
                this.run?.cancel();

                break;
            default:
                if (id !== undefined) {
                    this.fail(id, METHOD_NOT_FOUND, `${String(method)} is not part of a print mode`);
                }
        }
    }

    private fail(id: unknown, code: number, message: string): void {
        this.say({ id, error: { code, message } });
    }

    private prompt(id: unknown, params: unknown): void {
        const { options, launch } = this;

        if (this.run !== null) {
            this.fail(id, INTERNAL_ERROR, `${options.name} answers one prompt at a time in this mode`);

            return;
        }

        const asked = PromptSchema.safeParse(params);

        if (!asked.success) {
            this.fail(id, INTERNAL_ERROR, `${options.name} got a prompt its print mode cannot read`);

            return;
        }

        const { sessionId, prompt, responseFormat } = asked.data;

        try {
            const plan = options.mode.run({ ...options.request, sessionId: options.sessionId(), prompt, responseFormat });

            const run = new PrintRun({
                plan,
                command: [...printCommand(launch.command, options.mode.acpArgs), ...plan.args],
                cwd: launch.cwd,
                env: { ...launch.env, ...plan.env },
                ...(options.spawn ? { spawn: options.spawn } : {}),
                onSession: (named) => options.onSession(named),
                onUpdate: (update) => this.say({ method: 'session/update', params: { sessionId, update } }),
                onEnd: (end) => {
                    this.answer(id, end, run.cancelled);
                    this.run = null;
                    options.onRun(null);

                    if (this.leaving) {
                        this.leave();
                    }
                }
            });

            this.run = run;
            options.onRun(run.pid);
            plan.notes?.forEach((note) => options.onNote(note));
        } catch (error) {
            this.fail(id, INTERNAL_ERROR, errorText(error));
        }
    }

    private answer(id: unknown, end: AcpPrintEnd, cancelled: boolean): void {
        const { options } = this;

        if (end.usage !== undefined) {
            options.onUsage(end.usage);
        }

        if ('sessionLost' in end) {
            options.onSessionLost();
        }

        if (cancelled) {
            this.say({ id, result: { stopReason: 'cancelled' } });
        } else if ('signedOut' in end) {
            options.onSignedOut();
            this.fail(id, ACP_AUTH_REQUIRED, `${options.name} is not signed in`);
        } else if ('sessionLost' in end) {
            this.fail(id, INTERNAL_ERROR, `${options.name} could not continue its session`);
        } else if ('error' in end) {
            // The backend reads from the words of this code that it is about the schema.
            const refused = end.schemaRefused === true;
            const message = refused && !refusesSchema(INVALID_PARAMS, end.error) ? `The JSON Schema was refused: ${end.error}` : end.error;
            this.fail(id, refused ? INVALID_PARAMS : INTERNAL_ERROR, message);
        } else {
            this.say({ id, result: { stopReason: end.stopReason, ...('output' in end ? { output: end.output } : {}) } });
        }
    }
}

/* Starts the stand-in where the backend would start the agent. */
export function printingAgent(options: PrintingAgentOptions): SpawnChatProcess {
    return (launch) => new PrintingAgent(launch, options);
}
