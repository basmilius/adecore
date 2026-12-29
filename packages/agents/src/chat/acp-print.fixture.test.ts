import type { ChatOutputSchema, ChatTurnItem, RuntimeMode } from '@adecore/agent-contracts';
import type { AcpUsageReport } from '../backends/acp-backend.ts';
import { QWEN_PRINT } from '../backends/qwen-print.ts';
import type { ChatProcess, ChatSpawnOptions } from '../chat-process.ts';
import { createAcpProvider, type AcpProviderSpec } from '../providers/acp-provider.ts';
import { agentDefaultCatalog } from '../providers/acp-vendors.ts';
import { fakeAcpWith, type FakeAcpOptions } from '../testing/fake-acp.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { chatWatch, info } from './chat-session.fixture.test.ts';
import { ChatSession } from './chat-session.ts';

export const COUNT: ChatOutputSchema = { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'] };
export const SESSION = 'printed-session';

/* One run of the print mode, which a test answers by hand once it has read its prompt. */
export interface Run {
    argv: string[];
    env: Record<string, string>;
    stdin: string;
    // The processes of the ACP agent that still ran when this one started.
    besides: number;
    signals: string[];
    say(message: unknown): void;
    // Writes to stderr while the run goes on.
    warn(text: string): void;
    exit(code: number | null, stderr?: string): void;
}

export function result(fields: Record<string, unknown>): Record<string, unknown> {
    return { type: 'result', session_id: SESSION, is_error: false, usage: { input_tokens: 9, output_tokens: 3, total_tokens: 12 }, ...fields };
}

export function failure(terminal: string, message = 'it failed'): Record<string, unknown> {
    return result({ is_error: true, terminal_reason: terminal, error: { message } });
}

/* A chat on an agent whose ACP process is the fake one, and whose print mode the test plays. */
export function qwenChat(
    options: {
        acp?: FakeAcpOptions;
        spec?: Partial<AcpProviderSpec>;
        runtimeMode?: RuntimeMode;
        instructions?: string;
        answer?(run: Run): void;
        onAgentExit?(): void;
    } = {}
) {
    const agent = inProcess(fakeAcpWith(options.acp ?? {}));
    const runs: Run[] = [];
    const waiting: Array<(run: Run) => void> = [];
    const usage: AcpUsageReport[] = [];
    let agents = 0;

    const spawnRun = ({ command, env, onExit }: ChatSpawnOptions): ChatProcess => {
        const encoder = new TextEncoder();
        let out!: ReadableStreamDefaultController<Uint8Array>;
        let err!: ReadableStreamDefaultController<Uint8Array>;
        let gone = false;

        const exit = (code: number | null, stderr = ''): void => {
            if (!gone) {
                gone = true;
                err.enqueue(encoder.encode(stderr));
                err.close();
                out.close();
                setImmediate(() => onExit(code, code === null ? 'SIGTERM' : null));
            }
        };

        const run: Run = {
            argv: command.slice(1),
            env,
            stdin: '',
            besides: agents,
            signals: [],
            say: (message) => out.enqueue(encoder.encode(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`)),
            warn: (text) => err.enqueue(encoder.encode(text)),
            exit
        };

        return {
            // No process has it, since the end of a run signals its group.
            pid: 99_999_999,
            stdin: {
                write: (chunk) => {
                    run.stdin += chunk;
                },
                flush: () => undefined,
                end: () => {
                    runs.push(run);
                    waiting.shift()?.(run);
                    options.answer?.(run);
                }
            },
            stdout: new ReadableStream({ start: (controller) => void (out = controller) }),
            stderr: new ReadableStream({ start: (controller) => void (err = controller) }),
            kill: (signal) => {
                run.signals.push(signal);
                exit(null);
            }
        };
    };

    const provider = createAcpProvider({
        kind: 'qwen',
        name: 'Qwen Code',
        command: 'qwen',
        args: ['--acp'],
        catalog: agentDefaultCatalog(),
        model: () => null,
        print: QWEN_PRINT,
        onUsage: (report) => usage.push(report),
        ...options.spec
    });

    const watch = chatWatch();

    const session = new ChatSession({
        info: info({ provider: 'qwen', selection: provider.catalog.normalize(undefined), runtimeMode: options.runtimeMode ?? 'supervised' }),
        items: [],
        env: () => ({}),
        ...(options.instructions === undefined ? {} : { instructions: () => options.instructions! }),
        emit: watch.look,
        persist: () => undefined,
        persistSoon: () => undefined,
        provider,
        spawn: (launch) => {
            if (!launch.command.includes('--acp')) {
                return spawnRun(launch);
            }

            agents += 1;

            return agent.spawn({
                ...launch,
                onExit: (code, signal) => {
                    agents -= 1;
                    options.onAgentExit?.();
                    launch.onExit(code, signal);
                }
            });
        }
    });

    const turns = (): ChatTurnItem[] => session.thread.list().filter((item): item is ChatTurnItem => item.kind === 'turn');

    const settled = async (): Promise<ChatTurnItem> => {
        await watch.until(() => session.info.activeTurnId === null);

        return turns().at(-1)!;
    };

    return {
        provider,
        session,
        agent,
        runs,
        usage,
        settled,
        nextRun: () => new Promise<Run>((resolve) => waiting.push(resolve)),
        notes: () => session.thread.list().flatMap((item) => (item.kind === 'note' ? [item.text] : [])),
        ask: (text: string, outputSchema?: ChatOutputSchema): Promise<ChatTurnItem> => {
            session.send(text, outputSchema === undefined ? {} : { outputSchema });

            return settled();
        }
    };
}

/* Ends every run with this answer, in the session it continued. */
export function answers(...messages: unknown[]): (run: Run) => void {
    return (run) => {
        const resumed = run.argv.find((arg) => arg.startsWith('--resume='))?.slice('--resume='.length);

        for (const message of messages) {
            run.say(resumed === undefined || typeof message !== 'object' ? message : { ...message, session_id: resumed });
        }

        run.exit(0);
    };
}
