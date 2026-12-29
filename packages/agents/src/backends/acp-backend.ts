import { readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
    attachmentImageMime,
    type AgentKind,
    type ChatAttachment,
    type ChatOutputSchema,
    type ChatTurnLimit,
    type ModelSelection,
    type RuntimeMode
} from '@adecore/agent-contracts';
import { isWithin } from '@adecore/utils/path';
import { isRecord } from '@adecore/utils/record';
import { ChatError } from '../chat-error.ts';
import { systemClock, type Clock } from '../clock.ts';
import { errorText } from '../error-text.ts';
import { MODE_ORDER } from '../modes.ts';
import { certainlyWithin, strayPath } from './acp-paths.ts';
import {
    ACP_AUTH_REQUIRED,
    AcpProtocol,
    acpErrorLimit,
    acpStopWords,
    autoAllows,
    configStateOf,
    COPILOT_CLIENT_META,
    COPILOT_SESSION_EVENT,
    copilotForegroundOf,
    GROK_INTERJECT,
    GROK_QUESTION_METHODS,
    GROK_SESSION_NOTIFICATION,
    interjectionQueued,
    isReplayed,
    parseSessionInfo,
    promptUsageOf,
    resolveAcpMode,
    runtimeModeOf,
    sessionIdOf,
    sessionUpdateOf,
    WRITING_KINDS,
    type AcpAgentCapabilities,
    type AcpAnswer,
    type AcpAuthMethod,
    type AcpModeMap,
    type AcpPermission,
    type AcpPermissionRequest,
    type AcpQuestion,
    type AcpSessionInfo,
    type AcpThoughtLevel,
    type AcpTurnUsage
} from './acp-protocol.ts';
import { soleAgentSignIn } from './acp-sign-in.ts';
import { refusesSchema, schemaRoute, type AcpOwnSchemas, type AcpSchemaRoute } from './acp-structured-output.ts';
import { AcpSubagents } from './acp-subagents.ts';
import { acpInitialize, AcpV2Sessions, sessionV1, type AcpIdleResult, type AcpTurnState } from './acp-versions.ts';
import type {
    ApprovalDecision,
    BackendChange,
    BackendEvent,
    BackendHost,
    BackendInterrupt,
    BackendLaunch,
    ChatBackend,
    ChatMcpServer,
    TurnInput
} from './backend.ts';
import { attachmentNote } from './input.ts';
import { INVALID_PARAMS, JsonRpcError, JsonRpcTransport, METHOD_NOT_FOUND, resumeFailure, rpcErrorText, type JsonRpcFrame } from './json-rpc-transport.ts';
import { olderThan } from './version.ts';

/* How the host names itself in `initialize`. */
export interface AcpClientInfo {
    name: string;
    title?: string;
    version: string;
}

export const DEFAULT_ACP_CLIENT: AcpClientInfo = { name: 'agents', title: 'Agents', version: '0.1.0' };

export interface AcpAgentSpec {
    // The agent as a person reads it, in the notes and errors the backend writes.
    name: string;
    // Which agent this is, for an error code only that agent gives a meaning; absent reads none of them.
    kind?: AgentKind;
    env?: Record<string, string>;
    // The agent's own mode ids per runtime mode, best first. A runtime mode the agent has no id for runs in
    // the next narrower one it has, and the backend answers the rest of what the runtime mode allows itself.
    modes?: AcpModeMap;
    // The auth method passed to `authenticate` when the agent answers a session request with "authentication
    // required". Absent takes the only method the agent lists, where the agent runs that sign-in itself. Null, or an
    // agent with no such method, fails the start with `loginHint` instead. A function picks it by the environment of the launch.
    authMethod?: string | null | ((env: Readonly<Record<string, string>>) => string | null);
    // What a person does to sign the agent in, for the error a start without a login fails with.
    loginHint?: string;
    client?: AcpClientInfo;
    // The agent's model id for a selection; null leaves the agent's own choice. Absent takes the selection's model as it is.
    model?(selection: ModelSelection): string | null;
    // What every new, loaded or resumed session offers, for a host that fills its model catalog from the agent.
    onSession?(info: AcpSessionInfo): void;
    // The reasoning effort a session offers on a model it moved to, where the agent tells its options anew after the
    // move. `onSession` tells only of the model the session opened on.
    onModelEffort?(model: string, level: AcpThoughtLevel | null): void;
    // The ways to sign in the agent lists in `initialize`, each time a process of it starts.
    onAuth?(methods: AcpAuthMethod[]): void;
    // The tokens of every turn whose `session/prompt` response reports them, for a host that keeps a usage log.
    onUsage?(usage: AcpUsageReport): void;
    // Called once per process, at the first `usage_update` that names the context window.
    onContextReport?(): void;
    // The slash commands a session offers (without the slash), each time the agent lists them.
    onCommands?(commands: string[]): void;
    // True takes the session titles the agent sends (`session_info_update`) as the chat's suggested title. Absent leaves
    // naming the chat to the host, since an agent may rename the session after every turn.
    adoptTitles?: boolean;
    // The arguments that make the agent run every tool of one MCP server without asking, for an agent whose permission
    // requests name no server; put on its line for each server of the launch that allows its tools.
    allowToolsArgs?(serverName: string): string[];
    // How a message joins the running prompt: `interject` sends Grok's `_x.ai/interject`, `prompt` another `session/prompt`
    // (agy 1.5). Absent leaves the backend without `steerTurn`, so a message waits for the next turn.
    steer?: 'interject' | 'prompt';
    // True for an agent whose every reply ends on a `usage_update`, also one it starts by itself with no prompt open, as
    // Antigravity 1.5 wakes when a command it runs on past its turn ends. Such a reply ends once no output follows that
    // update for `WAKE_QUIET_MS`. Absent, a reply the agent starts by itself ends only on its own idle (Copilot's).
    repliesEndOnUsage?: boolean;
    // True for an agent that starts replies by itself and ends them with no signal at all, as Grok wakes when a task it
    // runs in the background ends. Such a reply ends once no update follows for `WAKE_QUIET_MS` while none of its calls
    // runs and no request waits.
    repliesEndOnQuiet?: boolean;
    // True for an agent that can leave a prompt open with no update at all, as Antigravity 1.5 after a 502 from Google.
    // Every update of the prompt then starts the host's quiet watch again while none of its calls runs and no request waits.
    silentPrompts?: boolean;
    // True sends `session/cancel` for a stop with no prompt open, for an agent that stops the commands it runs on past its
    // turn on it (Antigravity 1.5). Absent sends nothing then, since Copilot ends the whole session on one.
    cancelsIdle?: boolean;
    // MCP transports the agent takes although its `initialize` does not say so, as agy 1.5.15 advertises no
    // `mcpCapabilities` and uses an http server all the same.
    mcp?: { http?: boolean; sse?: boolean };
    // What the `name` of a tool call that runs an MCP tool starts with, before `<server>_<tool>`, for an agent that marks
    // the call no other way (Antigravity 1.5's `mcp_`). Only the servers the launch passed are read from it. With it, a
    // call named `call_mcp_tool` is the tool its input names (agy 1.5.26 and newer).
    mcpToolPrefix?: string;
    // The `_meta` of a session request that has the agent offer its model every tool of these servers directly, for one
    // that otherwise lets the model look them up. Asked for the servers of the launch with `directTools`.
    directToolsMeta?(serverNames: string[]): Record<string, unknown>;
    // The key of a command's input that marks one the agent runs on past its turn (Antigravity 1.5's `IsDaemon`). Such a
    // command still running when its prompt ends is background work, stopped with `session/cancel` where the agent
    // `cancelsIdle`.
    daemonFlag?: string;
    // The oldest `x.y.z` the agent names in `initialize.agentInfo.version` that a chat starts on, and what a person does
    // about an older one. A version the agent does not name, or names otherwise, passes.
    minVersion?: { version: string; updateHint: string };
    // The agent's own way to answer in a JSON Schema over version 1, for one that announces none in `initialize`.
    outputSchemas?: AcpOwnSchemas;
    // Whether a prompt may carry a JSON Schema, each time a process of the agent answered `initialize`, with the version it
    // named there; null where it named none.
    onOutputSchemas?(takes: boolean, version: string | null): void;
}

function schemaRefused(events: BackendEvent[]): BackendEvent[] {
    return events.map((event) => (event.type === 'turn.done' ? { ...event, schemaRefused: true } : event));
}

export interface AcpUsageReport extends AcpTurnUsage {
    sessionId: string;
    cwd: string;
    model: string;
}

