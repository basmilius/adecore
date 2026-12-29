import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ChatOutputSchema, ModelSelection, RuntimeMode } from '@adecore/agent-contracts';
import { asError } from '@adecore/utils/errors';
import { z } from 'zod';
import type { ApprovalDecision, BackendHost, BackendLaunch, ChatBackend, TurnInput } from '../backends/backend.ts';
import { jsonAnswer } from '../output-schema.ts';
import {
    ApiLimitError,
    ApiTools,
    CONTINUE_MESSAGE,
    INTERRUPTED,
    apiInstructions,
    endTurn,
    readThread,
    writeThread,
    type ApiHostTools,
    type ToolRounds,
    type TurnEnd
} from './api-chat.ts';
import { apiEffectiveMode, executeApiTool, type ExecuteApiTool } from './api-tools.ts';
import { readChatCompletionsStream, type ChatCompletionsReply, type ChatCompletionsTokens } from './chat-completions-stream.ts';
import { readProjectInstructions } from './project-instructions.ts';
import { refusesSchema } from './schema-refusal.ts';

const MessageSchema = z.object({
    role: z.enum(['user', 'assistant', 'tool']),
    content: z.string(),
    reasoning_content: z.string().optional(),
    tool_call_id: z.string().optional(),
    tool_calls: z
        .array(
            z.object({
                id: z.string(),
                type: z.literal('function'),
                function: z.object({ name: z.string(), arguments: z.string() })
            })
        )
        .optional()
});
type Message = z.infer<typeof MessageSchema>;

// A request that streams nothing for this long is not coming back.
const REQUEST_TIMEOUT_MS = 180_000;

/* The API turned down the schema a turn has to answer in, so no message in this schema can work on this model. */
class SchemaRefusedError extends Error {}

interface IdleTimeout {
    signal: AbortSignal;
    /** Starts the wait over. */
    restart(): void;
    /** A stream that passes its chunks on and starts the wait over at each one. */
    watch(): TransformStream<Uint8Array, Uint8Array>;
    stop(): void;
}

/* Aborts once nothing arrived for `ms`, counted from the last chunk and not from the request: a long answer that keeps streaming is alive. */
function idleTimeout(ms: number): IdleTimeout {
    const controller = new AbortController();
    const expire = (): void => controller.abort(new DOMException('The request timed out.', 'TimeoutError'));
    let timer = setTimeout(expire, ms);

    const restart = (): void => {
        clearTimeout(timer);
        timer = setTimeout(expire, ms);
    };

    return {
        signal: controller.signal,
        restart,
        watch: () =>
            new TransformStream({
                transform(chunk, output) {
                    restart();
                    output.enqueue(chunk);
                }
            }),
        stop: () => clearTimeout(timer)
    };
}

/* What `work` comes to, unless a stop or the time a request may take ends the wait first. */
async function untilAborted<Value>(work: () => Value | Promise<Value>, signal: AbortSignal): Promise<Value> {
    signal.throwIfAborted();
    let stop = (): void => undefined;

    const stopped = new Promise<never>((_resolve, reject) => {
        stop = () => reject(asError(signal.reason));
        signal.addEventListener('abort', stop, { once: true });
    });

    try {
        return await Promise.race([work(), stopped]);
    } finally {
        signal.removeEventListener('abort', stop);
    }
}

/** One request a chat made, with the tokens the API counted for it. */
export interface ChatCompletionsUsage extends ChatCompletionsTokens {
    model: string;
    session: string;
    cwd: string;
}

/** The sentences a person reads that name what to do in the host, beside the ones the backend writes itself. */
interface ChatCompletionsWords {
    /** Why a chat does not start without a key. */
    noKey: string;

    /** Why a chat does not start on a model the catalog does not know. */
    unknownModel: string;

    /** Why a turn ends once the key is gone. */
    disconnected: string;

    /** The error of a turn that failed on anything that is not a sentence of the backend's own. */
    failed: string;

    /** The description on an approval card. */
    approval: string;
}

export interface ChatCompletionsSpec {
    /**
     * The API as a person reads it. Every error the backend writes starts with it, and only such an error and
     * `words.disconnected` reach the person as they are.
     */
    name: string;

