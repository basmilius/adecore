import { isRecord } from '@adecore/utils/record';
import { parseInitialize, type AcpAgentCapabilities } from './acp-protocol.ts';
import { announcedFormats, idleOutput } from './acp-structured-output.ts';
import { JsonRpcError, type JsonRpcTransport } from './json-rpc-transport.ts';

type AcpVersion = 1 | 2;

// What `initialize` asks for. An agent answers with the newest version it speaks, which may be the older one.
const ACP_NEWEST_VERSION: AcpVersion = 2;

/* How a client names itself in `initialize`. */
export interface AcpClientName {
    name: string;
    title: string;
    version: string;
}

interface AcpHandshake {
    version: AcpVersion;
    capabilities: AcpAgentCapabilities;
}

/*
 * The `initialize` of one version. The one for version 2 carries the keys of version 1 beside its own (`clientInfo`
 * beside `info`, `clientCapabilities` beside `capabilities`), so an agent that speaks only version 1 reads what it knows.
 */
function initializeParams(version: AcpVersion, client: AcpClientName, meta?: Record<string, unknown>): Record<string, unknown> {
    const extra = meta === undefined ? {} : { _meta: meta };

    // A sign-in a person runs in a terminal is one the host can offer, so the agent is asked to list those too.
    const older = {
        protocolVersion: version,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, subagents: {}, auth: { terminal: true }, ...extra },
        clientInfo: client
    };

    return version === 1 ? older : { ...older, info: client, capabilities: { auth: { terminal: {} }, ...extra } };
}

function given(value: unknown): boolean {
    return value !== undefined && value !== null;
}

/* A version 2 `initialize` response in the shape of version 1, which is the one `parseInitialize` reads. */
function initializeV1(result: unknown): unknown {
    const response = isRecord(result) ? result : {};
    const capabilities = isRecord(response.capabilities) ? response.capabilities : {};
    const session = isRecord(capabilities.session) ? capabilities.session : {};
    const prompt = isRecord(session.prompt) ? session.prompt : {};
    const mcp = isRecord(session.mcp) ? session.mcp : {};
    const methods: unknown[] = Array.isArray(response.authMethods) ? response.authMethods : [];

    return {
        protocolVersion: response.protocolVersion,
        agentInfo: response.info,
        agentCapabilities: {
            loadSession: false,
            promptCapabilities: { image: given(prompt.image), embeddedContext: given(prompt.embeddedContext), ...announcedFormats(prompt) },
            mcpCapabilities: { http: given(mcp.http), sse: false },
            sessionCapabilities: {
                // Every agent of version 2 resumes and closes a session, so neither is a capability there.
                resume: {},
                close: {},
                ...(given(session.delete) ? { delete: {} } : {}),
                ...(given(session.fork) ? { fork: {} } : {}),
                ...(given(session.additionalDirectories) ? { additionalDirectories: {} } : {})
            }
        },
        authMethods: methods.map((method) => (isRecord(method) ? { ...method, id: method.methodId } : method))
    };
}

/*
 * Runs `initialize`: asks for the newest version and takes the one the agent answers with. An agent that refuses the
 * request itself is asked once more in the plain form of version 1.
 */
export async function acpInitialize(
    transport: JsonRpcTransport,
    agentName: string,
    client: AcpClientName,
    meta?: Record<string, unknown>
): Promise<AcpHandshake> {
    let result: unknown;

    try {
        result = await transport.request('initialize', initializeParams(ACP_NEWEST_VERSION, client, meta));
    } catch (error) {
        if (!(error instanceof JsonRpcError)) {
            throw error;
        }

        result = await transport.request('initialize', initializeParams(1, client, meta));
    }

    const answered = isRecord(result) ? result.protocolVersion : undefined;

    if (answered === 2) {
        return { version: 2, capabilities: parseInitialize(initializeV1(result)) };
    }

    const capabilities = parseInitialize(result);

    if (capabilities.protocolVersion !== 1) {
        throw new Error(`${agentName} speaks ACP version ${capabilities.protocolVersion}; only versions 1 and ${ACP_NEWEST_VERSION} are supported`);
    }

    return { version: 1, capabilities };
}

function optionV1(option: unknown): unknown {
    return isRecord(option) && typeof option.configId === 'string' ? { ...option, id: option.configId } : option;
}

/* A response that names a session's config options, with each option's id under the key version 1 has it. */
export function sessionV1(result: unknown): unknown {
    return isRecord(result) && Array.isArray(result.configOptions) ? { ...result, configOptions: result.configOptions.map(optionV1) } : result;
}

function textOf(entry: unknown): string | null {
    if (!isRecord(entry) || entry.type !== 'content' || !isRecord(entry.content)) {
        return null;
    }

    return entry.content.type === 'text' && typeof entry.content.text === 'string' ? entry.content.text : null;
}