/* Tells the host what the end of a prompt says it spent. A host that fails to keep it costs the record, never the end of the turn. */
export function reportAcpUsage(
    { name, onUsage }: Pick<AcpAgentSpec, 'name' | 'onUsage'>,
    result: unknown,
    turn: Pick<AcpUsageReport, 'sessionId' | 'cwd' | 'model'>
): void {
    const usage = onUsage === undefined ? null : promptUsageOf(result);

    if (usage === null) {
        return;
    }

    try {
        onUsage?.({ ...usage, ...turn });
    } catch (error) {
        console.warn(`Could not keep the usage of a ${name} turn:`, errorText(error));
    }
}

/* Whether the agent's own work in the background can be stopped one task at a time. */
export function stopsTasks({ daemonFlag, cancelsIdle }: Pick<AcpAgentSpec, 'daemonFlag' | 'cancelsIdle'>): boolean {
    return daemonFlag !== undefined && cancelsIdle === true;
}

// What `initialize` and a session request may take; a prompt and a login wait for as long as the agent runs.
const REQUEST_TIMEOUT_MS = 60_000;

interface PromptState {
    promptId: string | undefined;
    cancelled: boolean;
    started: boolean;
    // The agent answered a request of this turn.
    answered: boolean;
    // The session still ran a turn when this prompt went out, so an idle before the agent takes the prompt ends that one.
    crosses: boolean;
    // `session/prompt` requests in flight for this turn: a steer sends one more, and only the last answer ends the turn.
    requests: number;
    // Steers waiting for the agent to take them, which it shows by answering a request of the turn.
    steers: Array<() => void>;
    // The calls of the turn that have not ended, which may run long without an update.
    tools: Set<string>;
    // The schema the turn answers in and how this process takes it; every prompt of the turn carries it, since the last
    // answer is the one that counts.
    asked: { schema: ChatOutputSchema; route: AcpSchemaRoute } | null;
}

// How long a reply the agent started by itself stays open after its `usage_update`. The agent's next step can follow a
// moment later, and a shorter wait splits one wake in two.
const WAKE_QUIET_MS = 3_000;

// How long a compact asked before the session listed its commands waits for that list. An agent may send it a moment
// after it answers for the session, and one that lists none at all should not hold the compact up for long.
const COMMANDS_WAIT_MS = 2_000;

// How long an agent has to end its prompt after a person's Stop, before the backend ends its process.
export const STOP_DEADLINE_MS = 15_000;

// ACP's code for something the agent does not have, which it answers for a session it no longer knows.
const RESOURCE_NOT_FOUND = -32002;

// What Grok 1.0.106 puts in the `data` of its "Path not found." for a session it no longer has, whose file it then misses.
const GROK_FILE_NOT_FOUND = 'FS_NOT_FOUND';

/*
 * Whether an agent answered a resume or a load with a session it does not have: by the code, by Grok's own code in
 * `data`, or by the words of an agent that sends neither.
 */
function isSessionGone(error: unknown): error is JsonRpcError {
    if (!(error instanceof JsonRpcError)) {
        return false;
    }

    if (error.code === RESOURCE_NOT_FOUND || (isRecord(error.data) && error.data.code === GROK_FILE_NOT_FOUND)) {
        return true;
    }

    return /\b(session (\S+ )?(not found|does not exist)|(unknown|no such) session)\b/i.test(`${error.message} ${JSON.stringify(error.data)}`);
}

/* What the agent starts a turn of its own with: something the thread shows, or a request for a person. */
function opensWake(event: BackendEvent): boolean {
    switch (event.type) {
        case 'text.delta':
        case 'text.done':
        case 'thinking.delta':
        case 'thinking.done':
        case 'thinking.progress':
        case 'tool.started':
        case 'approval.requested':
        case 'question.requested':
            return true;
        default:
            return false;
    }
}

function trackCalls(running: Set<string>, events: readonly BackendEvent[]): void {
    for (const event of events) {
        if (event.type === 'tool.started') {
            running.add(event.ref);
        } else if (event.type === 'tool.done') {
            running.delete(event.ref);
        }
    }
}

/* What a prompt carries of files, in bytes. A file over its limit stays a path or a link the agent opens with its own tools. */
export const ACP_PROMPT_LIMITS = {
    // The text of one mentioned file, and of every mentioned file of a prompt together.
    mentionedFile: 256 * 1024,
    mentionedTotal: 1024 * 1024,
    // An attached PDF as it is, before base64 makes it a third larger on the agent's stdin.
    pdf: 8 * 1024 * 1024
} as const;

const PDF_MIME = 'application/pdf';

function isPdf(attachment: ChatAttachment): boolean {
    const type = attachment.mime.split(';')[0]!.trim().toLowerCase();

    return type === PDF_MIME || (type === '' && attachment.name.toLowerCase().endsWith('.pdf'));
}

function nameOf(client: AcpClientInfo): string {
    return client.title ?? client.name;
}

/*
 * A server as ACP's `McpServerHttp` or `McpServerSse` names it in a session request. An agent expands no variable
 * there, so the token of a server that names one travels in its header, over the agent's stdio and never on its line.
 */
function acpMcpServer(server: ChatMcpServer, env: Readonly<Record<string, string>>): Record<string, unknown> {
    const token = server.tokenVariable === undefined ? undefined : env[server.tokenVariable];
    const headers = { ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }), ...server.headers };

    return {
        type: server.transport ?? 'http',
        name: server.name,
        url: server.url,
        headers: Object.entries(headers).map(([name, value]) => ({ name, value }))
    };
}

/*
 * Two servers whose names a tool name cannot tell apart: the same name, or one that is the other's followed by `__`,
 * since Grok and Claude Code name a tool `<server>__<tool>` and `own__events__delete` could be a tool of either.
 */
function mcpNameClash(servers: readonly ChatMcpServer[]): [string, string] | null {
    for (const server of servers) {
        const other = servers.find((candidate) => candidate !== server && (candidate.name === server.name || candidate.name.startsWith(`${server.name}__`)));

        if (other !== undefined) {
            return [server.name, other.name];
        }
    }

    return null;
}

/*
 * One ACP agent process on JSON-RPC over stdio. `start` runs `initialize` and opens the session
 * (new, or the chat's own resumed or loaded), sets the mode and the model, and only then takes a turn.
 * A turn is one `session/prompt` request and ends on its response, or for Copilot on its root agent's
 * `assistant.idle` while the response is still held (`foreground`). An agent that answers `initialize`
 * with version 2 has its frames turned into those of version 1 first (`AcpV2Sessions`), and its turn
 * ends when its session goes idle. The client advertises no file
 * system and no terminal, so the agent works with its own tools.
 */
class AcpBackend implements ChatBackend {
    private readonly launch: BackendLaunch;
    private readonly host: BackendHost;
    private readonly spec: AcpAgentSpec;
    private readonly client: AcpClientInfo;
    private readonly protocol: AcpProtocol;
    private readonly subagents: AcpSubagents;
    // Set while the agent speaks version 2, whose frames it turns into those of version 1.
    private v2: AcpV2Sessions | null = null;
    // Whether the session last said it runs, which only version 2 does.
    private busy = false;
    private transport: JsonRpcTransport | null = null;
    private capabilities: AcpAgentCapabilities | null = null;
    // How a prompt of this process carries a JSON Schema; null where the agent takes none.
    private schemas: AcpSchemaRoute | null = null;
    // The launch's MCP servers whose transport the agent takes, which every session request names.
    private mcpServers: readonly ChatMcpServer[] = [];
    private sessionId = '';
    // A loaded session replays its history as updates the thread already holds. `marked` once the agent marked a frame
    // as replayed: the first frame after it without the mark is live, and the replay is over before the load answers.
    private replaying: { marked: boolean } | null = null;
    // While a resume waits for its answer, an exit fails the start and is no event, so the chat can still answer it with a new session.
    private resuming = false;
    private contextPending: string | null = null;
    // `started` once the agent said it began this prompt's foreground work, so an idle of an earlier prompt ends nothing.
    private prompt: PromptState | null = null;
    // Prompts whose turn ended on the agent's idle while their response is held, each shown as background work until it comes.
    private readonly released = new Map<PromptState, string>();
    private releasedCount = 0;
    // A turn the agent opened itself with no prompt in flight; `spoken` once it reached the thread, `tools` the calls it
    // started there that have not ended.
    private woken: { spoken: boolean; tools: Set<string> } | null = null;
    // The timer that ends that turn, for an agent whose replies end on a `usage_update` or on quiet.
    private wakeEnd: unknown = null;
    // The commands under `daemonFlag` that ran on past their prompt, each shown as background work under its call's id.
    private readonly daemons = new Set<string>();
    // What the process runs on now: the launch's, until a `reconfigure` moves it.
    private runtimeMode: RuntimeMode;
    private selection: ModelSelection;
    // What the session offers and runs at, kept current from the answers and updates that name its options.
    private session: AcpSessionInfo | null = null;
    // The timer a person's Stop started, after which a prompt still open costs the agent its process.
    private stopDeadline: unknown = null;
    private model: string | null = null;
    private contextReported = false;
    private commands: string[] = [];
    private commandsListed = false;
    // The timer of a compact waiting for the session's command list.
    private compactHeld: unknown = null;
    // An agent may send updates for a new session before it answers with the session's id.
    private early: unknown[] = [];
    // Set only for an agent that takes a message into its running prompt, since a host steers wherever it is set.
    readonly steerTurn?: (input: TurnInput) => Promise<boolean>;
    // Set only for an agent that runs commands on past its turn and stops them on `session/cancel`.
    readonly stopTask?: (taskId: string) => void;