    /** The base URL. A request goes to `<url>/chat/completions` and follows no redirect. */
    url: string;

    request(url: string, init: RequestInit): Promise<Response>;

    /** Sent as a bearer token, read before every request; empty means none is set. */
    apiKey(): string;

    /** The folder that keeps each chat's thread as `<session id>.json`. */
    directory(): string;

    catalog: {
        resolveModel(name: string): string | null;
        contextWindowFor(selection: ModelSelection): number | null;
    };

    /** Whether the model takes tools; one that does not is offered none. */
    supportsTools(model: string): boolean;

    /** Read as each run starts, so a change holds from the next message. */
    toolRounds(): ToolRounds;

    /**
     * The error for a status that is not ok. Never build it from the body, which may quote the request and with it the key.
     * An `ApiLimitError` ends the turn on its limit. A 429 is often only a short rate limit, so look at what is left
     * of the plan before you call it a usage limit.
     */
    httpError(status: number): Error | Promise<Error>;

    /** The tokens of every request that reported them, awaited before a stop can end the turn. */
    onUsage?(usage: ChatCompletionsUsage): Promise<void>;

    hostTools?(launch: BackendLaunch, host: BackendHost): ApiHostTools | null;

    words: ChatCompletionsWords;
}

/* A chat on an API that keeps no conversation, so the thread is a file the backend writes after every step. */
export class ChatCompletionsBackend implements ChatBackend {
    readonly pid = null;
    private opened = false;
    private disposed = false;
    private controller: AbortController | null = null;
    private work: Promise<void> | null = null;
    private messages: Message[] = [];
    private projectInstructions: string | null = null;
    private readonly sessionId: string;
    private readonly path: string;
    private readonly launch: BackendLaunch;
    private readonly host: BackendHost;
    private readonly spec: ChatCompletionsSpec;
    private readonly tools: ApiTools;
    private readonly mode: RuntimeMode;

    constructor(launch: BackendLaunch, host: BackendHost, spec: ChatCompletionsSpec, executeTool: ExecuteApiTool = executeApiTool) {
        this.launch = launch;
        this.host = host;
        this.spec = spec;
        // A change of mode restarts the backend, so the mode it started with holds for its whole life.
        this.mode = apiEffectiveMode(launch.runtimeMode);

        this.tools = new ApiTools({
            launch,
            host,
            mode: this.mode,
            approval: spec.words.approval,
            executeTool,
            hostTools: spec.hostTools?.(launch, host) ?? null
        });

        this.sessionId = launch.resume ?? randomUUID();

        if (!z.string().uuid().safeParse(this.sessionId).success) {
            throw new Error(`Invalid ${spec.name} session id.`);
        }

        this.path = join(spec.directory(), `${this.sessionId}.json`);
    }

    get running(): boolean {
        return this.opened;
    }

    async start(): Promise<void> {
        if (this.opened) {
            return;
        }

        this.disposed = false;

        if (!this.spec.apiKey()) {
            throw new Error(this.spec.words.noKey);
        }

        if (!this.spec.catalog.resolveModel(this.launch.selection.model)) {
            throw new Error(this.spec.words.unknownModel);
        }

        if (this.launch.resume) {
            this.messages = await readThread(this.path, z.array(MessageSchema), this.spec.name);
            this.repairPendingTools();
        }

        // Read once: a system prompt that changes under a running chat costs its prompt cache.
        this.projectInstructions = this.launch.projectConfig === false ? null : await readProjectInstructions(this.launch.cwd);

        // Closed while the files were read.
        if (this.disposed) {
            return;
        }

        this.opened = true;

        this.host.onEvent({
            type: 'session',
            agentSessionId: this.sessionId,
            model: this.launch.selection.model,
            effectiveRuntimeMode: this.mode,
            permissionMode: this.mode
        });
    }

    sendTurn(input: TurnInput): void {
        if (!this.opened || this.controller) {
            throw new Error(`${this.spec.name} is not ready for a new turn.`);
        }

        if (input.attachments.length || input.skills.length || input.mentions.length) {
            this.host.onEvent({
                type: 'turn.done',
                state: 'error',
                costUsd: 0,
                error: `${this.spec.name} currently accepts text and project tools. Attachments and skill chips are unavailable.`
            });

            return;
        }

        const controller = new AbortController();
        this.controller = controller;
        this.work = this.run(input, controller);
    }