function textEntry(text: string): unknown {
    return { type: 'content', content: { type: 'text', text } };
}

/* What a session said it does now, where an update of version 2 carries that. */
export type AcpTurnState = { state: 'running' } | { state: 'idle'; result: AcpIdleResult };

export interface AcpIdleResult {
    stopReason: string;
    usage?: unknown;
    // The JSON-RPC error object the stop reason `error` may carry.
    error?: unknown;
}

interface AcpHeard {
    sessionId: string | null;
    // The update as version 1 would have sent it: none, one, or one per tool call it changes.
    updates: unknown[];
    state: AcpTurnState | null;
}

/*
 * Turns what one session sends over version 2 into the frames of version 1, so one reader serves both. Version 2 sends a
 * message whole as well as in chunks, a call's content piece by piece, a command's output under its terminal and never
 * under the call, and ends a turn with a `state_update` where version 1 answers the prompt.
 */
class AcpV2Session {
    // The messages whose chunks came by, which the whole message then only repeats.
    private readonly streamed = new Set<string>();
    // The text of each message that came whole, since a later one of the same id may carry more of it.
    private readonly whole = new Map<string, string>();
    // What each open call carries, as the agent built it up.
    private readonly content = new Map<string, unknown[]>();
    private readonly settled = new Set<string>();
    private readonly terminals = new Map<string, { decoder: TextDecoder; text: string }>();
    private asked = 0;

    update(params: unknown): AcpHeard {
        const frame = isRecord(params) ? params : {};
        const update = isRecord(frame.update) ? frame.update : null;
        const sessionId = typeof frame.sessionId === 'string' ? frame.sessionId : null;

        if (update === null || sessionId === null) {
            return { sessionId, updates: [params], state: null };
        }

        const heard = (updates: Array<Record<string, unknown>>, state: AcpTurnState | null = null): AcpHeard => ({
            sessionId,
            updates: updates.map((fields) => ({ ...frame, update: fields })),
            state
        });

        switch (update.sessionUpdate) {
            case 'user_message_chunk':
            case 'agent_message_chunk':
            case 'agent_thought_chunk':
                if (typeof update.messageId === 'string') {
                    this.streamed.add(`${update.sessionUpdate}:${update.messageId}`);
                }

                return heard([update]);
            case 'agent_message':
            case 'agent_thought':
                return heard(this.message(`${update.sessionUpdate}_chunk`, update));
            case 'user_message':
                return heard([]);
            case 'state_update':
                return heard([update], this.state(update));
            case 'tool_call_update':
                return heard(this.toolCall(update));
            case 'tool_call_content_chunk':
                return heard(this.contentChunk(update));
            case 'terminal_update':
            case 'terminal_output_chunk':
                return heard(this.terminal(update));
            case 'config_option_update':
                return heard([sessionV1(update) as Record<string, unknown>]);
            default:
                return heard([update]);
        }
    }

    /* A message that came whole, as the chunk of it the thread has not heard yet. */
    private message(chunk: string, update: Record<string, unknown>): Array<Record<string, unknown>> {
        const key = `${chunk}:${String(update.messageId)}`;
        const blocks: unknown[] = Array.isArray(update.content) ? update.content : [];

        if (this.streamed.has(key)) {
            return [];
        }

        const text = blocks.map((block) => (isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : '')).join('');
        const before = this.whole.get(key) ?? '';
        const rest = text.startsWith(before) ? text.slice(before.length) : '';
        this.whole.set(key, text);

        return rest === '' ? [] : [{ sessionUpdate: chunk, messageId: update.messageId, content: { type: 'text', text: rest } }];
    }

    private state(update: Record<string, unknown>): AcpTurnState | null {
        if (update.state === 'running') {
            return { state: 'running' };
        }

        if (update.state !== 'idle') {
            return null;
        }

        this.streamed.clear();
        this.whole.clear();

        for (const toolCallId of this.settled) {
            this.content.delete(toolCallId);
        }

        this.settled.clear();

        for (const terminalId of this.terminals.keys()) {
            if (this.callsOf(terminalId).length === 0) {
                this.terminals.delete(terminalId);
            }
        }

        return {
            state: 'idle',
            result: {
                stopReason: typeof update.stopReason === 'string' ? update.stopReason : 'end_turn',
                ...(given(update.usage) ? { usage: update.usage } : {}),
                ...(given(update.error) ? { error: update.error } : {}),
                ...idleOutput(update)
            }
        };
    }