    constructor(launch: BackendLaunch, host: BackendHost, spec: AcpAgentSpec) {
        this.launch = launch;
        this.host = host;
        this.spec = spec;
        this.client = spec.client ?? DEFAULT_ACP_CLIENT;
        this.runtimeMode = launch.runtimeMode;
        this.selection = launch.selection;
        this.protocol = this.reader();
        this.subagents = new AcpSubagents(() => this.reader());

        if (spec.steer === 'interject') {
            this.steerTurn = (input) => this.interject(input);
        } else if (spec.steer === 'prompt') {
            this.steerTurn = (input) => this.steerPrompt(input);
        }

        if (stopsTasks(spec)) {
            this.stopTask = (taskId) => this.stopDaemon(taskId);
        }
    }

    /* What reads one session's updates: the chat's own, or one the agent opened for a subagent. */
    private reader(): AcpProtocol {
        const protocol = new AcpProtocol(
            this.launch.generation,
            this.spec.modes ?? {},
            acpStopWords(this.spec.name),
            this.spec.adoptTitles === true,
            this.launch.now
        );

        this.nameMcpTools(protocol);

        return protocol;
    }

    private nameMcpTools(protocol: AcpProtocol): void {
        if (this.spec.mcpToolPrefix !== undefined) {
            protocol.nameMcpTools(
                this.spec.mcpToolPrefix,
                this.mcpServers.map((server) => server.name)
            );
        }
    }

    private get clock(): Clock {
        return this.launch.clock ?? systemClock;
    }

    get running(): boolean {
        return this.transport !== null;
    }

    get pid(): number | null {
        return this.transport?.pid ?? null;
    }

    async start(): Promise<void> {
        if (this.transport) {
            return;
        }

        const clash = mcpNameClash(this.launch.mcpServers ?? []);

        if (clash !== null) {
            throw new Error(`MCP servers ${clash.map((name) => `"${name}"`).join(' and ')} cannot both go along: a tool name could belong to either`);
        }

        const allowArgs = (this.launch.mcpServers ?? [])
            .filter((server) => server.allowTools === true)
            .flatMap((server) => this.spec.allowToolsArgs?.(server.name) ?? []);

        const transport = new JsonRpcTransport({
            command: [...this.launch.command, ...allowArgs],
            cwd: this.launch.cwd,
            env: { ...this.launch.env, ...this.spec.env },
            ...(this.launch.spawn ? { spawn: this.launch.spawn } : {}),
            label: this.spec.name,
            errorName: 'AcpRpcError',
            requestTimeoutMs: REQUEST_TIMEOUT_MS,
            versionField: true,
            onError: (error) => this.fail(error),
            onFrame: (frame) => this.handleFrame(transport, frame),
            onExit: (exitCode, stderr, signal) => this.handleExit(transport, exitCode, stderr, signal)
        });

        this.transport = transport;

        try {
            await this.handshake(transport);
        } catch (error) {
            // A chat that failed to start drops this backend, so nothing else would end an agent stuck in its handshake.
            if (this.transport === transport) {
                this.transport = null;
                void transport.dispose();
            }

            throw error;
        }
    }

    private async handshake(transport: JsonRpcTransport): Promise<void> {
        const { version: spoken, capabilities } = await acpInitialize(
            transport,
            this.spec.name,
            { name: this.client.name, title: nameOf(this.client), version: this.client.version },
            this.spec.kind === 'copilot' ? COPILOT_CLIENT_META : undefined
        );

        this.v2 = spoken === 2 ? new AcpV2Sessions() : null;
        this.busy = false;
        const floor = this.spec.minVersion;
        const version = capabilities.agent?.version;

        // The host's version probe is cached, so an agent updated or downgraded since then is caught here.
        if (floor !== undefined && version !== undefined && olderThan(version, floor.version)) {
            throw new Error(`${this.spec.name} ${version} is too old. ${floor.updateHint}`);
        }

        this.capabilities = capabilities;
        this.schemas = schemaRoute(spoken, capabilities, this.spec.outputSchemas);
        this.spec.onOutputSchemas?.(this.schemas !== null, capabilities.version);
        this.spec.onAuth?.(capabilities.auth);
        this.mcpServers = this.reachableMcpServers(capabilities);
        this.nameMcpTools(this.protocol);
        const info = await this.openSession(transport, capabilities);
        // A copy, since a host that fills its catalog from `onSession` keeps what the session offered when it opened.
        const session = structuredClone(info);
        this.session = session;
        const modeId = await this.applyMode(transport, session, this.runtimeMode);
        const model = await this.applyModel(transport, session, this.launch.modelName);
        this.model = model;
        await this.applyThoughtLevel(transport, session);
        this.spec.onSession?.(info);
        this.emitSession(modeId);

        for (const params of this.early.splice(0)) {
            this.emitAll(this.protocol.update(this.sessionId, params));
        }
    }

    /* A response that names a session's options, in the shape of version 1 whichever version the agent speaks. */
    private shaped(result: unknown): unknown {
        return this.v2 === null ? result : sessionV1(result);
    }

    private configRequest(configId: string, value: string): Record<string, unknown> {
        // Version 2 has options that are no list of values, so a request says which kind of value it carries.
        return { sessionId: this.sessionId, configId, value, ...(this.v2 === null ? {} : { type: 'id' }) };
    }

    private sessionParams(): Record<string, unknown> {
        const folders = this.launch.folders ?? [];
        const direct = this.mcpServers.filter((server) => server.directTools === true).map((server) => server.name);
        const meta = direct.length === 0 ? undefined : this.spec.directToolsMeta?.(direct);

        return {
            cwd: this.launch.cwd,
            mcpServers: this.mcpServers.map((server) => acpMcpServer(server, this.launch.env)),
            ...(folders.length > 0 && this.capabilities?.additionalDirectories ? { additionalDirectories: folders } : {}),
            ...(meta === undefined ? {} : { _meta: meta })
        };
    }

    /* The servers the agent can reach. One over a transport it does not take is left out with a note, and the session starts without it. */
    private reachableMcpServers(capabilities: AcpAgentCapabilities): ChatMcpServer[] {
        return (this.launch.mcpServers ?? []).filter((server) => {
            const transport = server.transport ?? 'http';

            if (capabilities.mcp[transport] || this.spec.mcp?.[transport] === true) {
                return true;
            }

            this.emit({
                type: 'note',
                level: 'warning',
                text: `${this.spec.name} takes no MCP servers over ${transport.toUpperCase()}, so it runs without ${server.name}.`
            });

            return false;
        });
    }

    /*
     * A call the agent marks as a tool of a server the launch passed with `allowTools`. ACP does not say which servers
     * an agent loaded, so one of its own configuration under the same name counts too; a host picks a name of its own.
     */
    private allowsMcpTool(request: AcpPermissionRequest): boolean {
        return request.mcpServer !== null && this.mcpServers.some((server) => server.allowTools === true && server.name === request.mcpServer);
    }

    /* Whether a call names files and every one of them certainly lies in the chat's folders. */
    private inFolders({ kind, paths, workingFolders }: AcpPermissionRequest): boolean {
        const { cwd, folders = [] } = this.launch;
        const files = new Set(paths.map((path) => resolve(cwd, path)));

        // A move has two ends, so with one path the other is not known.
        if (files.size < (kind === 'move' ? 2 : 1) || workingFolders.some((folder) => resolve(cwd, folder) !== resolve(cwd))) {
            return false;
        }

        return paths.every((path) => certainlyWithin([cwd, ...folders], cwd, path));
    }