    private async run(input: TurnInput, controller: AbortController): Promise<void> {
        const { name } = this.spec;
        let end: TurnEnd = {};

        try {
            this.messages.push({ role: 'user', content: [input.preamble, input.text].filter(Boolean).join('\n\n') });
            await this.save();
            const limits = this.spec.toolRounds();
            const rounds = limits.roundsPerRun * limits.runs;

            for (let round = 0; round < rounds; round++) {
                controller.signal.throwIfAborted();

                if (round > 0 && round % limits.roundsPerRun === 0) {
                    this.host.onEvent({ type: 'note', level: 'info', text: `Continuing after ${round} tool rounds.` });
                    this.messages.push({ role: 'user', content: CONTINUE_MESSAGE });
                    await this.save();
                }

                // The schema goes with every round, tools and all: which one is the last shows only once its answer asks for no tool.
                const { answer, refused } = await this.exchange(randomUUID(), input.outputSchema, controller.signal);
                this.messages.push(answer);
                await this.save();

                if (!answer.tool_calls?.length) {
                    end = input.outputSchema === undefined || refused ? {} : { answer: jsonAnswer(answer.content) };

                    return;
                }

                for (const call of answer.tool_calls) {
                    const { output } = await this.tools.run(call.function.name, call.function.arguments, controller.signal);
                    this.messages.push({ role: 'tool', tool_call_id: call.id, content: output });
                    await this.save();
                }
            }

            throw new Error(`${name} reached ${rounds} tool rounds. Send another message to continue.`);
        } catch (error) {
            const failure = this.sentenceOf(error) ?? this.spec.words.failed;

            if (error instanceof ApiLimitError) {
                end = { failure, cause: { kind: 'limit', limit: error.limit } };
            } else {
                end = error instanceof SchemaRefusedError ? { failure, cause: { kind: 'schema-refused' } } : { failure };
            }
        } finally {
            this.repairPendingTools();

            try {
                await this.save();
            } catch (error) {
                // Without a cause: waiting for a limit to pass does not help a conversation that cannot be kept.
                end = { failure: this.sentenceOf(error) ?? `${name} could not save this conversation.` };
            }

            this.controller = null;
            endTurn(this.host, controller, end);
        }
    }

    /* What an error says when the backend or the host wrote it. Never a fetch error or a raw remote body: these can contain credentials. */
    private sentenceOf(error: unknown): string | null {
        const { name, words } = this.spec;

        return error instanceof Error && (error.message.startsWith(name) || error.message === words.disconnected) ? error.message : null;
    }

    /* One request of a round, streamed into the thread under `ref`, with the tokens it spent logged before a stop can end the turn. */
    private async exchange(ref: string, outputSchema: ChatOutputSchema | undefined, signal: AbortSignal): Promise<ChatCompletionsReply> {
        const idle = idleTimeout(REQUEST_TIMEOUT_MS);

        try {
            return await this.stream(ref, outputSchema, signal, idle);
        } finally {
            idle.stop();
        }
    }