    private toolCall(update: Record<string, unknown>): Array<Record<string, unknown>> {
        const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : null;

        if (toolCallId === null) {
            return [update];
        }

        if (Array.isArray(update.content)) {
            this.content.set(toolCallId, [...update.content]);
        }

        if (update.status === 'completed' || update.status === 'failed') {
            this.settled.add(toolCallId);
        }

        return [this.content.has(toolCallId) ? { ...update, content: this.contentV1(toolCallId) } : update];
    }

    private contentChunk(update: Record<string, unknown>): Array<Record<string, unknown>> {
        const toolCallId = typeof update.toolCallId === 'string' ? update.toolCallId : null;

        if (toolCallId === null) {
            return [];
        }

        const entries = this.content.get(toolCallId) ?? [];
        const last = textOf(entries.at(-1));
        const more = textOf(update.content);

        // Pieces of one text are one text, where separate entries would each read as a line of their own.
        if (last !== null && more !== null) {
            entries[entries.length - 1] = textEntry(last + more);
        } else {
            entries.push(update.content);
        }

        this.content.set(toolCallId, entries);

        return [{ sessionUpdate: 'tool_call_update', toolCallId, content: this.contentV1(toolCallId) }];
    }

    /* A terminal's output, whole or the next piece of it, as an update of every call that shows that terminal. */
    private terminal(update: Record<string, unknown>): Array<Record<string, unknown>> {
        const terminalId = typeof update.terminalId === 'string' ? update.terminalId : null;

        if (terminalId === null) {
            return [];
        }

        const whole = update.sessionUpdate === 'terminal_update' && isRecord(update.output) ? update.output.data : undefined;
        const piece = update.sessionUpdate === 'terminal_output_chunk' ? update.data : undefined;

        if (typeof whole === 'string') {
            const decoder = new TextDecoder();
            this.terminals.set(terminalId, { decoder, text: decoder.decode(Buffer.from(whole, 'base64'), { stream: true }) });
        } else if (typeof piece === 'string') {
            const terminal = this.terminals.get(terminalId) ?? { decoder: new TextDecoder(), text: '' };
            // Each piece is base64 of its own bytes, and a character may be split over two of them.
            terminal.text += terminal.decoder.decode(Buffer.from(piece, 'base64'), { stream: true });
            this.terminals.set(terminalId, terminal);
        } else {
            return [];
        }

        return this.callsOf(terminalId).map((toolCallId) => ({ sessionUpdate: 'tool_call_update', toolCallId, content: this.contentV1(toolCallId) }));
    }

    private callsOf(terminalId: string): string[] {
        return [...this.content]
            .filter(([, entries]) => entries.some((entry) => isRecord(entry) && entry.type === 'terminal' && entry.terminalId === terminalId))
            .map(([toolCallId]) => toolCallId);
    }

    /* A call's content with each terminal replaced by what that terminal wrote so far. */
    private contentV1(toolCallId: string): unknown[] {
        return (this.content.get(toolCallId) ?? []).flatMap((entry) => {
            if (!isRecord(entry) || entry.type !== 'terminal') {
                return [entry];
            }

            const text = typeof entry.terminalId === 'string' ? (this.terminals.get(entry.terminalId)?.text ?? '') : '';

            return text === '' ? [] : [textEntry(text)];
        });
    }

    /*
     * A permission request with its subject as the tool call version 1 asks about. A command with no call of its own, and
     * a request with no subject at all, get a call under an id made here, so the thread has a row to hang the question on.
     */
    permission(params: unknown): unknown {
        if (!isRecord(params) || isRecord(params.toolCall)) {
            return params;
        }

        const subject = isRecord(params.subject) ? params.subject : {};
        const title = typeof params.title === 'string' ? params.title : null;

        if (subject.type === 'tool_call' && isRecord(subject.toolCall)) {
            const [toolCall] = this.toolCall({ ...subject.toolCall, title: subject.toolCall.title ?? title });

            return { ...params, toolCall };
        }

        const toolCallId = typeof subject.toolCallId === 'string' ? subject.toolCallId : `permission-${++this.asked}`;

        if (subject.type === 'command') {
            return { ...params, toolCall: { toolCallId, title, kind: 'execute', rawInput: { command: subject.command, cwd: subject.cwd } } };
        }

        return { ...params, toolCall: { toolCallId, title, kind: 'other' } };
    }
}

/* Every session on one connection, each read by itself: a subagent that goes idle leaves the messages of its parent open. */
export class AcpV2Sessions {
    private readonly sessions = new Map<string, AcpV2Session>();

    update(params: unknown): AcpHeard {
        return this.of(params).update(params);
    }

    permission(params: unknown): unknown {
        return this.of(params).permission(params);
    }

    private of(params: unknown): AcpV2Session {
        const sessionId = isRecord(params) ? String(params.sessionId) : '';
        const session = this.sessions.get(sessionId) ?? new AcpV2Session();
        this.sessions.set(sessionId, session);

        return session;
    }
}