    /* Where a call that writes leaves the chat's folders, which the path it names may hide behind a symlink; null when it stays inside. */
    private leavesFolders({ kind, paths }: AcpPermissionRequest): string | null {
        if (kind === null || !WRITING_KINDS.has(kind)) {
            return null;
        }

        const { cwd, folders = [] } = this.launch;

        const lines = [...new Set(paths)].flatMap((path) => {
            const stray = strayPath([cwd, ...folders], cwd, path);

            if (stray === null) {
                return [];
            }

            return stray.landing === null
                ? [`${path} may lie outside this chat's folders.`]
                : [`${path === stray.landing ? path : `${path} leads to ${stray.landing}, which`} lies outside this chat's folders.`];
        });

        return lines.length === 0 ? null : lines.join('\n');
    }

    private async openSession(transport: JsonRpcTransport, capabilities: AcpAgentCapabilities): Promise<AcpSessionInfo> {
        const resume = this.launch.resume;
        let lost: string | null = null;

        if (resume) {
            const methods = [...(capabilities.resumeSession ? ['session/resume'] : []), ...(capabilities.loadSession ? ['session/load'] : [])];

            if (methods.length === 0) {
                lost = `${this.spec.name} cannot continue a session it ran before. Started a new one.`;
            }

            for (const method of methods) {
                try {
                    this.resuming = true;
                    this.replaying = method === 'session/load' ? { marked: false } : null;
                    const result = this.shaped(await this.authenticated(transport, method, { sessionId: resume, ...this.sessionParams() }));
                    this.sessionId = resume;
                    this.contextPending = [this.launch.resumeInstructions ?? null, this.launch.resumeNote].filter((part) => part !== null).join('\n\n') || null;

                    return parseSessionInfo(result, resume, capabilities.agent);
                } catch (error) {
                    if (isSessionGone(error)) {
                        lost = `${this.spec.name} could not continue its session (${errorText(error)}). Started a new one.`;

                        break;
                    }

                    // agy 1.5.15 refuses to resume a session it cannot read, gone ones included, and asks for a load, which tells the two apart.
                    if (!(error instanceof JsonRpcError) || method === methods.at(-1)) {
                        throw resumeFailure(error, transport);
                    }
                } finally {
                    this.resuming = false;
                    this.replaying = null;
                }
            }
        }

        const result = this.shaped(await this.authenticated(transport, 'session/new', this.sessionParams()));
        const sessionId = sessionIdOf(result);

        if (sessionId === null) {
            throw new Error(`session/new failed: ${this.spec.name} answered without a session id`);
        }

        this.sessionId = sessionId;
        this.contextPending = this.launch.instructions;

        if (lost !== null) {
            this.emit({ type: 'session.lost', text: lost });
        }

        return parseSessionInfo(result, sessionId, capabilities.agent);
    }

    /* A session request, once more after `authenticate` when the agent says it needs a login first. */
    private async authenticated(transport: JsonRpcTransport, method: string, params: unknown): Promise<unknown> {
        try {
            return await transport.request(method, params);
        } catch (error) {
            if (!(error instanceof JsonRpcError) || error.code !== ACP_AUTH_REQUIRED) {
                throw error;
            }

            const offered = this.capabilities?.authMethods ?? [];
            const { authMethod } = this.spec;
            const picked = typeof authMethod === 'function' ? authMethod(this.launch.env) : authMethod;
            const methodId = picked === undefined ? soleAgentSignIn(this.capabilities?.auth ?? []) : picked;

            const hint = this.spec.loginHint ? ` ${this.spec.loginHint}` : '';

            if (methodId === null || (offered.length > 0 && !offered.includes(methodId))) {
                throw new Error(`${this.spec.name} is not signed in.${hint}`, { cause: error });
            }

            try {
                await transport.request(this.v2 === null ? 'authenticate' : 'auth/login', { methodId }, { timeoutMs: null });
            } catch (refusal) {
                // Every code means the sign-in did not happen (agy 1.5.15 answers -32603 where no browser opens), and the
                // agent's own message says why, so it is shown as it is.
                if (!(refusal instanceof JsonRpcError)) {
                    throw refusal;
                }

                throw new Error(`${this.spec.name} is not signed in. ${refusal.message}${hint}`, { cause: refusal });
            }

            return transport.request(method, params);
        }
    }

    /*
     * Sets one of the session's choices: through its config option, or through the older request where the agent has no
     * option for it, or lists one and has no method to set it. Answers the response, which may carry the options anew.
     */
    private async setChoice(
        transport: JsonRpcTransport,
        choice: { configId: string | null; legacy: boolean },
        value: string,
        older: [string, string]
    ): Promise<unknown> {
        const [method, field] = older;
        const set = (): Promise<unknown> => transport.request(method, { sessionId: this.sessionId, [field]: value });

        if (choice.configId === null) {
            return set();
        }

        try {
            return await transport.request('session/set_config_option', this.configRequest(choice.configId, value));
        } catch (error) {
            if (!choice.legacy || !(error instanceof JsonRpcError) || error.code !== METHOD_NOT_FOUND) {
                throw error;
            }

            return set();
        }
    }

    /* Puts the session in the agent mode the runtime mode maps to; answers the mode it runs in, or null for an agent without modes. */
    private async applyMode(transport: JsonRpcTransport, session: AcpSessionInfo, requested: RuntimeMode): Promise<string | null> {
        const modes = session.modes;

        if (modes === null || modes.modes.length === 0) {
            return null;
        }

        const map = this.spec.modes ?? {};

        const resolved = resolveAcpMode(
            requested,
            map,
            modes.modes.map((mode) => mode.id)
        );

        if (resolved === null) {
            const current = runtimeModeOf(modes.current, map);

            if (current !== null && MODE_ORDER.indexOf(current) > MODE_ORDER.indexOf(requested)) {
                throw new Error(`${this.spec.name} runs in ${modes.current}, which allows more than ${requested}, and offers no narrower mode`);
            }

            return modes.current;
        }

        if (resolved.modeId === modes.current) {
            return modes.current;
        }

        await this.setChoice(transport, modes, resolved.modeId, ['session/set_mode', 'modeId']);
        modes.current = resolved.modeId;

        return resolved.modeId;
    }

    /* The agent's own id for the selected model; null leaves the agent its choice. */
    private wantedModel(selection: ModelSelection): string | null {
        return this.spec.model ? this.spec.model(selection) : selection.model;
    }

    /*
     * Moves the session to a model it offers, and with it to the reasoning effort the session offers there, which may
     * change with the model. Rejects with the agent's own refusal.
     */
    private async switchModel(transport: JsonRpcTransport, session: AcpSessionInfo, wanted: string): Promise<void> {
        const models = session.models!;
        const result = await this.setChoice(transport, models, wanted, ['session/set_model', 'modelId']);
        const after = configStateOf(this.shaped(result));
        // An effort a model lists in its own `_meta` is that model's, so the switch brings the new one's.
        const listed = session.thoughtLevel === null || session.thoughtLevel.configId === null;
        models.current = wanted;

        if (after !== undefined) {
            session.thoughtLevel = after.thoughtLevel;
            this.spec.onModelEffort?.(wanted, after.thoughtLevel);
        } else if (listed) {
            session.thoughtLevel = models.models.find((model) => model.id === wanted)?.thoughtLevel ?? null;
        }
    }

    /* Switches to the selected model where the agent offers it; answers the model the session runs, whatever came of the switch. */
    private async applyModel(transport: JsonRpcTransport, session: AcpSessionInfo, modelName: string): Promise<string | null> {
        const models = session.models;
        const wanted = this.wantedModel(this.selection);

        if (models === null || wanted === null || wanted === models.current) {
            return models?.current ?? wanted;
        }

        if (!models.models.some((model) => model.id === wanted)) {
            this.emit({ type: 'note', level: 'warning', text: `${this.spec.name} does not offer ${modelName}. It runs ${models.current}.` });

            return models.current;
        }

        try {
            await this.switchModel(transport, session, wanted);
        } catch (error) {
            if (!(error instanceof JsonRpcError)) {
                throw error;
            }

            this.emit({
                type: 'note',
                level: 'warning',
                text: `${this.spec.name} did not switch to ${modelName} (${errorText(error)}). It runs ${models.current}.`
            });
        }

        return models.current;
    }