    private async stream(ref: string, outputSchema: ChatOutputSchema | undefined, signal: AbortSignal, idle: IdleTimeout): Promise<ChatCompletionsReply> {
        const key = this.spec.apiKey();
        const { model } = this.launch.selection;

        if (!key) {
            throw new Error(this.spec.words.disconnected);
        }

        const ended = AbortSignal.any([signal, idle.signal]);

        const response = await this.spec.request(`${this.spec.url}/chat/completions`, {
            method: 'POST',
            redirect: 'error',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
            signal: ended,
            body: JSON.stringify({
                model,
                stream: true,
                // The API sends the counts of a streamed request only when asked, and both the context meter and a usage log read them.
                stream_options: { include_usage: true },
                messages: [{ role: 'system', content: apiInstructions(this.launch, this.projectInstructions) }, ...this.messages],
                ...(this.spec.supportsTools(model) ? { tools: (await this.tools.definitions()).map((tool) => ({ type: 'function', function: tool })) } : {}),
                // Without `strict` an API may treat the schema as a hint.
                ...(outputSchema === undefined
                    ? {}
                    : { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: outputSchema } } })
            })
        });

        if (!response.ok) {
            // The status came, so what is read or asked about it gets a full wait of its own.
            idle.restart();

            if (outputSchema !== undefined && (await refusesSchema(response, signal))) {
                throw new SchemaRefusedError(
                    `${this.spec.name} did not take the JSON Schema for this answer (HTTP ${response.status}). The model may not support one, or not everything this one uses.`
                );
            }

            // The host may ask the API for more before it answers.
            throw await untilAborted(() => this.spec.httpError(response.status), ended);
        }

        if (!response.body) {
            throw new Error(`${this.spec.name} returned an empty response.`);
        }

        let counted: ChatCompletionsTokens | null = null;

        const reply = await readChatCompletionsStream(response.body.pipeThrough(idle.watch()), this.spec.name, {
            onText: (text) => this.host.onEvent({ type: 'text.delta', ref, text }),
            onThinking: (text) => this.host.onEvent({ type: 'thinking.delta', ref: `${ref}-thinking`, text }),
            onUsage: (usage) => {
                counted = usage;

                this.host.onEvent({
                    type: 'usage',
                    contextTokens: usage.prompt,
                    contextWindow: this.spec.catalog.contextWindowFor(this.launch.selection) ?? undefined
                });
            }
        });

        if (counted !== null) {
            await this.spec.onUsage?.({ model, session: this.sessionId, cwd: this.launch.cwd, ...(counted as ChatCompletionsTokens) });
        }

        signal.throwIfAborted();
        const { answer } = reply;

        if (answer.content) {
            this.host.onEvent({ type: 'text.done', ref, text: answer.content });
        }

        if (answer.reasoning_content) {
            this.host.onEvent({ type: 'thinking.done', ref: `${ref}-thinking`, text: answer.reasoning_content });
        }

        return reply;
    }

    /* A crash may leave assistant calls without results; the ones that came stay and the rest read as interrupted. */
    private repairPendingTools(): void {
        const repaired: Message[] = [];

        for (let index = 0; index < this.messages.length; index++) {
            const message = this.messages[index]!;
            repaired.push(message);

            if (!message.tool_calls?.length) {
                continue;
            }

            const results: Message[] = [];

            while (this.messages[index + 1]?.role === 'tool') {
                results.push(this.messages[++index]!);
            }

            for (const call of message.tool_calls) {
                repaired.push(results.find((result) => result.tool_call_id === call.id) ?? { role: 'tool', tool_call_id: call.id, content: INTERRUPTED });
            }
        }

        this.messages = repaired;
    }

    private save(): Promise<void> {
        return writeThread(this.path, this.messages, this.spec.name);
    }

    compact(): void {
        throw new Error(`${this.spec.name} context compaction is unavailable. Start a new chat.`);
    }

    interrupt(): void {
        this.controller?.abort();
    }

    respondApproval(id: string, decision: ApprovalDecision): boolean {
        return this.tools.respondApproval(id, decision);
    }

    respondQuestion(id: string, answers: Record<string, string>): boolean {
        return this.tools.respondQuestion(id, answers);
    }

    declineRequest(id: string): boolean {
        return this.tools.declineRequest(id);
    }

    stop(): void {
        this.interrupt();
    }

    async dispose(): Promise<void> {
        this.disposed = true;
        this.interrupt();
        await this.work;
        await this.tools.close();
        this.opened = false;
        this.host.onEvent({ type: 'exit', exitCode: 0 });
    }
}

/**
 * A chat on an API that speaks OpenAI's streamed `/chat/completions`: the thread is a file of its own, the
 * project tools wait for approval as far as the runtime mode says, and a run of tool rounds is cut at `toolRounds`.
 */
export function createChatCompletionsBackend(spec: ChatCompletionsSpec): (launch: BackendLaunch, host: BackendHost) => ChatBackend {
    return (launch, host) => new ChatCompletionsBackend(launch, host, spec);
}