    /*
     * Sets the selected effort where the session offers it; a model without one runs as it is. An effort the model lists
     * in its `_meta` goes on `session/set_model` for the model the session runs, as Grok takes it over protocol 1.
     */
    private async applyThoughtLevel(transport: JsonRpcTransport, session: AcpSessionInfo): Promise<void> {
        const level = session.thoughtLevel;
        const model = session.models?.current ?? this.wantedModel(this.selection);
        const effort = this.selection.options.effort;
        const choice = level?.choices.find((entry) => entry.id === effort);

        if (level === null || choice === undefined || effort === level.current || (level.configId === null && model === null)) {
            return;
        }

        try {
            if (level.configId === null) {
                await transport.request('session/set_model', { sessionId: this.sessionId, modelId: model, _meta: { reasoningEffort: choice.id } });
            } else {
                await transport.request('session/set_config_option', this.configRequest(level.configId, choice.id));
            }

            level.current = choice.id;
        } catch (error) {
            if (!(error instanceof JsonRpcError)) {
                throw error;
            }

            const current = level.choices.find((entry) => entry.id === level.current)?.name ?? level.current;
            this.emit({ type: 'note', level: 'warning', text: `${this.spec.name} kept its reasoning at ${current} instead of ${choice.name}.` });
        }
    }

    /*
     * An attachment as the block the agent takes it in: a picture as an image, a PDF whole as a `resource`, and any other
     * file as a `resource_link`, which every agent has to take. Only what goes as a link is also named by its path.
     */
    private attachmentBlock(attachment: ChatAttachment): { type: 'image' | 'resource' | 'resource_link'; [field: string]: unknown } {
        const imageMime = this.capabilities?.images === true ? attachmentImageMime(attachment) : null;

        if (imageMime !== null) {
            try {
                return { type: 'image', mimeType: imageMime, data: readFileSync(attachment.path).toString('base64') };
            } catch {
                throw new Error(`Could not read attached image "${attachment.name}". Attach it again and retry.`);
            }
        }

        const uri = pathToFileURL(attachment.path).href;

        if (this.capabilities?.embeddedContext === true && isPdf(attachment) && attachment.size <= ACP_PROMPT_LIMITS.pdf) {
            try {
                return {
                    type: 'resource',
                    resource: { uri, mimeType: PDF_MIME, blob: readFileSync(attachment.path).toString('base64') }
                };
            } catch {
                // A PDF that cannot be read goes as the link it would have been over the limit.
            }
        }

        const mimeType = attachment.mime.split(';')[0]!.trim();

        return { type: 'resource_link', uri, name: attachment.name, size: attachment.size, ...(mimeType === '' ? {} : { mimeType }) };
    }

    private promptBlocks(input: TurnInput): unknown[] {
        const blocks = input.attachments.map((attachment) => this.attachmentBlock(attachment));
        const note = attachmentNote(input.attachments, input.text, blocks);
        const parts = [this.contextPending, input.preamble, input.text, note].filter((part): part is string => part !== null && part !== '');
        this.contextPending = null;
        const text = parts.join('\n\n');
        this.protocol.prompted(text);

        return [{ type: 'text', text }, ...blocks, ...this.mentionBlocks(input.mentions)];
    }

    /*
     * The text of each mentioned file as a `resource` block, for an agent that takes embedded context. Only a text file
     * inside the chat's folders goes along, since a mention is a path anyone who may send could name; the rest stays
     * in the prompt as the path it is.
     */
    private mentionBlocks(mentions: readonly string[]): unknown[] {
        if (this.capabilities?.embeddedContext !== true || mentions.length === 0) {
            return [];
        }

        const real = (path: string): string | null => {
            try {
                return realpathSync(path);
            } catch {
                return null;
            }
        };

        const folders = [this.launch.cwd, ...(this.launch.folders ?? [])].flatMap((folder) => real(folder) ?? []);
        const blocks: unknown[] = [];
        let budget: number = ACP_PROMPT_LIMITS.mentionedTotal;

        for (const mention of new Set(mentions)) {
            const path = real(resolve(this.launch.cwd, mention));

            if (path === null || !folders.some((folder) => isWithin(folder, path))) {
                continue;
            }

            let text: string;

            try {
                const stat = statSync(path);

                if (!stat.isFile() || stat.size > ACP_PROMPT_LIMITS.mentionedFile || stat.size > budget) {
                    continue;
                }

                text = readFileSync(path, 'utf8');
            } catch {
                continue;
            }

            if (text.includes('\u0000')) {
                continue;
            }

            budget -= Buffer.byteLength(text);
            blocks.push({ type: 'resource', resource: { uri: pathToFileURL(path).href, text } });
        }

        return blocks;
    }

    sendTurn(input: TurnInput): void {
        const transport = this.transport;

        if (!transport) {
            this.emit({ type: 'failed', message: `${this.spec.name} is not running` });

            return;
        }

        const asked = this.askedOf(input);
        const prompt = this.promptBlocks(input);

        const turn: PromptState = {
            promptId: input.promptId,
            cancelled: false,
            started: false,
            answered: false,
            crosses: this.busy,
            requests: 0,
            steers: [],
            tools: new Set(),
            asked
        };

        this.prompt = turn;
        this.forgetWake();
        this.emit({ type: 'quiet.watch' });
        void this.requestPrompt(transport, turn, prompt);
    }

    get takesOutputSchema(): boolean {
        return this.schemas !== null;
    }

    /*
     * The schema of a turn with the way this process takes it. A chat asks `takesOutputSchema` first; for a host that did
     * not, the refusal is the chat's own, of a prompt that never went out.
     */
    private askedOf({ outputSchema: schema }: TurnInput): PromptState['asked'] {
        if (schema === undefined) {
            return null;
        }

        if (this.schemas === null) {
            throw new ChatError('output-schema-unsupported', `${this.spec.name} cannot answer in a JSON Schema`);
        }

        return { schema, route: this.schemas };
    }

    /* One `session/prompt` of a turn. Its answer ends the turn unless a later request of the same turn still runs. */
    private requestPrompt(transport: JsonRpcTransport, turn: PromptState, prompt: unknown[]): Promise<unknown> {
        turn.requests += 1;
        const fields = turn.asked === null ? {} : turn.asked.route.fields(turn.asked.schema);
        const sent = transport.request('session/prompt', { sessionId: this.sessionId, prompt, ...fields }, { timeoutMs: null });

        sent.then(
            (result) => {
                if (this.transport !== transport) {
                    return;
                }

                turn.requests -= 1;
                turn.answered = true;

                for (const take of turn.steers.splice(0)) {
                    take();
                }

                // Over version 2 the answer only says the agent took the prompt; the session going idle ends the turn.
                if (this.v2 !== null) {
                    return;
                }

                if (this.endReleased(turn)) {
                    this.report(result);
                } else if (this.prompt === turn) {
                    this.report(result);

                    if (turn.requests === 0) {
                        this.closePrompt();
                        this.keepDaemons();
                        this.emitAll(this.finishPrompt(result, turn));
                    }
                }
            },
            (error: unknown) => {
                if (this.transport !== transport) {
                    return;
                }

                turn.requests -= 1;

                if (this.endReleased(turn)) {
                    return;
                }

                // Over version 2 a refused steer leaves the turn the agent took before it running.
                if (this.v2 !== null && turn.answered) {
                    return;
                }

                // A process that went has its exit tell the thread; anything else ends this turn alone.
                if (transport.alive && this.prompt === turn && turn.requests === 0) {
                    this.closePrompt();
                    const limit = error instanceof JsonRpcError ? acpErrorLimit(error.code, error.data, this.spec.kind ?? null) : null;
                    const code = error instanceof JsonRpcError ? error.code : null;
                    this.emitAll(this.failPrompt(turn, code, errorText(error), limit));
                }
            }
        );

        return sent;
    }

    /* The end of a prompt the agent answered, with what it says of the turn's schema. */
    private finishPrompt(result: unknown, turn: PromptState): BackendEvent[] {
        const end = turn.asked === null || turn.cancelled ? null : turn.asked.route.read(result);

        if (end !== null && 'refused' in end) {
            return schemaRefused(this.protocol.abort(turn.promptId, end.refused));
        }

        const events = this.protocol.finish(result, turn.promptId, turn.cancelled);

        return end === null ? events : events.map((event) => (event.type === 'turn.done' && event.state === 'done' ? { ...event, answer: end } : event));
    }

    /* The end of a prompt on an error of the agent, which may be about the turn's schema. */
    private failPrompt(turn: PromptState, code: number | null, text: string, limit: ChatTurnLimit | null): BackendEvent[] {
        const events = this.protocol.abort(turn.promptId, turn.cancelled ? null : text, limit);

        return turn.asked !== null && !turn.cancelled && refusesSchema(code, text) ? schemaRefused(events) : events;
    }

    /*
     * Hands the running prompt a message as agy 1.5 takes one: as another `session/prompt`. It answers the running one
     * with `end_turn` at once, which ends nothing here and shows it took the message, and the model works on with both
     * messages in the same turn until the later answer. Each answer reports its own usage.
     */
    private steerPrompt(input: TurnInput): Promise<boolean> {
        const transport = this.transport;
        const turn = this.prompt;

        if (!transport || turn === null || turn.cancelled) {
            return Promise.resolve(false);
        }

        const context = this.contextPending;
        const prompt = this.promptBlocks(input);

        return new Promise<boolean>((resolve, reject) => {
            // Over version 2 the answer to an earlier prompt says nothing of this one.
            if (this.v2 === null) {
                turn.steers.push(() => resolve(true));
            }

            this.requestPrompt(transport, turn, prompt).then(
                () => resolve(true),
                (error: unknown) => {
                    // A refusal is an answer: the message waits for the next turn. Anything else leaves the outcome unknown.
                    if (error instanceof JsonRpcError) {
                        this.contextPending ??= context;
                        resolve(false);
                    } else {
                        reject(error);
                    }
                }
            );
        });
    }

    /*
     * Hands the running prompt a message as Grok takes one: a running tool finishes and the model reads it at its next
     * step, with no cancel and in the same turn. The request carries text only, so attachments go along by path.
     */
    private async interject(input: TurnInput): Promise<boolean> {
        const transport = this.transport;
        const turn = this.prompt;

        if (!transport || turn === null || turn.cancelled) {
            return false;
        }

        const text = [input.preamble, input.text, attachmentNote(input.attachments, input.text)]
            .filter((part): part is string => part !== null && part !== '')
            .join('\n\n');

        try {
            return interjectionQueued(await transport.request(GROK_INTERJECT, { sessionId: this.sessionId, text }));
        } catch (error) {
            // A refusal is an answer: the message waits for the next turn. Anything else leaves the outcome unknown.
            if (error instanceof JsonRpcError) {
                return false;
            }

            throw error;
        }
    }

    /* ACP has no call to fold the context, so an agent that lists a `compact` command gets it as a prompt. */
    compact(): void {
        if (this.transport && !this.commandsListed) {
            this.compactHeld ??= this.clock.setTimeout(() => this.releaseCompact(), COMMANDS_WAIT_MS);

            return;
        }

        this.compactNow();
    }

    private releaseCompact(): void {
        if (this.compactHeld === null) {
            return;
        }

        this.forgetCompact();
        this.compactNow();
    }

    private forgetCompact(): void {
        if (this.compactHeld !== null) {
            this.clock.clearTimeout(this.compactHeld);
            this.compactHeld = null;
        }
    }

    private compactNow(): void {
        if (this.commands.includes('compact')) {
            if (this.transport) {
                this.protocol.beginCompaction();
            }

            // An agent reads a command only at the start of a prompt, so the pending context waits for the next message.
            const context = this.contextPending;
            this.contextPending = null;
            this.sendTurn({ text: '/compact', preamble: null, attachments: [], mentions: [], skills: [] });
            this.contextPending = context;

            return;
        }

        this.emit({ type: 'note', level: 'warning', text: `${this.spec.name} cannot compact its context.` });
        this.emit({ type: 'turn.done', state: 'done', costUsd: 0 });
    }

    private emitSession(modeId: string | null): void {
        this.emit({
            type: 'session',
            agentSessionId: this.sessionId,
            model: this.model,
            effectiveRuntimeMode: this.runtimeMode,
            ...(modeId === null ? {} : { permissionMode: modeId })
        });
    }

    /*
     * Moves the session to another mode, model or effort in place. False leaves the change to a new process: for a
     * model the session does not offer, the agent's own choice after a named one, a mode it cannot narrow to, or a
     * refusal of the agent.
     */
    async reconfigure(change: BackendChange): Promise<boolean> {
        const transport = this.transport;
        const session = this.session;
        const wanted = this.wantedModel(change.selection);

        if (transport === null || session === null) {
            return false;
        }

        if (wanted !== this.wantedModel(this.selection) && (wanted === null || session.models?.models.some((model) => model.id === wanted) !== true)) {
            return false;
        }

        const widens = MODE_ORDER.indexOf(change.runtimeMode) > MODE_ORDER.indexOf(this.runtimeMode);

        // A narrower mode holds from here on, also for a request the agent sends while its own mode still changes.
        if (!widens) {
            this.runtimeMode = change.runtimeMode;
        }

        let modeId: string | null;

        try {
            modeId = await this.applyMode(transport, session, change.runtimeMode);

            if (wanted !== null && session.models !== null && wanted !== session.models.current) {
                await this.switchModel(transport, session, wanted);
            }
        } catch {
            return false;
        }

        if (this.transport !== transport) {
            return false;
        }

        this.runtimeMode = change.runtimeMode;
        this.selection = change.selection;
        this.model = session.models?.current ?? this.model;
        await this.applyThoughtLevel(transport, session);
        this.emitSession(modeId);

        return true;
    }

    /*
     * Cancels the turn: every request still open is answered as cancelled. A prompt's turn ends on its response; one the
     * agent opened itself ends here, and only an agent that `cancelsIdle` hears of it. After a person's Stop, a prompt
     * the agent leaves open for `STOP_DEADLINE_MS` ends here too, and the agent's process with it.
     */
    interrupt(stop: BackendInterrupt = {}): void {
        const transport = this.transport;

        if (!transport) {
            return;
        }

        const turn = this.prompt;
        const idle = turn === null;
        this.forgetCompact();

        if (turn !== null) {
            turn.cancelled = true;

            if (stop.byPerson === true) {
                this.stopDeadline ??= this.clock.setTimeout(() => this.endUnstopped(transport, turn), STOP_DEADLINE_MS);
            }
        }

        try {
            for (const cancelled of this.cancelRequests()) {
                transport.respond(cancelled.rpcId, cancelled.result);
                this.emit({ type: 'request.withdrawn', requestId: cancelled.requestId });
            }

            if (!idle || this.spec.cancelsIdle === true) {
                transport.notify('session/cancel', { sessionId: this.sessionId });
            }
        } catch (error) {
            this.fail(error);
        }

        if (idle) {
            this.forgetWake();
            this.emitAll(this.protocol.abort(undefined, null));
        }
    }

    private closePrompt(): void {
        this.prompt = null;

        if (this.stopDeadline !== null) {
            this.clock.clearTimeout(this.stopDeadline);
            this.stopDeadline = null;
        }
    }

    /*
     * A prompt the agent left open past a person's Stop: the turn ends here and the process goes, so the next message
     * continues the session in a new one. The thread hears an exit of its own, never the agent's.
     */
    private endUnstopped(transport: JsonRpcTransport, turn: PromptState): void {
        this.stopDeadline = null;

        if (this.transport !== transport || this.prompt !== turn) {
            return;
        }

        this.letGo();

        this.emit({
            type: 'note',
            level: 'warning',
            text: `${this.spec.name} did not stop within ${STOP_DEADLINE_MS / 1000} seconds, so its process was ended. Your next message continues the conversation in a new one.`
        });

        // A message that waited behind the turn goes out on this event, so it has to say the process is gone already.
        this.emitAll(this.protocol.abort(turn.promptId, null).map((event) => (event.type === 'turn.done' ? { ...event, replaceProcess: true } : event)));
        this.emit({ type: 'exit', exitCode: 0 });
        void transport.dispose();
    }

    respondApproval(requestId: string, decision: ApprovalDecision): boolean {
        return this.deliver(requestId, this.answer(requestId, decision));
    }

    respondQuestion(requestId: string, answers: Record<string, string>): boolean {
        return this.deliver(requestId, this.protocol.answerQuestion(requestId, answers));
    }

    private deliver(requestId: string, answer: AcpAnswer | null): boolean {
        if (!answer || !this.respond(requestId, answer.rpcId, answer.result)) {
            return false;
        }

        this.emitAll(answer.events);

        return true;
    }

    declineRequest(requestId: string): boolean {
        if (this.protocol.hasQuestion(requestId)) {
            const cancelled = this.protocol.cancelQuestion(requestId);

            return cancelled !== null && this.respond(requestId, cancelled.rpcId, cancelled.result);
        }

        return (this.protocol.hasPermission(requestId) || this.subagents.hasPermission(requestId)) && this.respondApproval(requestId, 'deny');
    }

    stop(): void {
        this.transport?.stop();
    }

    dispose(): Promise<void> {
        const transport = this.transport;
        this.transport = null;
        this.closePrompt();
        this.forgetWake();
        this.forgetCompact();

        return transport?.dispose() ?? Promise.resolve();
    }

    private respond(requestId: string, rpcId: number | string, result: unknown): boolean {
        try {
            if (!this.transport) {
                throw new Error(`${this.spec.name} is not running`);
            }

            this.transport.respond(rpcId, result);
            // An answer the agent says nothing more after must not hold its own reply open, nor leave its prompt unwatched.
            this.hearQuiet();
            this.watchSilence([]);

            return true;
        } catch (error) {
            this.emit({ type: 'request.withdrawn', requestId });
            this.fail(error);

            return false;
        }
    }

    private fail(error: unknown): void {
        this.emit({ type: 'failed', message: errorText(error), processAlive: this.running });
    }

    private handleFrame(transport: JsonRpcTransport, frame: JsonRpcFrame): void {
        if (this.transport !== transport) {
            return;
        }

        const id = typeof frame.id === 'number' || typeof frame.id === 'string' ? frame.id : null;

        if (this.replaying !== null && id === null) {
            if (isReplayed(frame.params)) {
                this.replaying.marked = true;
            } else if (this.replaying.marked) {
                this.replaying = null;
            }
        }

        if (frame.method === 'session/update' && id === null) {
            if (this.v2 === null) {
                this.sessionUpdate(frame.params);

                return;
            }

            const heard = this.v2.update(frame.params);

            for (const params of heard.updates) {
                this.sessionUpdate(params);
            }

            if (heard.state !== null && heard.sessionId === this.sessionId) {
                this.turnState(heard.state);
            }

            return;
        }

        if (frame.method === COPILOT_SESSION_EVENT && id === null && this.spec.kind === 'copilot') {
            this.foreground(copilotForegroundOf(frame.params, this.sessionId));

            return;
        }

        if (frame.method === GROK_SESSION_NOTIFICATION && id === null) {
            this.emitAll(this.protocol.notification(this.sessionId, frame.params));

            return;
        }

        if (id === null) {
            return;
        }

        if (typeof frame.method === 'string' && GROK_QUESTION_METHODS.includes(frame.method)) {
            const question = this.protocol.question(id, this.sessionId, frame.params);

            if (question === null) {
                transport.respondError(id, INVALID_PARAMS, 'Not a question of this session');

                return;
            }

            this.ask(transport, question);

            return;
        }

        if (frame.method !== 'session/request_permission') {
            transport.respondError(id, METHOD_NOT_FOUND, `${nameOf(this.client)} does not handle ${String(frame.method)}`);

            return;
        }

        const params = this.v2 === null ? frame.params : this.v2.permission(frame.params);
        // Before any runtime mode answers it: a question is never the agent's to allow.
        const interaction = this.protocol.interaction(id, this.sessionId, params);

        if (interaction !== null) {
            this.ask(transport, interaction);

            return;
        }

        const servers = this.mcpServers.map((server) => server.name);
        const permission: AcpPermission | null =
            this.subagents.permission(id, params, servers) ?? this.protocol.permission(id, this.sessionId, params, servers);

        if (permission === null) {
            transport.respondError(id, INVALID_PARAMS, 'Not a permission request of this session');

            return;
        }

        this.heard(permission.events);

        if (this.prompt?.cancelled) {
            this.emitAll(permission.events.filter((event) => event.type !== 'approval.requested'));
            const answer = this.cancelRequests().find((cancelled) => cancelled.requestId === permission.requestId);

            if (answer) {
                transport.respond(answer.rpcId, answer.result);
            }

            return;
        }

        const byMode = permission.allowsOnce && autoAllows(this.runtimeMode, permission.kind, this.inFolders(permission.request));

        if (byMode || this.allowsMcpTool(permission.request)) {
            this.emitAll(permission.events.filter((event) => event.type !== 'approval.requested'));
            const answer = this.answer(permission.requestId, 'allow');

            if (answer) {
                this.respond(permission.requestId, answer.rpcId, answer.result);
            }

            return;
        }

        const reason = this.leavesFolders(permission.request);

        this.emitAll(
            reason === null ? permission.events : permission.events.map((event) => (event.type === 'approval.requested' ? { ...event, reason } : event))
        );
    }

    /* One update of the chat's session or of a subagent's, as version 1 sends it. */
    private sessionUpdate(params: unknown): void {
        if (this.sessionId === '' || this.replaying !== null) {
            this.holdEarly(params);

            return;
        }

        const events = this.subagents.update(this.sessionId, params) ?? this.protocol.update(this.sessionId, params);
        this.heard(events);
        this.emitAll(events);

        for (const event of events) {
            if (event.type === 'tool.done' && this.daemons.delete(event.ref)) {
                this.emit({ type: 'background.ended', taskId: event.ref });
            }
        }

        this.watchSilence(events);
    }

    /*
     * What the session says it does, over version 2: going idle ends the prompt's turn with the stop reason and the usage
     * a version 1 answer would carry, and ends a turn the agent opened itself once that reached the thread.
     */
    private turnState(state: AcpTurnState): void {
        const turn = this.prompt;
        this.busy = state.state === 'running';

        if (state.state === 'running') {
            if (turn === null) {
                this.woken ??= { spoken: false, tools: new Set() };
            } else {
                turn.started = true;
            }

            return;
        }

        if (turn !== null) {
            if (turn.crosses && !turn.started && !turn.answered) {
                return;
            }

            this.report(state.result);
            this.closePrompt();
            this.keepDaemons();
            this.emitAll(this.finishIdle(state.result, turn));

            return;
        }

        const woken = this.woken;
        this.forgetWake();

        if (woken?.spoken === true) {
            this.emitAll(this.finishIdle(state.result, null));
        }
    }

    /* The end of a turn over version 2, where a failure is a stop reason with the error a version 1 prompt is refused with. */
    private finishIdle(result: AcpIdleResult, turn: PromptState | null): BackendEvent[] {
        if (turn?.cancelled === true || result.stopReason !== 'error') {
            return turn === null ? this.protocol.finish(result, undefined) : this.finishPrompt(result, turn);
        }

        if (!isRecord(result.error)) {
            return this.protocol.abort(turn?.promptId, `${this.spec.name} ended this turn on an error and did not say why.`);
        }

        const { code, data } = result.error;
        const known = typeof code === 'number' ? code : null;
        const limit = acpErrorLimit(known, data, this.spec.kind ?? null);
        const text = rpcErrorText(result.error);

        return turn === null ? this.protocol.abort(undefined, text, limit) : this.failPrompt(turn, known, text, limit);
    }

    /* The answer to a permission request, of the chat's own session or of a subagent's. */
    private answer(requestId: string, decision: ApprovalDecision): AcpAnswer | null {
        return this.subagents.answer(requestId, decision) ?? this.protocol.answer(requestId, decision);
    }

    private cancelRequests(): Array<{ requestId: string; rpcId: number | string; result: unknown }> {
        return [...this.protocol.cancelRequests(), ...this.subagents.cancelRequests()];
    }

    private ask(transport: JsonRpcTransport, question: AcpQuestion): void {
        this.heard(question.events);

        if (this.prompt?.cancelled) {
            this.emitAll(question.events.filter((event) => event.type !== 'question.requested'));
            const cancelled = this.protocol.cancelQuestion(question.requestId);

            if (cancelled) {
                transport.respond(cancelled.rpcId, cancelled.result);
            }

            return;
        }

        this.emitAll(question.events);
    }

    /*
     * Copilot's root agent starting or ending its foreground work. Its idle ends the prompt's turn while a shell it runs
     * on still holds the response; that shell shows as background work before the turn ends, so a task waiting on this
     * chat stays open until the response comes. A turn the agent opens itself meanwhile ends on its own idle.
     */
    private foreground(state: 'running' | 'idle' | null): void {
        const turn = this.prompt;

        if (state === 'running') {
            if (turn !== null) {
                turn.started = true;
            } else {
                this.woken ??= { spoken: false, tools: new Set() };
            }

            return;
        }

        if (state !== 'idle') {
            return;
        }

        // The answer to a schema comes only with the response, so such a turn waits for it.
        if (turn !== null && turn.started && turn.asked === null) {
            this.closePrompt();
            const taskId = `held-prompt-${++this.releasedCount}`;
            const ref = this.protocol.runningAsyncCall;
            this.released.set(turn, taskId);
            this.emit({
                type: 'background.started',
                taskId,
                ref,
                monitor: false,
                description: ref === null ? `${this.spec.name} works on in the background` : null
            });
            this.emitAll(this.protocol.finish({ stopReason: 'end_turn' }, turn.promptId, turn.cancelled));

            return;
        }

        const woken = this.woken;

        if (turn === null && woken !== null) {
            this.woken = null;

            if (woken.spoken) {
                this.emitAll(this.protocol.finish({ stopReason: 'end_turn' }, undefined));
            }
        }
    }

    /*
     * What the agent said with no prompt open, which may be a turn it opened itself. For an agent whose replies end on a
     * `usage_update`, that update ends the turn once `WAKE_QUIET_MS` pass without new output, and new output, a tool
     * that ends included, keeps it open. For one whose replies end on quiet, any update starts that wait again.
     */
    private heard(events: readonly BackendEvent[]): void {
        if (this.prompt !== null || events.length === 0) {
            return;
        }

        // Over version 2 the session says when it goes idle, so no quiet has to stand in for the end of a reply.
        if (this.v2 !== null) {
            if (this.woken !== null && events.some(opensWake)) {
                this.woken.spoken = true;
            }

            return;
        }

        if (this.spec.repliesEndOnQuiet === true) {
            this.heardQuiet(events);

            return;
        }

        if (this.spec.repliesEndOnUsage !== true) {
            if (this.woken !== null) {
                this.woken.spoken = true;
            }

            return;
        }

        if (events.some((event) => opensWake(event) || event.type === 'tool.done')) {
            this.clearWakeEnd();

            if (events.some(opensWake)) {
                this.woken = { spoken: true, tools: new Set() };
            }

            return;
        }

        if (this.woken?.spoken !== true || !events.some((event) => event.type === 'usage')) {
            return;
        }

        this.endWakeSoon();
    }

    /*
     * Grok's own wake has no end signal, so its reply ends once `WAKE_QUIET_MS` pass with no update, while no call it
     * started there runs and no request waits for a person.
     */
    private heardQuiet(events: readonly BackendEvent[]): void {
        if (events.some(opensWake)) {
            this.woken ??= { spoken: false, tools: new Set() };
            this.woken.spoken = true;
        }

        const woken = this.woken;

        if (woken === null) {
            return;
        }

        trackCalls(woken.tools, events);
        this.hearQuiet();
    }

    private hearQuiet(): void {
        if (this.spec.repliesEndOnQuiet !== true || this.prompt !== null || this.woken?.spoken !== true) {
            return;
        }

        if (this.woken.tools.size > 0 || this.protocol.asking) {
            this.clearWakeEnd();

            return;
        }

        this.endWakeSoon();
    }

    private endWakeSoon(): void {
        this.clearWakeEnd();

        this.wakeEnd = this.clock.setTimeout(() => {
            this.wakeEnd = null;

            if (this.prompt === null && this.woken !== null) {
                this.woken = null;
                this.emitAll(this.protocol.finish({ stopReason: 'end_turn' }, undefined));
            }
        }, WAKE_QUIET_MS);
    }

    /*
     * agy can leave a prompt open with no update at all, as after a 502 from Google. Every update starts the host's quiet
     * watch again while no call of the prompt runs and no request waits. A person then reads
     * a note and decides, since nothing stops a process they did not stop.
     */
    private watchSilence(events: readonly BackendEvent[]): void {
        const turn = this.prompt;

        if (this.spec.silentPrompts !== true || turn === null) {
            return;
        }

        trackCalls(turn.tools, events);

        if (turn.tools.size === 0 && !this.protocol.asking) {
            this.emit({ type: 'quiet.watch' });
        }
    }

    private clearWakeEnd(): void {
        if (this.wakeEnd !== null) {
            this.clock.clearTimeout(this.wakeEnd);
            this.wakeEnd = null;
        }
    }

    private forgetWake(): void {
        this.woken = null;
        this.clearWakeEnd();
    }

    /* The commands under `daemonFlag` still running as their prompt ends, which the agent runs on past its turn. */
    private keepDaemons(): void {
        const flag = this.spec.daemonFlag;

        if (flag === undefined) {
            return;
        }

        for (const ref of this.protocol.runningCalls(flag)) {
            if (!this.daemons.has(ref)) {
                this.daemons.add(ref);
                this.emit({ type: 'background.started', taskId: ref, ref, monitor: false, description: null });
            }
        }
    }

    /*
     * Stops the commands the agent runs on past its turn: `session/cancel` with no prompt open, after which the agent
     * reports each one failed. With a prompt open it would cancel that prompt too, so the stop waits for the turn.
     */
    private stopDaemon(taskId: string): void {
        const transport = this.transport;

        if (!this.daemons.has(taskId) || transport === null) {
            this.emit({ type: 'stop.refused', taskId, message: `${this.spec.name} runs no such command.` });

            return;
        }

        if (this.prompt !== null) {
            this.emit({
                type: 'stop.refused',
                taskId,
                message: `${this.spec.name} stops this command only with its running turn. Stop the turn or wait until it ends.`
            });

            return;
        }

        try {
            transport.notify('session/cancel', { sessionId: this.sessionId });
        } catch (error) {
            this.fail(error);
        }
    }

    /* The response of a prompt whose turn ended on the agent's idle: it ends the background work and closes no newer turn. */
    private endReleased(turn: PromptState): boolean {
        const taskId = this.released.get(turn);

        if (taskId === undefined) {
            return false;
        }

        this.released.delete(turn);
        this.emit({ type: 'background.ended', taskId });

        return true;
    }

    /* Holds an update until the session is known; of a history a load replays, only the commands, since the thread has the rest. */
    private holdEarly(params: unknown): void {
        const update = sessionUpdateOf(params);

        if (update !== null && (this.replaying === null || update.commands !== null)) {
            this.early.push(params);
        }
    }

    /* Drops the process and everything that only counted while it ran. */
    private letGo(): void {
        this.transport = null;
        this.closePrompt();
        this.released.clear();
        this.daemons.clear();
        this.forgetWake();
        // The exit tells the thread the compact will not come.
        this.forgetCompact();
        this.cancelRequests();
        this.subagents.clear();
    }

    private handleExit(transport: JsonRpcTransport, exitCode: number | null, stderr: string | null, signal: string | null): void {
        if (this.transport !== transport) {
            return;
        }

        this.letGo();

        if (this.resuming) {
            return;
        }

        this.emit({ type: 'exit', exitCode, ...(stderr === null ? {} : { stderr }), ...(signal === null ? {} : { signal }) });
    }

    /* A canceled turn still spent what it reports. */
    private report(result: unknown): void {
        reportAcpUsage(this.spec, result, { sessionId: this.sessionId, cwd: this.launch.cwd, model: this.model ?? this.selection.model });
    }

    private emitAll(events: BackendEvent[]): void {
        for (const event of events) {
            this.emit(event);
        }
    }

    private emit(event: BackendEvent): void {
        if (event.type === 'model') {
            this.model = event.model;

            if (this.session?.models) {
                this.session.models.current = event.model;
            }
        }

        if (event.type === 'permissions' && this.session?.modes) {
            this.session.modes.current = event.permissionMode;
        }

        const listsCommands = event.type === 'session' && event.slashCommands !== undefined;

        if (event.type === 'session' && event.slashCommands !== undefined) {
            this.commands = event.slashCommands;
            this.commandsListed = true;
            this.spec.onCommands?.(event.slashCommands);
        }

        if (event.type === 'usage' && event.contextWindow !== undefined && !this.contextReported) {
            this.contextReported = true;
            this.spec.onContextReport?.();
        }

        this.host.onEvent(event);

        if (listsCommands) {
            this.releaseCompact();
        }
    }
}

/* The `createBackend` of a provider whose agent speaks ACP. */
export function createAcpBackend(spec: AcpAgentSpec): (launch: BackendLaunch, host: BackendHost) => ChatBackend {
    return (launch, host) => new AcpBackend(launch, host, spec);
}
