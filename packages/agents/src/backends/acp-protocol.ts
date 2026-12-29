import { isDeepStrictEqual } from 'node:util';
import type { AgentKind, ChatFileChange, ChatQuestion, ChatTurnLimit, RuntimeMode } from '@adecore/agent-contracts';
import { diffLines, type Change } from '@adecore/merge';
import { isRecord } from '@adecore/utils/record';
import { z } from 'zod';
import { filledStr } from '../fields.ts';
import { MODE_ORDER } from '../modes.ts';
import { cleanTitle } from '../title-file.ts';
import { announcesSchemas } from './acp-structured-output.ts';
import type { ApprovalDecision, BackendEvent } from './backend.ts';

/*
 * The Agent Client Protocol (https://agentclientprotocol.com), version 1, as far as a chat needs it.
 * Every schema is loose: an agent may add fields, and a field or an update this version does not
 * know is ignored rather than refused, as the protocol asks of a client.
 */

// The code an agent answers `session/new` or `session/load` with when it needs `authenticate` first.
export const ACP_AUTH_REQUIRED = -32000;

const ContentBlockSchema = z.looseObject({ type: z.string(), text: z.string().optional() });

const ContentChunkSchema = z.looseObject({ content: ContentBlockSchema, messageId: z.string().nullish() });

const ToolCallSchema = z.looseObject({
    toolCallId: z.string(),
    title: z.string().nullish(),
    name: z.string().nullish(),
    kind: z.string().nullish(),
    status: z.string().nullish(),
    content: z.array(z.unknown()).nullish(),
    locations: z.array(z.unknown()).nullish(),
    rawInput: z.unknown().optional(),
    rawOutput: z.unknown().optional()
});

const DiffSchema = z.looseObject({ type: z.literal('diff'), path: z.string(), oldText: z.string().nullish(), newText: z.string() });

// A diff as version 2 sends it: the files it touches, and the patch of them where the agent made one.
const PatchSchema = z.looseObject({
    type: z.literal('diff'),
    changes: z.array(z.unknown()),
    patch: z.looseObject({ format: z.string(), text: z.string() }).nullish()
});

const PatchChangeSchema = z.looseObject({ operation: z.string(), path: z.string() });

const ToolContentSchema = z.looseObject({ type: z.literal('content'), content: ContentBlockSchema });

const LocationSchema = z.looseObject({ path: z.string() });

const PlanEntrySchema = z.looseObject({ content: z.string(), status: z.string(), priority: z.string().optional() });

const CommandSchema = z.looseObject({ name: z.string() });

const UsageSchema = z.looseObject({
    used: z.number(),
    size: z.number(),
    cost: z.looseObject({ amount: z.number(), currency: z.string() }).nullish()
});

const PermissionOptionSchema = z.looseObject({ optionId: z.string(), name: z.string(), kind: z.string() });

const PermissionRequestSchema = z.looseObject({
    sessionId: z.string(),
    toolCall: ToolCallSchema,
    options: z.array(PermissionOptionSchema)
});

/*
 * Grok's questions to the person (`_x.ai/ask_user_question` in xai-org/grok-build, `ask_user_question/types.rs`). The
 * answer goes back keyed by the question's text, each a list of the labels picked.
 */
export const GROK_QUESTION_METHODS: readonly string[] = ['_x.ai/ask_user_question', 'x.ai/ask_user_question'];

const GrokQuestionSchema = z.looseObject({
    question: z.string(),
    header: z.string().nullish(),
    options: z.array(z.unknown()).nullish(),
    multiSelect: z.boolean().nullish()
});

const GrokChoiceSchema = z.looseObject({ label: z.string(), description: z.string().nullish() });

const GrokQuestionRequestSchema = z.looseObject({ sessionId: z.string(), questions: z.array(z.unknown()) });

// The label Grok takes for an answer in a person's own words, which ride along as the question's `notes`.
const GROK_OWN_ANSWER = 'Other';

/*
 * The prefix Antigravity's ACP server 1.4.1 gives the tool call of a question it asks over `session/request_permission`,
 * one request per question with an option per choice (`ExternalOnInteractionHook`).
 */
const INTERACTION_PREFIX = 'interaction_';

export const SessionNotificationSchema = z.looseObject({ sessionId: z.string(), update: z.looseObject({ sessionUpdate: z.string() }) });

/* Grok's own notifications beside `session/update`, in the same shape (Grok CLI 1.0.70). */
export const GROK_SESSION_NOTIFICATION = '_x.ai/session_notification';

/*
 * Grok's request that hands a running prompt a message `{ sessionId, text }`. Grok CLI 1.0.70 answers
 * `{ result: { status: 'queued' } }` at once, lets a running tool finish and has the model read the message at its next step.
 */
export const GROK_INTERJECT = '_x.ai/interject';

const GrokInterjectedSchema = z.looseObject({ status: z.string() });

/* Whether Grok took an interjection into the running prompt. Its status sits a level deeper than a result's own field, so both levels count. */
export function interjectionQueued(result: unknown): boolean {
    const nested = z.looseObject({ result: GrokInterjectedSchema }).safeParse(result);
    const answer = nested.success ? nested.data.result : GrokInterjectedSchema.safeParse(result).data;

    return answer?.status === 'queued';
}

const GrokCompactedSchema = z.looseObject({
    sessionUpdate: z.literal('auto_compact_completed'),
    tokens_before: z.number().int().nonnegative().nullish(),
    tokens_after: z.number().int().nonnegative().nullish()
});

/*
 * Copilot's own session events, sent only for the types `initialize` lists under `clientCapabilities._meta`. Copilot
 * holds the `session/prompt` response while an async shell it attached runs (github/copilot-cli#5293), so its root
 * agent's `assistant.idle` is what ends a foreground turn. No capture of our own shows these shapes.
 */
export const COPILOT_SESSION_EVENT = 'github.com/copilot/sessionEvent';

export const COPILOT_CLIENT_META = { 'github.com/copilot': { events: ['assistant.turn_start', 'assistant.idle'] } };

const CopilotSessionEventSchema = z.looseObject({
    sessionId: z.string(),
    type: z.string(),
    agentId: z.string().optional(),
    data: z.looseObject({ aborted: z.boolean().optional() }).optional()
});

/* Whether the root agent of the session starts or ends its foreground work; null for a subagent's event, an aborted one or any other. */
export function copilotForegroundOf(params: unknown, sessionId: string): 'running' | 'idle' | null {
    const event = CopilotSessionEventSchema.safeParse(params);

    if (!event.success || event.data.sessionId !== sessionId || event.data.agentId !== undefined || event.data.data?.aborted === true) {
        return null;
    }

    return event.data.type === 'assistant.turn_start' ? 'running' : event.data.type === 'assistant.idle' ? 'idle' : null;
}

const PromptResponseSchema = z.looseObject({ stopReason: z.string() });

const tokenCount = z.number().int().nonnegative();

// Unstable in the protocol (`PromptResponse.usage`); only the three totals are required.
const PromptUsageSchema = z.looseObject({
    totalTokens: tokenCount,
    inputTokens: tokenCount,
    outputTokens: tokenCount,
    thoughtTokens: tokenCount.nullish(),
    cachedReadTokens: tokenCount.nullish(),
    cachedWriteTokens: tokenCount.nullish()
});

/* The tokens of one turn with their kinds apart, as a usage record keeps them: `reasoning` is a part of `output`. */
export interface AcpTurnUsage {
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    reasoning: number;
}

/*
 * The `usage` a `session/prompt` response carries, or null where the agent reports none. The protocol
 * leaves open whether the input holds the cached part, so the total decides: when the kinds add up
 * to more than it, the input counted the cache too and loses it here.
 */
export function promptUsageOf(result: unknown): AcpTurnUsage | null {
    const response = z.looseObject({ usage: PromptUsageSchema }).safeParse(result);

    if (!response.success) {
        return null;
    }

    const usage = response.data.usage;
    const cacheRead = usage.cachedReadTokens ?? 0;
    const cacheWrite = usage.cachedWriteTokens ?? 0;
    const apart = usage.inputTokens + usage.outputTokens + cacheRead + cacheWrite <= usage.totalTokens;
    const input = apart ? usage.inputTokens : Math.max(0, usage.inputTokens - cacheRead - cacheWrite);

    if (input + cacheRead + cacheWrite + usage.outputTokens === 0) {
        return null;
    }

    return { input, cacheRead, cacheWrite, output: usage.outputTokens, reasoning: usage.thoughtTokens ?? 0 };
}

const ModeStateSchema = z.looseObject({
    currentModeId: z.string(),
    availableModes: z.array(z.unknown())
});

const ModeSchema = z.looseObject({ id: z.string(), name: z.string() });

const SelectValueSchema = z.looseObject({ value: z.string(), name: z.string(), description: z.string().nullish(), _meta: z.unknown().optional() });

const ConfigOptionSchema = z.looseObject({
    id: z.string(),
    name: z.string(),
    type: z.string(),
    category: z.string().nullish(),
    currentValue: z.unknown().optional(),
    options: z.array(z.unknown()).optional()
});

// Models as agents reported them before the protocol moved them into config options; still sent by some.
const ModelStateSchema = z.looseObject({
    currentModelId: z.string(),
    availableModels: z.array(z.unknown())
});

const ModelEntrySchema = z.looseObject({ modelId: z.string(), name: z.string(), description: z.string().nullish(), _meta: z.unknown().optional() });

/*
 * The reasoning effort a model lists in its `_meta` (`reasoningEfforts`, `reasoningEffort`), as Grok does over protocol 1.
 * Absent where the model lists none or none it runs at.
 */
function metaThoughtLevel(meta: unknown): AcpThoughtLevel | undefined {
    if (!isRecord(meta) || meta.supportsReasoningEffort === false || !Array.isArray(meta.reasoningEfforts)) {
        return undefined;
    }

    const choices: AcpChoice[] = [];
    let preset: string | null = null;

    for (const entry of meta.reasoningEfforts) {
        if (!isRecord(entry)) {
            continue;
        }

        const id = nonEmpty(entry.value) ?? nonEmpty(entry.id);

        if (id === null || choices.some((choice) => choice.id === id)) {
            continue;
        }

        choices.push({ id, name: nonEmpty(entry.label) ?? id, description: nonEmpty(entry.description) });

        if (preset === null && (entry.default === true || entry.isDefault === true)) {
            preset = id;
        }
    }

    const named = nonEmpty(meta.reasoningEffort);
    const current = named !== null && choices.some((choice) => choice.id === named) ? named : preset;

    return current === null ? undefined : { configId: null, current, choices };
}

function nonEmpty(value: unknown): string | null {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/* The context window an agent names for a model in the model's `_meta` (`totalContextTokens`, not part of the protocol); null where it names none. */
function contextWindowOf(meta: unknown): number | null {
    const tokens = isRecord(meta) ? meta.totalContextTokens : undefined;

    return typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens > 0 ? tokens : null;
}

/*
 * The context tokens an agent counts outside the protocol, in `_meta.totalTokens`: Grok CLI 1.0.62 sends no `usage_update`
 * and puts the session's count there, on every `session/update` notification and on the `session/prompt` response.
 */
function vendorContextTokens(meta: unknown): number | null {
    const tokens = isRecord(meta) ? meta.totalTokens : undefined;

    return typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens > 0 ? tokens : null;
}

const AuthMethodSchema = z.looseObject({
    id: z.string(),
    name: z.string(),
    description: z.string().nullish(),
    type: z.string().optional(),
    args: z.array(z.string()).optional(),
    env: z.unknown().optional(),
    _meta: z.unknown().optional()
});

/* One way an agent offers to sign in. */
export interface AcpAuthMethod {
    id: string;
    name: string;
    description: string | null;
    // `agent` has the agent run the sign-in itself on `authenticate`, `terminal` has a person run a command in a
    // terminal, `env_var` reads a key from the environment. Any other type is kept as the agent named it.
    type: string;
    // For `terminal`: a command of its own, or null where the arguments follow the agent's own command, and what the
    // sign-in adds to the environment.
    terminal: { command: string | null; args: string[]; env: Record<string, string> } | null;
}

/* The variables of a terminal sign-in, which version 1 sends as a record and version 2 as a list of names and values. */
function authEnv(env: unknown): Record<string, string> {
    const entries: unknown[] = Array.isArray(env)
        ? env.map((entry) => (isRecord(entry) ? [entry.name, entry.value] : []))
        : isRecord(env)
          ? Object.entries(env)
          : [];

    return Object.fromEntries(
        entries.filter((entry): entry is [string, string] => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string')
    );
}

/*
 * A sign-in method as the agent listed it. A terminal sign-in comes typed (`type: "terminal"`, as agy 1.5.27 sends one
 * to a client that announces it runs them) or in `_meta["terminal-auth"]` with a command of its own (Copilot 1.0.101).
 */
function authMethodOf(method: z.infer<typeof AuthMethodSchema>): AcpAuthMethod {
    const meta = isRecord(method._meta) && isRecord(method._meta['terminal-auth']) ? method._meta['terminal-auth'] : null;
    const base = { id: method.id, name: method.name, description: method.description ?? null };

    if (meta !== null && typeof meta.command === 'string' && meta.command !== '') {
        const args = Array.isArray(meta.args) ? meta.args.filter((arg): arg is string => typeof arg === 'string') : [];

        return { ...base, type: 'terminal', terminal: { command: meta.command, args, env: authEnv(meta.env) } };
    }

    if (method.type === 'terminal') {
        return { ...base, type: 'terminal', terminal: { command: null, args: method.args ?? [], env: authEnv(method.env) } };
    }

    return { ...base, type: method.type ?? 'agent', terminal: null };
}

const InitializeResponseSchema = z.looseObject({
    protocolVersion: z.number(),
    agentCapabilities: z
        .looseObject({
            loadSession: z.boolean().optional(),
            promptCapabilities: z.looseObject({ image: z.boolean().optional(), embeddedContext: z.boolean().optional() }).optional(),
            mcpCapabilities: z.looseObject({ http: z.boolean().optional(), sse: z.boolean().optional() }).optional(),
            sessionCapabilities: z
                .looseObject({
                    resume: z.unknown().optional(),
                    additionalDirectories: z.unknown().optional(),
                    close: z.unknown().optional(),
                    delete: z.unknown().optional(),
                    fork: z.unknown().optional()
                })
                .optional()
        })
        .optional(),
    authMethods: z.array(z.unknown()).optional(),
    agentInfo: z.looseObject({ name: z.string(), title: z.string().nullish(), version: z.string() }).nullish()
});

const SessionResponseSchema = z.looseObject({ sessionId: z.string().optional() });

function validItems<T>(schema: z.ZodType<T>, items: readonly unknown[] | null | undefined): T[] {
    return (items ?? []).flatMap((item) => {
        const parsed = schema.safeParse(item);

        return parsed.success ? [parsed.data] : [];
    });
}

interface AcpAgentInfo {
    name: string;
    title: string | null;
    version: string;
}

export interface AcpAgentCapabilities {
    protocolVersion: number;
    loadSession: boolean;
    resumeSession: boolean;
    additionalDirectories: boolean;
    // Whether the agent takes `session/close`, which ends a session it would otherwise keep.
    closeSession: boolean;
    // Whether the agent takes `session/delete`, which also drops a session from the history it lists.
    deleteSession: boolean;
    // Whether the agent takes `session/fork`, which copies a session into a new one.
    forkSession: boolean;
    images: boolean;
    // Whether a prompt may carry a file's text as a `resource` block.
    embeddedContext: boolean;
    // The MCP transports a session request may name besides stdio, which every agent takes.
    mcp: { http: boolean; sse: boolean };
    // Whether a prompt may carry a JSON Schema for its answer, by the proposal in `acp-structured-output.ts`.
    outputSchemas: boolean;
    authMethods: string[];
    // The same methods with how each one signs in.
    auth: AcpAuthMethod[];
    agent: AcpAgentInfo | null;
    // The version it names in `agentInfo`, or in the `_meta` of its answer as Grok does; null for one that names none.
    version: string | null;
}

export function parseInitialize(result: unknown): AcpAgentCapabilities {
    const parsed = InitializeResponseSchema.safeParse(result);

    if (!parsed.success) {
        throw new Error('initialize failed: the agent answered with something that is not an initialize response');
    }

    const capabilities = parsed.data.agentCapabilities;
    const sessions = capabilities?.sessionCapabilities;
    const agent = parsed.data.agentInfo;
    const metaVersion = isRecord(parsed.data._meta) ? parsed.data._meta.agentVersion : undefined;
    const auth = validItems(AuthMethodSchema, parsed.data.authMethods).map(authMethodOf);

    return {
        protocolVersion: parsed.data.protocolVersion,
        loadSession: capabilities?.loadSession === true,
        resumeSession: sessions?.resume !== undefined && sessions.resume !== null,
        additionalDirectories: sessions?.additionalDirectories !== undefined && sessions.additionalDirectories !== null,
        closeSession: sessions?.close !== undefined && sessions.close !== null,
        deleteSession: sessions?.delete !== undefined && sessions.delete !== null,
        forkSession: sessions?.fork !== undefined && sessions.fork !== null,
        images: capabilities?.promptCapabilities?.image === true,
        embeddedContext: capabilities?.promptCapabilities?.embeddedContext === true,
        mcp: { http: capabilities?.mcpCapabilities?.http === true, sse: capabilities?.mcpCapabilities?.sse === true },
        outputSchemas: announcesSchemas(capabilities?.promptCapabilities),
        authMethods: auth.map((method) => method.id),
        auth,
        agent: agent ? { name: agent.name, title: agent.title ?? null, version: agent.version } : null,
        version: filledStr(agent?.version) ?? filledStr(metaVersion)
    };
}

interface AcpModel {
    id: string;
    name: string;
    description: string | null;
    // In tokens, where the agent names it.
    contextWindow: number | null;
    // The reasoning effort the model lists in its `_meta`, for a model picked with `session/set_model`.
    thoughtLevel?: AcpThoughtLevel;
}

/*
 * The models a session offers. `configId` is the config option that picks one, or null where the agent takes
 * `session/set_model`; `legacy` says it reported the older state too, so that call works where the option has no method.
 */
interface AcpModelState {
    current: string;
    models: AcpModel[];
    configId: string | null;
    legacy: boolean;
}

interface AcpMode {
    id: string;
    name: string;
}

/* The modes a session offers, with `configId` and `legacy` as for its models, here for `session/set_mode`. */
interface AcpModeState {
    current: string;
    modes: AcpMode[];
    configId: string | null;
    legacy: boolean;
}

interface AcpChoice {
    id: string;
    name: string;
    description: string | null;
}

/*
 * The reasoning effort a session offers: the config option that sets it, the value it runs at and the values it takes.
 * `configId` is null where the effort goes as `_meta.reasoningEffort` on `session/set_model`.
 */
export interface AcpThoughtLevel {
    configId: string | null;
    current: string;
    choices: AcpChoice[];
}

/* What `session/new`, `session/load` or `session/resume` said about the session, for a host that fills its catalog from it. */
export interface AcpSessionInfo {
    sessionId: string;
    agent: AcpAgentInfo | null;
    models: AcpModelState | null;
    modes: AcpModeState | null;
    // A config option of the `thought_level` category, or one with the id `reasoning_effort` where an agent sets no category.
    thoughtLevel: AcpThoughtLevel | null;
}

type ConfigOption = z.infer<typeof ConfigOptionSchema>;

function selectValues(option: ConfigOption): Array<z.infer<typeof SelectValueSchema>> {
    const flat = (option.options ?? []).flatMap((entry) => (isRecord(entry) && Array.isArray(entry.options) ? entry.options : [entry]));

    return validItems(SelectValueSchema, flat);
}

function selectOption(options: ConfigOption[], category: string): ConfigOption | null {
    return options.find((option) => option.type === 'select' && option.category === category && typeof option.currentValue === 'string') ?? null;
}

function thoughtOption(options: ConfigOption[]): ConfigOption | null {
    return (
        selectOption(options, 'thought_level') ??
        options.find((option) => option.type === 'select' && option.id === 'reasoning_effort' && typeof option.currentValue === 'string') ??
        null
    );
}

type AcpSessionState = Omit<AcpSessionInfo, 'sessionId' | 'agent'>;

/* What a response or an update that carries the session's config options says of them; undefined when it carries none. */
export function configStateOf(result: unknown): AcpSessionState | undefined {
    if (!isRecord(result) || !Array.isArray(result.configOptions)) {
        return undefined;
    }

    return sessionState(validItems(ConfigOptionSchema, result.configOptions), null, null);
}

export function parseSessionInfo(result: unknown, sessionId: string, agent: AcpAgentInfo | null): AcpSessionInfo {
    const record = isRecord(result) ? result : {};
    const options = validItems(ConfigOptionSchema, Array.isArray(record.configOptions) ? record.configOptions : []);

    return { sessionId, agent, ...sessionState(options, record.modes, record.models) };
}

function sessionState(options: ConfigOption[], modes: unknown, models: unknown): AcpSessionState {
    const modelOption = selectOption(options, 'model');
    const modeOption = selectOption(options, 'mode');
    const thought = thoughtOption(options);
    const modeState = ModeStateSchema.safeParse(modes);
    const modelState = ModelStateSchema.safeParse(models);
    const entries = modelState.success ? validItems(ModelEntrySchema, modelState.data.availableModels) : [];
    // Grok CLI 1.0.62 offers its models as a config option too, but names their windows only in the older field.
    const windows = new Map(entries.map((model) => [model.modelId, contextWindowOf(model._meta)]));

    return {
        models: modelOption
            ? {
                  current: modelOption.currentValue as string,
                  models: selectValues(modelOption).map((value) => ({
                      id: value.value,
                      name: value.name,
                      description: null,
                      contextWindow: contextWindowOf(value._meta) ?? windows.get(value.value) ?? null
                  })),
                  configId: modelOption.id,
                  legacy: modelState.success
              }
            : modelState.success
              ? {
                    current: modelState.data.currentModelId,
                    models: entries.map((model) => {
                        const level = metaThoughtLevel(model._meta);

                        return {
                            id: model.modelId,
                            name: model.name,
                            description: model.description ?? null,
                            contextWindow: contextWindowOf(model._meta),
                            ...(level === undefined ? {} : { thoughtLevel: level })
                        };
                    }),
                    configId: null,
                    legacy: true
                }
              : null,
        modes: modeOption
            ? {
                  current: modeOption.currentValue as string,
                  modes: selectValues(modeOption).map((value) => ({ id: value.value, name: value.name })),
                  configId: modeOption.id,
                  legacy: modeState.success
              }
            : modeState.success
              ? {
                    current: modeState.data.currentModeId,
                    modes: validItems(ModeSchema, modeState.data.availableModes).map((mode) => ({ id: mode.id, name: mode.name })),
                    configId: null,
                    legacy: true
                }
              : null,
        thoughtLevel: thought
            ? {
                  configId: thought.id,
                  current: thought.currentValue as string,
                  choices: selectValues(thought).map((value) => ({ id: value.value, name: value.name, description: value.description ?? null }))
              }
            : modelOption === null && modelState.success
              ? (metaThoughtLevel(entries.find((model) => model.modelId === modelState.data.currentModelId)?._meta) ?? null)
              : null
    };
}

function commandNames(commands: unknown): string[] {
    return validItems(CommandSchema, Array.isArray(commands) ? commands : []).map((command) => command.name);
}

/* The session a `session/update` notification is for, and the commands it lists when it is an `available_commands_update`; null when it does not parse. */
export function sessionUpdateOf(params: unknown): { sessionId: string; commands: string[] | null } | null {
    const notification = SessionNotificationSchema.safeParse(params);

    if (!notification.success) {
        return null;
    }

    const update = notification.data.update;

    return {
        sessionId: notification.data.sessionId,
        commands: update.sessionUpdate === 'available_commands_update' ? commandNames(update.availableCommands) : null
    };
}

/* Whether a notification says it replays history, as Grok 1.0.70 marks every frame a `session/load` replays. */
export function isReplayed(params: unknown): boolean {
    return isRecord(params) && isRecord(params._meta) && params._meta.isReplay === true;
}

export function sessionIdOf(result: unknown): string | null {
    const parsed = SessionResponseSchema.safeParse(result);

    return parsed.success ? (parsed.data.sessionId ?? null) : null;
}

/* The agent's own mode ids per runtime mode, best first. */
export type AcpModeMap = Partial<Record<RuntimeMode, readonly string[]>>;

/*
 * The agent mode a runtime mode runs in: the first id the agent offers for that mode, else for the
 * next narrower one, and so on down to `supervised`. Never a wider one; null when nothing fits.
 */
export function resolveAcpMode(requested: RuntimeMode, map: AcpModeMap, offered: readonly string[]): { modeId: string; runtimeMode: RuntimeMode } | null {
    for (let index = MODE_ORDER.indexOf(requested); index >= 0; index--) {
        const runtimeMode = MODE_ORDER[index]!;
        const modeId = (map[runtimeMode] ?? []).find((candidate) => offered.includes(candidate));

        if (modeId !== undefined) {
            return { modeId, runtimeMode };
        }
    }

    return null;
}

/* The widest runtime mode a map puts an agent mode under, which is what that mode grants; null for one it does not name. */
export function runtimeModeOf(modeId: string, map: AcpModeMap): RuntimeMode | null {
    for (let index = MODE_ORDER.length - 1; index >= 0; index--) {
        const runtimeMode = MODE_ORDER[index]!;

        if ((map[runtimeMode] ?? []).includes(modeId)) {
            return runtimeMode;
        }
    }

    return null;
}

// The tool kinds whose requests a runtime mode answers on its own when the agent has no mode for it.
const AUTO_ALLOWED: Record<RuntimeMode, ReadonlySet<string> | 'all'> = {
    supervised: new Set(),
    'auto-accept-edits': new Set(['read', 'search', 'think', 'edit', 'move']),
    auto: new Set(['read', 'search', 'think', 'edit', 'move', 'fetch']),
    'full-access': 'all'
};

// The kinds that write a file, which a mode below full access allows only inside the chat's folders.
export const WRITING_KINDS: ReadonlySet<string> = new Set(['edit', 'move']);

/*
 * Whether a runtime mode answers a request of this kind on its own. `inFolders` says whether every file the call names
 * lies in the chat's folders; a call that writes outside them, or names no file at all, is a person's to allow.
 */
export function autoAllows(mode: RuntimeMode, kind: string | null, inFolders: boolean): boolean {
    const allowed = AUTO_ALLOWED[mode];

    if (allowed === 'all') {
        return true;
    }

    return kind !== null && allowed.has(kind) && (inFolders || !WRITING_KINDS.has(kind));
}

/* The hunk between two texts of the same lines, where one of them lacks the newline at its end. */
function finalNewlineDiff(lines: readonly string[], gained: boolean): string {
    const range = `${lines.length},1`;
    const line = lines.at(-1)!;
    const bare = '\\ No newline at end of file';

    return [`@@ -${range} +${range} @@`, `-${line}`, ...(gained ? [bare] : []), `+${line}`, ...(gained ? [] : [bare])].join('\n') + '\n';
}

/* The trimmed hunk between two texts, as one unified diff; null when they are the same. */
export function unifiedDiff(oldText: string, newText: string): string | null {
    const lines = (text: string): string[] => {
        const split = text === '' ? [] : text.split('\n');

        if (split.at(-1) === '') {
            split.pop();
        }

        return split;
    };

    const before = lines(oldText);
    const after = lines(newText);
    let prefix = 0;

    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
        prefix++;
    }

    let suffix = 0;

    while (suffix < before.length - prefix && suffix < after.length - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) {
        suffix++;
    }

    const removed = before.slice(prefix, before.length - suffix);
    const added = after.slice(prefix, after.length - suffix);

    if (removed.length === 0 && added.length === 0) {
        return oldText === newText ? null : finalNewlineDiff(before, newText.endsWith('\n'));
    }

    const range = (count: number): string => `${count === 0 ? prefix : prefix + 1},${count}`;

    return (
        [`@@ -${range(removed.length)} +${range(added.length)} @@`, ...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`)].join('\n') + '\n'
    );
}

type Diff = z.infer<typeof DiffSchema>;

interface EditPiece {
    old_string: string;
    new_string: string;
}

// Some agents report the whole file before and after a change. Below this many characters that is not worth taking apart.
const WHOLE_DIFF_CHARS = 8 * 1024;

// The unchanged lines a piece keeps on each side, as a unified diff has them.
const PIECE_CONTEXT_LINES = 3;

// A row is made again on an update without content of its own, such as a change of status, from the same diffs.
const knownPieces = new WeakMap<Diff, EditPiece[]>();

/* Lines with their endings, so joining them gives the text back. */
function linesOf(text: string): string[] {
    return text === '' ? [] : text.split(/(?<=\n)/);
}

/* What a diff changes: the texts as they came while they are small, otherwise each changed stretch with a few lines around it. */
function editPieces(diff: Diff): EditPiece[] {
    const oldText = diff.oldText ?? '';

    if (oldText === '' || oldText.length + diff.newText.length <= WHOLE_DIFF_CHARS) {
        return [{ old_string: oldText, new_string: diff.newText }];
    }

    const known = knownPieces.get(diff);

    if (known !== undefined) {
        return known;
    }

    const before = linesOf(oldText);
    const after = linesOf(diff.newText);
    const stretches: Change[] = [];

    for (const change of diffLines(before, after)) {
        const last = stretches.at(-1);

        if (last !== undefined && change.baseStart - last.baseEnd <= 2 * PIECE_CONTEXT_LINES) {
            last.baseEnd = change.baseEnd;
            last.otherEnd = change.otherEnd;
        } else {
            stretches.push({ ...change });
        }
    }

    const pieces = stretches.map((stretch) => ({
        old_string: before.slice(Math.max(0, stretch.baseStart - PIECE_CONTEXT_LINES), stretch.baseEnd + PIECE_CONTEXT_LINES).join(''),
        new_string: after.slice(Math.max(0, stretch.otherStart - PIECE_CONTEXT_LINES), stretch.otherEnd + PIECE_CONTEXT_LINES).join('')
    }));

    knownPieces.set(diff, pieces);

    return pieces;
}

/* The hunks of each file a `git_patch` names, by the path it has there, which is relative to the repository. */
function patchHunks(text: string): Array<{ path: string; diff: string }> {
    return text.split(/^(?=diff --git )/m).flatMap((section) => {
        const lines = section.split('\n');
        const start = lines.findIndex((line) => line.startsWith('@@'));
        const named = /^\+\+\+ b\/(.+)$/m.exec(section) ?? /^--- a\/(.+)$/m.exec(section);

        return start < 0 || named === null ? [] : [{ path: named[1]!.trim(), diff: `${lines.slice(start).join('\n').trimEnd()}\n` }];
    });
}

/*
 * The folder the paths of a patch are relative to: the one that fits the most files, then the highest. One file alone
 * cannot tell, since `docs/notes.md` also ends with the path of a `notes.md` at the root.
 */
function patchRoot(paths: readonly string[], hunks: readonly { path: string }[]): string | undefined {
    const fits = new Map<string, number>();

    for (const path of paths) {
        for (const hunk of hunks) {
            if (path === hunk.path || path.endsWith(`/${hunk.path}`)) {
                const root = path.slice(0, path.length - hunk.path.length);
                fits.set(root, (fits.get(root) ?? 0) + 1);
            }
        }
    }

    return [...fits].sort(([one, oneFits], [other, otherFits]) => otherFits - oneFits || one.length - other.length)[0]?.[0];
}

/* The files a diff of version 2 changes, each with its part of the patch; a file the patch leaves out has none. */
export function patchChanges(diff: z.infer<typeof PatchSchema>): ChatFileChange[] {
    const hunks = diff.patch?.format === 'git_patch' ? patchHunks(diff.patch.text) : [];
    const diffs = new Map(hunks.map((hunk) => [hunk.path, hunk.diff]));
    const changes = validItems(PatchChangeSchema, diff.changes);

    const root = patchRoot(
        changes.map((change) => change.path),
        hunks
    );

    return changes.map((change) => ({
        path: change.path,
        kind: change.operation === 'add' || change.operation === 'copy' ? 'add' : change.operation === 'delete' ? 'delete' : 'update',
        diff: root !== undefined && change.path.startsWith(root) ? (diffs.get(change.path.slice(root.length)) ?? '') : ''
    }));
}

/*
 * How the agent itself marks a call as a tool of an MCP server, never as a title reads: by the server and the tool
 * (`server`, with `tool` null where the agent names none, and `input` where the call wraps the tool's own), or by the
 * `<server>__<tool>` name of Grok's `use_tool` (`qualified`), which only the launch's own server names can split.
 */
type McpMark = { server: string; tool: string | null; input?: Record<string, unknown> } | { qualified: string };

// The tool agy 1.5.26 and newer runs an MCP tool through, with `ServerName`, `ToolName` and `Arguments` as its input.
const AGY_MCP_CALL = 'call_mcp_tool';

interface ToolState {
    title: string;
    name: string | null;
    kind: string | null;
    status: string | null;
    rawInput: unknown;
    rawOutput: unknown;
    // Kept from the update that marked the call, since a later update or the permission request may name only its id.
    mcp: McpMark | null;
    locations: string[];
    // Whether the call sent a location without a path, so not every file it touches is known.
    unreadLocation: boolean;
    diffs: Diff[];
    // The files of a diff that came as a patch, which has no old and new text to draw an edit from.
    patches: ChatFileChange[];
    // The diffs as they came, whose paths are read only once the call asks for permission.
    rawDiffs: unknown[];
    text: string[];
    // What the thread last heard, so an update that changes nothing about the row sends nothing. Kept as the row,
    // not its JSON: encoding a diff of a megabyte took over a millisecond on every status update.
    shown: ReturnType<typeof toolRow> | null;
    settled: boolean;
    // A person turned the call down, so whatever diff it carries was never written.
    refused: boolean;
}

// `Edit` would have the thread draw a diff of nothing until the agent sends one.
const KIND_NAMES: Record<string, string> = {
    edit: 'Change',
    delete: 'Delete',
    move: 'Move',
    think: 'Think',
    switch_mode: 'Switch mode',
    other: 'Tool'
};

// A session's title comes from its opening prompts; later ones are not kept.
const KEPT_PROMPTS = 3;

// What Copilot CLI 1.0.101 writes as a message of its own after a call a person turned down; the thread shows the refusal already.
const REFUSAL_LINE = 'Info: Operation cancelled by user';

/*
 * What Antigravity's ACP server 1.4.1 writes in place of an answer once the account's quota ran out (`quota_errors.py`).
 * Its turn still ends with `end_turn`, so this text is all that tells the limit apart.
 */
const QUOTA_HEAD = 'Usage Limit Reached\n\nYou have reached your current quota for this period.';

/* Whether a message may still turn out to be one the thread does not show: the refusal line after a refusal, or a limit message. */
function withheld(text: string, afterRefusal: boolean): boolean {
    return (afterRefusal && REFUSAL_LINE.startsWith(text)) || QUOTA_HEAD.startsWith(text) || text.startsWith(QUOTA_HEAD);
}

function foldSpace(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

// Where agents put the command a call runs; Antigravity names it `CommandLine`.
const COMMAND_KEYS = ['command', 'cmd', 'CommandLine'];

/* A field of the agent's own input, which no schema promises; the first one that is a non-empty string. */
function rawField(raw: unknown, ...keys: string[]): string | null {
    if (!isRecord(raw)) {
        return null;
    }

    for (const key of keys) {
        const value = raw[key];

        if (Array.isArray(value) && value.every((part) => typeof part === 'string') && value.length > 0) {
            return value.join(' ');
        }

        const text = filledStr(value);

        if (text !== null) {
            return text;
        }
    }

    return null;
}

/*
 * The MCP mark of one tool call or update: undefined where it says nothing of one, null where it says the call is
 * none. Antigravity's ACP server 1.4.1 names the server and the tool in `_meta.mcp` beside `is_mcp_tool_call`, and
 * Grok 1.0.70 runs every MCP tool through its `use_tool`, whose input names it. Copilot 1.0.104 names no server; its
 * `--allow-tool=<server>` covers that.
 */
function mcpMarkOf(call: Readonly<Record<string, unknown>>): McpMark | null | undefined {
    const meta = isRecord(call._meta) ? call._meta : {};

    if (meta.is_mcp_tool_call === false) {
        return null;
    }

    const named = isRecord(meta.mcp) ? meta.mcp : {};
    const server = filledStr(named.server);

    if (server !== null) {
        return { server, tool: filledStr(named.tool) };
    }

    const grokTool = meta['x.ai/tool'];

    if (!isRecord(grokTool)) {
        return undefined;
    }

    if (grokTool.name !== 'use_tool') {
        return null;
    }

    const qualified = isRecord(call.rawInput) ? filledStr(call.rawInput.tool_name) : null;

    return qualified === null ? undefined : { qualified };
}

/* The mark of a call whose kind an MCP tool runs under; one of any other kind is the agent's own tool, whatever its `_meta` says. */
function mcpMarkFor(tool: Pick<ToolState, 'kind' | 'mcp'>): McpMark | null {
    return tool.kind === null || tool.kind === 'other' ? tool.mcp : null;
}

/* A marked call as Claude Code names an MCP tool, with only the tool's own arguments as its input; null where the mark names no tool. */
function mcpRow(mark: McpMark, raw: Readonly<Record<string, unknown>>): { name: string; input: Record<string, unknown> } | null {
    if ('qualified' in mark) {
        return { name: `mcp__${mark.qualified}`, input: isRecord(raw.tool_input) ? raw.tool_input : {} };
    }

    // Antigravity's 1.4.1 server hands the arguments over as `arguments`, with a copy of each beside it; agy 1.5 adds its
    // own `toolSummary` to them.
    const { toolSummary: _summary, ...given } = raw;

    const input = mark.input ?? (isRecord(raw.arguments) ? raw.arguments : given);

    return mark.tool === null ? null : { name: `mcp__${mark.server}__${mark.tool}`, input };
}

/* The row a tool call becomes: a name the thread has words for where the kind says which, and an input it reads a subject from. */
export function toolRow(
    tool: Pick<ToolState, 'title' | 'name' | 'kind' | 'rawInput' | 'locations' | 'diffs'> & { mcp?: McpMark | null; patches?: ChatFileChange[] }
): {
    name: string;
    input: Record<string, unknown>;
    changes?: ChatFileChange[];
} {
    const description = tool.title;
    const path = tool.locations[0] ?? rawField(tool.rawInput, 'file_path', 'path', 'filePath') ?? null;
    const patches = tool.patches ?? [];

    if (tool.diffs.length === 0 && patches.length > 0) {
        return { name: 'ApplyPatch', input: { summary: patches.map((change) => change.path).join(', '), description }, changes: patches };
    }

    if (tool.diffs.length > 0) {
        const paths = new Set(tool.diffs.map((diff) => diff.path));

        if (paths.size === 1) {
            const [first] = tool.diffs;

            if (tool.diffs.length === 1 && (first!.oldText ?? null) === null) {
                return { name: 'Write', input: { file_path: first!.path, content: first!.newText, description } };
            }

            const edits = tool.diffs.flatMap(editPieces);

            if (tool.diffs.length === 1 && edits.length <= 1) {
                return { name: 'Edit', input: { file_path: first!.path, ...(edits[0] ?? { old_string: '', new_string: '' }), description } };
            }

            return { name: 'MultiEdit', input: { file_path: first!.path, edits, description } };
        }

        const changes = tool.diffs.flatMap((diff): ChatFileChange[] => {
            const text = unifiedDiff(diff.oldText ?? '', diff.newText);

            return text === null ? [] : [{ path: diff.path, kind: (diff.oldText ?? null) === null ? 'add' : 'update', diff: text }];
        });

        return { name: 'ApplyPatch', input: { summary: [...paths].join(', '), description }, changes };
    }

    const raw = isRecord(tool.rawInput) ? tool.rawInput : {};

    switch (tool.kind) {
        case 'execute':
            return { name: 'Bash', input: { ...raw, description, command: rawField(tool.rawInput, ...COMMAND_KEYS) ?? description } };
        case 'read':
            return { name: 'Read', input: { ...raw, description, ...(path === null ? {} : { file_path: path }) } };
        case 'search':
            return { name: 'Grep', input: { ...raw, description, pattern: rawField(tool.rawInput, 'pattern', 'query', 'regex') ?? description } };
        case 'fetch': {
            const url = rawField(tool.rawInput, 'url', 'uri');

            return url === null
                ? { name: 'WebSearch', input: { ...raw, description, query: rawField(tool.rawInput, 'query') ?? description } }
                : { name: 'WebFetch', input: { ...raw, description, url } };
        }
        default: {
            const mark = mcpMarkFor({ kind: tool.kind, mcp: tool.mcp ?? null });
            const named = mark === null ? null : mcpRow(mark, raw);

            if (named !== null) {
                return named;
            }

            // The title goes last: it is what the call is, and an argument of the same name must not replace it.
            return {
                name: tool.name ?? KIND_NAMES[tool.kind ?? 'other'] ?? 'Tool',
                input: { ...raw, ...(path === null ? {} : { path }), description }
            };
        }
    }
}

function toolOutput(tool: ToolState): string | null {
    if (tool.text.length > 0) {
        return tool.text.join('\n');
    }

    if (typeof tool.rawOutput === 'string') {
        return tool.rawOutput;
    }

    if (isRecord(tool.rawOutput)) {
        const text =
            rawField(tool.rawOutput, 'output', 'aggregated_output') ??
            commandStreams(tool.rawOutput) ??
            rawField(tool.rawOutput, 'content', 'result', 'error', 'message');

        return text ?? JSON.stringify(tool.rawOutput);
    }

    return null;
}

/* A command's stdout and then its stderr, for an agent that reports them apart without an output that holds both. */
function commandStreams(raw: Record<string, unknown>): string | null {
    const stdout = filledStr(raw.stdout);
    const stderr = filledStr(raw.stderr);

    if (stdout === null || stderr === null) {
        return stdout ?? stderr;
    }

    return stdout.endsWith('\n') ? `${stdout}${stderr}` : `${stdout}\n${stderr}`;
}

/* Whether a command ended on another exit code than 0, which agy reports on a call it calls completed. */
function exitedOnError(tool: Pick<ToolState, 'kind' | 'rawOutput'>): boolean {
    const exitCode = tool.kind === 'execute' && isRecord(tool.rawOutput) ? tool.rawOutput.exit_code : null;

    return typeof exitCode === 'number' && exitCode !== 0;
}

/* What an agent asks permission for, in the plain form the backend judges it by. */
export interface AcpPermissionRequest {
    // The ACP tool kind (`execute`, `edit`, `fetch`, ...), or null when the agent names none.
    kind: string | null;
    // The MCP server whose tool the call runs, where the agent marks it (`mcpServerOf`); null for any other call.
    mcpServer: string | null;
    // Every file the call names, as the agent wrote the paths; empty where it names none. One it names in a way that
    // cannot be read is an empty text.
    paths: string[];
    // The folders its input says it runs in.
    workingFolders: string[];
}

// The fields agents name a file or folder by, such as `file_path`, `TargetFile`, `oldPath` and `dst`.
const PATH_FIELD = /(?:path|file|file_?name|dir|directory|folder|uri|src|dst|dest|destination)s?$/i;

// The fields that name an end of a move. In an edit they hold text, as Antigravity puts what it replaces in `Target`.
const MOVE_FIELD = /^(?:from|to|sources?|targets?|(?:old|new)_?name)$/i;

// The folder a call runs in, which its relative paths may start from.
const WORKING_FOLDER = /^(?:cwd|work_?dir|working_?dir(?:ectory)?)$/i;

// The lines a patch names its files on, which hold a path no field has. A `---` counts only above its `+++`.
const PATCH_FILES = [/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm, /^--- (.+)\r?\n\+\+\+ (.+)$/gm, /^(?:rename|copy) (?:from|to) (.+)$/gm];

/* The files a patch names. A unified diff puts `a/` or `b/` in front of a path, which may be a folder as well, so both readings count. */
function patchFiles(text: string): string[] {
    return PATCH_FILES.flatMap((pattern) => [...text.matchAll(pattern)].flatMap((match) => match.slice(1)))
        .map((header) => header.replace(/\t.*$/, '').trim())
        .filter((file) => file !== '/dev/null')
        .flatMap((file) => (/^[ab]\//.test(file) ? [file, file.slice(2)] : [file]));
}

/* Every text under a path field, every key that reads as a path and every file a patch names, at any depth. */
function namedPaths(value: unknown, kind: string | null, named = false): string[] {
    if (typeof value === 'string') {
        return named ? [value] : patchFiles(value);
    }

    if (Array.isArray(value)) {
        return value.flatMap((entry) => namedPaths(entry, kind, named));
    }

    if (!isRecord(value)) {
        return [];
    }

    return Object.entries(value).flatMap(([field, entry]) => {
        const names = PATH_FIELD.test(field) || (kind === 'move' && MOVE_FIELD.test(field)) || (named && field === 'name');

        return [...(/[\\/]/.test(field) ? [field] : []), ...(WORKING_FOLDER.test(field) ? [] : namedPaths(entry, kind, names))];
    });
}

/* The files a call touches: its locations, the paths of its diffs and those its own input names. */
function pathsOf(tool: Pick<ToolState, 'kind' | 'locations' | 'unreadLocation' | 'rawDiffs' | 'rawInput'>): string[] {
    // An agent may send an optional field it left out as an empty text.
    const input = namedPaths(tool.rawInput, tool.kind).filter((path) => path !== '');

    return [...new Set([...tool.locations, ...(tool.unreadLocation ? [''] : []), ...namedPaths(tool.rawDiffs, tool.kind), ...input])];
}

/* The folders a call's own input says it runs in, at any depth. */
function workingFoldersOf(value: unknown): string[] {
    if (Array.isArray(value)) {
        return value.flatMap(workingFoldersOf);
    }

    if (!isRecord(value)) {
        return [];
    }

    return Object.entries(value).flatMap(([field, entry]) => {
        const folder = WORKING_FOLDER.test(field) ? filledStr(entry) : null;

        return folder === null ? workingFoldersOf(entry) : [folder];
    });
}

/*
 * The MCP server a marked call goes to: the one Antigravity names, or the longest of the launch's `servers` that
 * Grok's `<server>__<tool>` name starts with, never a cut at its first `__`. Null for any other call.
 */
function mcpServerOf(tool: Pick<ToolState, 'kind' | 'mcp'>, servers: readonly string[]): string | null {
    const mark = mcpMarkFor(tool);

    if (mark === null) {
        return null;
    }

    if ('server' in mark) {
        return mark.server;
    }

    const longestFirst = [...servers].sort((left, right) => right.length - left.length);

    return longestFirst.find((server) => mark.qualified.startsWith(`${server}__`) && mark.qualified.length > server.length + 2) ?? null;
}

/* A permission request as the backend acts on it: the event it raises, and the tool kind a runtime mode may answer it by. */
export interface AcpPermission {
    requestId: string;
    kind: string | null;
    request: AcpPermissionRequest;
    // Whether the agent offers to allow this one call, which is all an answer nobody gave may pick: an `allow_always`
    // leaves the agent a rule that outlives the runtime mode it was answered in.
    allowsOnce: boolean;
    events: BackendEvent[];
}

export interface AcpQuestion {
    requestId: string;
    events: BackendEvent[];
}

/* What a permission request or a question is answered with: the result the agent gets, and the events it leaves in the thread. */
export interface AcpAnswer {
    rpcId: number | string;
    result: unknown;
    events: BackendEvent[];
}

/* The words a turn that ended for another reason than its end leaves in the thread, and a question it could not answer. */
interface AcpStopWords {
    maxTokens: string;
    maxTurnRequests: string;
    refusal: string;
    ownAnswer: string;
}

export function acpStopWords(agentName: string): AcpStopWords {
    return {
        maxTokens: `${agentName} stopped because the reply hit its length limit.`,
        maxTurnRequests: `${agentName} stopped because this turn hit its step limit.`,
        refusal: `${agentName} refused to continue this turn.`,
        ownAnswer: `${agentName} accepts only the answers it offered, so it did not get yours.`
    };
}

// The code ACP's draft on quotas gives a request that ran into one, with the time it resets in `data.resetsAt`. Grok sends
// it without that time after a 429 and its own retry (`RATE_LIMITED_ERROR_CODE` in xai-org/grok-build).
const QUOTA_EXCEEDED = -32003;

// What that 429 says when an account on the free tier spent its usage; any other 429 is a rate limit.
const GROK_FREE_USAGE = 'subscription:free-usage-exhausted';

// The stream error types of an overloaded model, as Grok passes them on in its error text.
const OVERLOADED_TYPES = /\b(overloaded_error|service_unavailable_error)\b/;

/*
 * The limit a failed turn names in its JSON-RPC error; null for any other failure. From any agent, -32003 with the time
 * the quota resets is one. Without that time an agent may mean anything by the code, so only Grok 1.0.62's counts, and
 * its -32603 with the HTTP status or the stream error of an overloaded model once its own retries ran out.
 */
export function acpErrorLimit(code: number | null, data: unknown, kind: AgentKind | null): ChatTurnLimit | null {
    const text = typeof data === 'string' ? data : isRecord(data) && typeof data.message === 'string' ? data.message : '';
    const resetsAt = isRecord(data) && typeof data.resetsAt === 'string' ? Date.parse(data.resetsAt) : Number.NaN;

    if (code === QUOTA_EXCEEDED && !Number.isNaN(resetsAt)) {
        return { kind: 'usage', resetsAt };
    }

    if (code === QUOTA_EXCEEDED && kind === 'grok') {
        return text.includes(GROK_FREE_USAGE) ? { kind: 'usage' } : { kind: 'overload' };
    }

    if (code !== -32603) {
        return null;
    }

    const status = isRecord(data) && typeof data.http_status === 'number' ? data.http_status : null;
    const overloaded = status === 529 || OVERLOADED_TYPES.test(text) || (status !== null && status >= 500 && /overloaded/i.test(text));

    return overloaded ? { kind: 'overload' } : null;
}

function quotaLimit(quota: { resetsAt: number | null }): ChatTurnLimit {
    return { kind: 'usage', ...(quota.resetsAt === null ? {} : { resetsAt: quota.resetsAt }) };
}

const UNIT_MS: Record<string, number> = { second: 1000, minute: 60_000, hour: 3_600_000, day: 86_400_000 };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/*
 * When the quota in an Antigravity limit message lifts, rounded up: the server writes the two largest units of the
 * delay and drops the rest (`will reset in 4 days, 23 hours.`), or the time to the minute (`will reset on Oct 21,
 * 2026 14:05 UTC.`). Null when it names neither.
 */
export function quotaResetOf(text: string, now: number): number | null {
    const relative = /will reset in ([^.]+)\./.exec(text);

    if (relative) {
        let total = 0;
        let smallest = Infinity;

        for (const part of relative[1]!.split(',')) {
            const amount = /^(\d+) (second|minute|hour|day)s?$/.exec(part.trim());

            if (!amount) {
                return null;
            }

            const unit = UNIT_MS[amount[2]!]!;
            total += Number(amount[1]) * unit;
            smallest = Math.min(smallest, unit);
        }

        return now + total + smallest;
    }

    const absolute = /will reset on ([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) (\d{2}):(\d{2}) UTC\./.exec(text);
    const month = absolute ? MONTHS.indexOf(absolute[1]!) : -1;

    if (!absolute || month === -1) {
        return null;
    }

    return Date.UTC(Number(absolute[3]), month, Number(absolute[2]), Number(absolute[4]), Number(absolute[5])) + UNIT_MS.minute!;
}

/* The labels a person picked, out of the one answer a question card gives (choices joined with `, `); null for words of their own. */
function pickedLabels(answer: string, labels: readonly string[], multiSelect: boolean): string[] | null {
    if (labels.includes(answer)) {
        return [answer];
    }

    if (!multiSelect) {
        return null;
    }

    // A label may hold `, ` itself, so the pieces join up again until they make one.
    const picked: string[] = [];
    let part = '';

    for (const piece of answer.split(', ')) {
        part = part === '' ? piece : `${part}, ${piece}`;

        if (labels.includes(part)) {
            picked.push(part);
            part = '';
        }
    }

    return part === '' && picked.length > 0 ? picked : null;
}

type PendingQuestion =
    | { shape: 'grok'; rpcId: number | string; questions: ChatQuestion[] }
    | { shape: 'interaction'; rpcId: number | string; question: ChatQuestion; options: Array<z.infer<typeof PermissionOptionSchema>> };

function cancelledAnswer(pending: PendingQuestion): unknown {
    return pending.shape === 'grok' ? { outcome: 'cancelled' } : { outcome: { outcome: 'cancelled' } };
}

/*
 * One ACP session's `session/update` stream, mapped onto backend events. A message's chunks become
 * one text item, cut where the agent switches to a thought or a tool; a tool call becomes a row that
 * is drawn again whenever an update changes what it shows, and settles when it completes or fails.
 */
export class AcpProtocol {
    private readonly generation: number;
    private readonly modes: AcpModeMap;
    private readonly words: AcpStopWords;
    private readonly tools = new Map<string, ToolState>();
    private readonly permissions = new Map<string, { rpcId: number | string; toolCallId: string; options: Array<z.infer<typeof PermissionOptionSchema>> }>();
    private readonly questions = new Map<string, PendingQuestion>();
    // `held` while the message may still be the refusal line or a limit message, whose chunks the thread has not heard yet.
    private text: { ref: string; messageId: string | null; text: string; held: boolean; afterRefusal: boolean } | null = null;
    // This turn's closed messages by id. A message may go on under its id after a thought or a tool call, and `text.done` replaces an item's text, so the continuation carries all of it.
    private readonly spoken = new Map<string, string>();
    // The message no call came after yet, which is the reply a turn that ends on `end_turn` ends on.
    private replyRef: string | null = null;
    // Set by a refusal until the next message shows whether it is the refusal line.
    private refusalLine = false;
    // The limit message of this turn, held back from the thread: it ends the turn as a limit, or shows as text when the turn ends otherwise.
    private quota: { ref: string; text: string; resetsAt: number | null } | null = null;
    private readonly now: () => number;
    private thought: { ref: string; text: string } | null = null;
    private counter = 0;
    private costUsd = 0;
    // Set by the first `usage_update`; from then on a count outside the protocol is never read.
    private standardUsage = false;
    private vendorTokens: number | null = null;
    // The context the agent last counted, by either way, so a compaction knows what it folded.
    private contextTokens = 0;
    // While `/compact` runs: the sizes around the fold, and the text and counts held back until the turn says whether it folded.
    private compacting: { preTokens: number; postTokens: number; held: BackendEvent[] } | null = null;
    // The opening prompts of the process, whitespace folded, which an agent may hand back as the session's title.
    private readonly prompts: string[] = [];
    // This turn's last call that runs its command on past it (`mode: "async"`), which a held prompt waits on.
    private asyncCall: string | null = null;
    // How the agent names a call of an MCP tool, for one that marks it no other way: a prefix before `<server>_<tool>`,
    // and the servers of the launch that name may start with.
    private mcpNames: { prefix: string; servers: readonly string[] } | null = null;

    private readonly titles: boolean;

    // `titles` takes the session titles the agent sends as the chat's suggested title.
    constructor(generation: number, modes: AcpModeMap, words: AcpStopWords, titles = false, now: () => number = Date.now) {
        this.generation = generation;
        this.modes = modes;
        this.words = words;
        this.titles = titles;
        this.now = now;
    }

    /* One `session/update` notification; empty for another session, an unknown update or one that does not parse. */
    update(sessionId: string, params: unknown): BackendEvent[] {
        const notification = SessionNotificationSchema.safeParse(params);

        if (!notification.success || notification.data.sessionId !== sessionId) {
            return [];
        }

        return this.counted([...this.mapUpdate(notification.data.update), ...this.vendorUsage(notification.data._meta)]);
    }

    /* One of Grok's own notifications; only the end of a compaction this client asked for means anything here. */
    notification(sessionId: string, params: unknown): BackendEvent[] {
        const notification = SessionNotificationSchema.safeParse(params);

        if (!notification.success || notification.data.sessionId !== sessionId || this.compacting === null) {
            return [];
        }

        const compacted = GrokCompactedSchema.safeParse(notification.data.update);

        if (compacted.success) {
            this.compacting.preTokens = compacted.data.tokens_before || this.compacting.preTokens;
            this.compacting.postTokens = compacted.data.tokens_after || this.compacting.postTokens;
        }

        return [];
    }

    /* The call of this turn whose command runs on past it; the end of the turn forgets it. */
    get runningAsyncCall(): string | null {
        return this.asyncCall;
    }

    /* Reads a call named `<prefix><server>_<tool>` as a tool of that server, for one of `servers` only, and a `call_mcp_tool` as the tool its input names. */
    nameMcpTools(prefix: string, servers: readonly string[]): void {
        this.mcpNames = { prefix, servers: [...servers].sort((left, right) => right.length - left.length) };
    }

    /* The calls still running whose input sets `flag`, such as the commands an agent runs on past its turn. */
    runningCalls(flag: string): string[] {
        return [...this.tools].flatMap(([id, tool]) => (!tool.settled && isRecord(tool.rawInput) && tool.rawInput[flag] === true ? [id] : []));
    }

    /* The mark a call's name gives it under `nameMcpTools`; undefined where it names no tool of the launch's servers. */
    private namedMcpMark(name: string | null | undefined): McpMark | undefined {
        const names = this.mcpNames;

        if (names === null || !name?.startsWith(names.prefix)) {
            return undefined;
        }

        const rest = name.slice(names.prefix.length);
        const server = names.servers.find((candidate) => rest.startsWith(`${candidate}_`) && rest.length > candidate.length + 1);

        return server === undefined ? undefined : { server, tool: rest.slice(server.length + 1) };
    }

    /* The mark of agy's `call_mcp_tool`; undefined for any other call, and null for one whose input names no server or no tool. */
    private wrappedMcpMark(tool: Pick<ToolState, 'name' | 'rawInput'>): McpMark | null | undefined {
        if (this.mcpNames === null || tool.name !== AGY_MCP_CALL) {
            return undefined;
        }

        const { ServerName, ToolName, Arguments = {} } = isRecord(tool.rawInput) ? tool.rawInput : {};
        const server = filledStr(ServerName);
        const name = filledStr(ToolName);

        // Arguments that are no object stay in the raw input the row then shows.
        return server === null || name === null ? null : { server, tool: name, ...(isRecord(Arguments) ? { input: Arguments } : {}) };
    }

    /* The next turn is the agent's `/compact`, which ends as one marker in place of its text. */
    beginCompaction(): void {
        this.compacting = { preTokens: this.contextTokens, postTokens: 0, held: [] };
    }

    /*
     * What reaches the thread of a batch of events. A count of the context is remembered, and while a compaction
     * runs it waits with the agent's text: it would read as the size before the fold, and the text is the
     * agent's report of a fold the marker already shows.
     */
    private counted(events: BackendEvent[]): BackendEvent[] {
        const compacting = this.compacting;

        return events.filter((event) => {
            if (event.type === 'usage' && event.contextTokens !== undefined && event.contextTokens > 0) {
                if (compacting !== null) {
                    compacting.postTokens = event.contextTokens;
                } else {
                    this.contextTokens = event.contextTokens;
                }
            }

            if (compacting === null || (event.type !== 'usage' && event.type !== 'text.delta' && event.type !== 'text.done')) {
                return true;
            }

            compacting.held.push(event);

            return false;
        });
    }

    /* The end of a `/compact` turn: a fold becomes its marker and its text goes, any other end lets the held events through. */
    private endCompaction(folded: boolean): BackendEvent[] {
        const compacting = this.compacting;
        this.compacting = null;

        if (compacting === null) {
            return [];
        }

        if (!folded) {
            return compacting.held;
        }

        const contextWindow = compacting.held.findLast((event) => event.type === 'usage' && event.contextWindow !== undefined);

        if (compacting.postTokens > 0) {
            this.contextTokens = compacting.postTokens;
        }

        return [
            {
                type: 'compaction',
                preTokens: compacting.preTokens > 0 ? compacting.preTokens : null,
                ...(compacting.postTokens > 0 ? { postTokens: compacting.postTokens } : {})
            },
            ...(contextWindow?.type === 'usage' && contextWindow.contextWindow !== undefined
                ? [{ type: 'usage', contextWindow: contextWindow.contextWindow } as const]
                : [])
        ];
    }

    private mapUpdate(update: z.infer<typeof SessionNotificationSchema>['update']): BackendEvent[] {
        switch (update.sessionUpdate) {
            case 'agent_message_chunk':
                return this.messageChunk(update);
            case 'agent_thought_chunk':
                return this.thoughtChunk(update);
            case 'tool_call':
            case 'tool_call_update': {
                const call = ToolCallSchema.safeParse(update);

                return call.success ? [...this.closeText(), ...this.closeThought(), ...this.toolCall(call.data)] : [];
            }
            case 'plan':
                return this.plan(update);
            case 'plan_update':
                // The newer form names the plan and says what it is made of; only a list of entries is a to-do row.
                return isRecord(update.plan) && update.plan.type === 'items' ? this.plan(update.plan) : [];
            case 'available_commands_update':
                return [{ type: 'session', agentSessionId: null, model: null, slashCommands: commandNames(update.availableCommands) }];
            case 'current_mode_update':
                return typeof update.currentModeId === 'string' ? [this.modeEvent(update.currentModeId)] : [];
            case 'config_option_update': {
                const options = validItems(ConfigOptionSchema, Array.isArray(update.configOptions) ? update.configOptions : []);
                const state = sessionState(options, null, null);

                return [
                    ...(state.models === null ? [] : [{ type: 'model', model: state.models.current } as const]),
                    ...(state.modes === null ? [] : [this.modeEvent(state.modes.current)])
                ];
            }
            case 'usage_update': {
                const usage = UsageSchema.safeParse(update);

                if (!usage.success) {
                    return [];
                }

                this.standardUsage = true;
                const cost = usage.data.cost?.currency === 'USD' ? usage.data.cost.amount : undefined;

                if (cost !== undefined) {
                    this.costUsd = cost;
                }

                return [{ type: 'usage', contextTokens: usage.data.used, contextWindow: usage.data.size, ...(cost === undefined ? {} : { costUsd: cost }) }];
            }
            case 'session_info_update': {
                if (!this.titles) {
                    return [];
                }

                const title = cleanTitle(update.title);

                return title === null || this.restatesPrompt(title) ? [] : [{ type: 'title', title }];
            }
            default:
                return [];
        }
    }

    /* The fallback for an agent that sends no `usage_update`: its own count of the context, once each time it changes. */
    private vendorUsage(meta: unknown): BackendEvent[] {
        const tokens = this.standardUsage ? null : vendorContextTokens(meta);

        if (tokens === null || tokens === this.vendorTokens) {
            return [];
        }

        this.vendorTokens = tokens;

        return [{ type: 'usage', contextTokens: tokens }];
    }

    /* Notes a prompt sent to the agent, so a title that only repeats its start is not taken for a name. */
    prompted(text: string): void {
        if (this.prompts.length < KEPT_PROMPTS) {
            this.prompts.push(foldSpace(text));
        }
    }

    /*
     * Whether a title is only the start of a prompt, as Copilot CLI 1.0.101 names a session: with a host's instructions in
     * front of the message that names every chat after them, and it keeps the host from naming the chat itself.
     */
    private restatesPrompt(title: string): boolean {
        const start = foldSpace(title.endsWith('…') ? title.slice(0, -1) : title);

        return start !== '' && this.prompts.some((prompt) => prompt.startsWith(start));
    }

    modeEvent(modeId: string): BackendEvent {
        const runtimeMode = runtimeModeOf(modeId, this.modes);

        return { type: 'permissions', permissionMode: modeId, ...(runtimeMode === null ? {} : { effectiveRuntimeMode: runtimeMode }) };
    }

    /*
     * A `session/request_permission` request; null when it does not parse, which the caller answers with an error.
     * `mcpServers` are the names the launch passed, which a Grok tool name is matched against.
     */
    permission(rpcId: number | string, sessionId: string, params: unknown, mcpServers: readonly string[] = []): AcpPermission | null {
        const request = PermissionRequestSchema.safeParse(params);

        if (!request.success || request.data.sessionId !== sessionId) {
            return null;
        }

        const requestId = `acp-${this.generation}-${String(rpcId)}`;
        const events = [...this.closeText(), ...this.closeThought(), ...this.toolCall(request.data.toolCall, false)];
        const tool = this.tools.get(request.data.toolCall.toolCallId)!;
        const row = toolRow(tool);
        const options = request.data.options;
        this.permissions.set(requestId, { rpcId, toolCallId: request.data.toolCall.toolCallId, options });

        events.push({
            type: 'approval.requested',
            requestId,
            ref: request.data.toolCall.toolCallId,
            toolName: row.name,
            input: row.changes ? { ...row.input, changes: row.changes } : row.input,
            description: tool.title === '' ? null : tool.title,
            canAllowAlways: options.some((option) => option.kind === 'allow_always')
        });

        const asked: AcpPermissionRequest = {
            kind: tool.kind,
            mcpServer: mcpServerOf(tool, mcpServers),
            paths: pathsOf(tool),
            workingFolders: workingFoldersOf(tool.rawInput)
        };

        return { requestId, kind: tool.kind, request: asked, allowsOnce: options.some((option) => option.kind === 'allow_once'), events };
    }

    /*
     * The answer to a permission request: allow once, reject, or allow always only when the agent offered it.
     * A decision the agent offered no option for falls to the narrower one, and a refusal with no reject option
     * at all is a cancelled outcome. A refusal draws the call's row again without its diff.
     */
    answer(requestId: string, decision: ApprovalDecision): AcpAnswer | null {
        const pending = this.permissions.get(requestId);

        if (!pending) {
            return null;
        }

        this.permissions.delete(requestId);

        const byKind = (...kinds: string[]): string | null => {
            for (const kind of kinds) {
                const option = pending.options.find((candidate) => candidate.kind === kind);

                if (option) {
                    return option.optionId;
                }
            }

            return null;
        };

        const optionId =
            decision === 'allow-always'
                ? byKind('allow_always', 'allow_once')
                : decision === 'allow'
                  ? byKind('allow_once', 'allow_always')
                  : byKind('reject_once', 'reject_always');

        const result = { outcome: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId } };
        const tool = this.tools.get(pending.toolCallId);

        if (decision !== 'deny' || tool === undefined) {
            return { rpcId: pending.rpcId, result, events: [] };
        }

        tool.refused = true;
        this.refusalLine = true;

        return { rpcId: pending.rpcId, result, events: this.toolCall({ toolCallId: pending.toolCallId }, false) };
    }

    /* A Grok `ask_user_question` request; null when it does not parse or asks nothing, which the caller answers with an error. */
    question(rpcId: number | string, sessionId: string, params: unknown): AcpQuestion | null {
        const request = GrokQuestionRequestSchema.safeParse(params);

        if (!request.success || request.data.sessionId !== sessionId) {
            return null;
        }

        const questions = validItems(GrokQuestionSchema, request.data.questions).map((question, index): ChatQuestion => ({
            id: String(index),
            header: question.header ?? '',
            question: question.question,
            choices: validItems(GrokChoiceSchema, question.options).map((choice) => ({ label: choice.label, description: choice.description ?? '' })),
            multiSelect: question.multiSelect === true
        }));

        if (questions.length === 0) {
            return null;
        }

        return this.ask(rpcId, { shape: 'grok', rpcId, questions });
    }

    /*
     * A `session/request_permission` that is a question rather than a permission, as Antigravity asks one: one choice of
     * several, never a call to run. Null for every other permission request.
     */
    interaction(rpcId: number | string, sessionId: string, params: unknown): AcpQuestion | null {
        const request = PermissionRequestSchema.safeParse(params);

        if (!request.success || request.data.sessionId !== sessionId) {
            return null;
        }

        const call = request.data.toolCall;
        const raw = call.rawInput;
        const bare = raw === undefined || raw === null || (isRecord(raw) && Object.keys(raw).length === 0);

        if (!call.toolCallId.startsWith(INTERACTION_PREFIX) || !bare || call.kind || request.data.options.length === 0) {
            return null;
        }

        const question: ChatQuestion = {
            id: '0',
            header: '',
            question: call.title ?? '',
            choices: request.data.options.map((option) => ({ label: option.name, description: '' })),
            multiSelect: false
        };

        return this.ask(rpcId, { shape: 'interaction', rpcId, question, options: request.data.options });
    }

    private ask(rpcId: number | string, pending: PendingQuestion): AcpQuestion {
        const requestId = `acp-${this.generation}-${String(rpcId)}`;
        this.questions.set(requestId, pending);
        const questions = pending.shape === 'grok' ? pending.questions : [pending.question];

        return { requestId, events: [...this.closeText(), ...this.closeThought(), { type: 'question.requested', requestId, questions }] };
    }

    /* The answer to a question in the agent's own shape, from the card's answers keyed by question id. */
    answerQuestion(requestId: string, answers: Record<string, string>): AcpAnswer | null {
        const pending = this.questions.get(requestId);

        if (!pending) {
            return null;
        }

        this.questions.delete(requestId);

        if (pending.shape === 'interaction') {
            const given = (answers[pending.question.id] ?? '').trim();
            const option = pending.options.find((candidate) => candidate.name === given) ?? pending.options.find((candidate) => candidate.optionId === given);

            if (option === undefined) {
                return {
                    rpcId: pending.rpcId,
                    result: { outcome: { outcome: 'cancelled' } },
                    events: [{ type: 'note', level: 'warning', text: this.words.ownAnswer }]
                };
            }

            return { rpcId: pending.rpcId, result: { outcome: { outcome: 'selected', optionId: option.optionId } }, events: [] };
        }

        const picked: Record<string, string[]> = {};
        const notes: Record<string, { notes: string }> = {};

        for (const question of pending.questions) {
            const given = answers[question.id];

            if (given === undefined) {
                continue;
            }

            const labels = pickedLabels(
                given,
                question.choices.map((choice) => choice.label),
                question.multiSelect
            );

            picked[question.question] = labels ?? [GROK_OWN_ANSWER];

            if (labels === null) {
                notes[question.question] = { notes: given };
            }
        }

        return {
            rpcId: pending.rpcId,
            result: { outcome: 'accepted', answers: picked, ...(Object.keys(notes).length === 0 ? {} : { annotations: notes }) },
            events: []
        };
    }

    /* Turns one question down, in the shape its agent takes a refusal in. */
    cancelQuestion(requestId: string): { rpcId: number | string; result: unknown } | null {
        const pending = this.questions.get(requestId);

        if (!pending) {
            return null;
        }

        this.questions.delete(requestId);

        return { rpcId: pending.rpcId, result: cancelledAnswer(pending) };
    }

    /* Every permission request and question still open, answered as cancelled, which the protocol asks of a client that cancels a turn. */
    cancelRequests(): Array<{ requestId: string; rpcId: number | string; result: unknown }> {
        const cancelled = [
            ...[...this.permissions].map(([requestId, pending]) => ({
                requestId,
                rpcId: pending.rpcId,
                result: { outcome: { outcome: 'cancelled' } } as unknown
            })),
            ...[...this.questions].map(([requestId, pending]) => ({ requestId, rpcId: pending.rpcId, result: cancelledAnswer(pending) }))
        ];

        this.permissions.clear();
        this.questions.clear();

        return cancelled;
    }

    /* Whether a permission request or a question still waits for a person. */
    get asking(): boolean {
        return this.permissions.size > 0 || this.questions.size > 0;
    }

    hasPermission(requestId: string): boolean {
        return this.permissions.has(requestId);
    }

    hasQuestion(requestId: string): boolean {
        return this.questions.has(requestId);
    }

    /*
     * The end of a turn, from the `stopReason` of its `session/prompt` response. Only a turn the client cancelled
     * (`cancelled`) ends aborted: Grok 1.0.62 answers `cancelled` by itself when a person turns a call down, and
     * that ends its turn the way any answer does.
     */
    finish(result: unknown, promptId: string | undefined, cancelled = false): BackendEvent[] {
        const parsed = PromptResponseSchema.safeParse(result);
        const stopReason = parsed.success ? parsed.data.stopReason : 'end_turn';
        const reason = cancelled ? 'cancelled' : stopReason === 'cancelled' ? 'end_turn' : stopReason;
        this.refusalLine = false;
        this.asyncCall = null;
        const events = this.counted([...this.closeText(), ...this.closeThought(), ...this.vendorUsage(isRecord(result) ? result._meta : undefined)]);
        const replyRef = this.replyRef;
        this.replyRef = null;
        this.spoken.clear();
        const base = { ...(promptId === undefined ? {} : { promptId }), costUsd: this.costUsd };
        const quota = this.quota;
        this.quota = null;
        events.push(...this.endCompaction(reason === 'end_turn' && quota === null));

        if (quota !== null && reason !== 'cancelled') {
            events.push({ type: 'turn.done', ...base, state: 'error', error: quota.text, limit: quotaLimit(quota) });

            return events;
        }

        if (quota !== null) {
            events.push({ type: 'text.done', ref: quota.ref, text: quota.text });
        }

        switch (reason) {
            case 'cancelled':
                events.push({ type: 'turn.done', ...base, state: 'aborted' });

                break;
            case 'refusal':
                events.push({ type: 'turn.done', ...base, state: 'error', error: this.words.refusal });

                break;
            case 'max_tokens':
                events.push({ type: 'note', level: 'warning', text: this.words.maxTokens }, { type: 'turn.done', ...base, state: 'done' });

                break;
            case 'max_turn_requests':
                events.push({ type: 'note', level: 'warning', text: this.words.maxTurnRequests }, { type: 'turn.done', ...base, state: 'done' });

                break;
            default:
                if (reason === 'end_turn' && replyRef !== null) {
                    events.push({ type: 'text.final', ref: replyRef });
                }

                events.push({ type: 'turn.done', ...base, state: 'done' });
        }

        return events;
    }

    /* A turn that ended without a `stopReason`: the request failed, on a limit its error names, or was canceled before the agent said so. */
    abort(promptId: string | undefined, error: string | null, limit: ChatTurnLimit | null = null): BackendEvent[] {
        this.refusalLine = false;
        this.asyncCall = null;
        const base = { ...(promptId === undefined ? {} : { promptId }), costUsd: this.costUsd };
        const events = this.counted([...this.closeText(), ...this.closeThought()]);
        this.replyRef = null;
        this.spoken.clear();
        events.push(...this.endCompaction(false));
        const quota = this.quota;
        this.quota = null;

        if (quota !== null) {
            events.push({ type: 'text.done', ref: quota.ref, text: quota.text });
        }

        // A failed request after the limit message still ran into that limit, so it pauses as one when the error names none.
        const named = limit ?? (quota === null ? null : quotaLimit(quota));

        events.push(
            error === null
                ? { type: 'turn.done', ...base, state: 'aborted' }
                : { type: 'turn.done', ...base, state: 'error', error, ...(named === null ? {} : { limit: named }) }
        );

        return events;
    }

    private messageChunk(update: Record<string, unknown>): BackendEvent[] {
        const chunk = ContentChunkSchema.safeParse(update);

        if (!chunk.success || chunk.data.content.type !== 'text' || chunk.data.content.text === undefined) {
            return [];
        }

        const messageId = chunk.data.messageId ?? null;
        const events = this.closeThought();

        if (this.text !== null && messageId !== null && this.text.messageId !== messageId) {
            events.push(...this.closeText());
        }

        const spoken = messageId === null ? undefined : this.spoken.get(messageId);

        if (this.text === null && spoken !== undefined) {
            this.text = { ref: `message-${messageId}`, messageId, text: spoken, held: false, afterRefusal: false };
        }

        if (this.text === null) {
            const ref = messageId === null ? `message-${++this.counter}` : `message-${messageId}`;
            this.text = { ref, messageId, text: '', held: true, afterRefusal: this.refusalLine };
            this.refusalLine = false;
        }

        const text = this.text;
        text.text += chunk.data.content.text;

        if (text.held && !withheld(text.text, text.afterRefusal)) {
            text.held = false;
            events.push({ type: 'text.delta', ref: text.ref, text: text.text });
        } else if (!text.held) {
            events.push({ type: 'text.delta', ref: text.ref, text: chunk.data.content.text });
        }

        return events;
    }

    private thoughtChunk(update: Record<string, unknown>): BackendEvent[] {
        const chunk = ContentChunkSchema.safeParse(update);

        if (!chunk.success || chunk.data.content.type !== 'text' || chunk.data.content.text === undefined) {
            return [];
        }

        const events = this.closeText();

        if (this.thought === null) {
            this.thought = { ref: `thought-${++this.counter}`, text: '' };
        }

        this.thought.text += chunk.data.content.text;
        events.push({ type: 'thinking.delta', ref: this.thought.ref, text: chunk.data.content.text });

        return events;
    }

    private closeText(): BackendEvent[] {
        const text = this.text;
        this.text = null;

        if (text === null || (text.held && text.afterRefusal && text.text === REFUSAL_LINE)) {
            return [];
        }

        if (text.held && text.text.startsWith(QUOTA_HEAD)) {
            this.quota = { ref: text.ref, text: text.text.trim(), resetsAt: quotaResetOf(text.text, this.now()) };

            return [];
        }

        if (text.messageId !== null) {
            this.spoken.set(text.messageId, text.text);
        }

        // What a `/compact` says is held back, and dropped once it folded.
        if (this.compacting === null) {
            this.replyRef = text.ref;
        }

        return [{ type: 'text.done', ref: text.ref, text: text.text }];
    }

    private closeThought(): BackendEvent[] {
        const thought = this.thought;
        this.thought = null;

        return thought === null ? [] : [{ type: 'thinking.done', ref: thought.ref, text: thought.text }];
    }

    /* A tool call or an update to one; fields an update leaves out keep what the call said before, and a list it sends replaces the old one. */
    private toolCall(call: z.infer<typeof ToolCallSchema>, settle = true): BackendEvent[] {
        const known = this.tools.get(call.toolCallId);

        if (known === undefined) {
            this.replyRef = null;
        }

        const tool: ToolState = known ?? {
            title: '',
            name: null,
            kind: null,
            status: null,
            rawInput: undefined,
            rawOutput: undefined,
            mcp: null,
            locations: [],
            unreadLocation: false,
            diffs: [],
            patches: [],
            rawDiffs: [],
            text: [],
            shown: null,
            settled: false,
            refused: false
        };

        tool.title = call.title ?? tool.title;
        tool.name = call.name ?? tool.name;
        tool.kind = call.kind ?? tool.kind;
        tool.status = call.status ?? tool.status;
        tool.rawInput = call.rawInput ?? tool.rawInput;
        tool.rawOutput = call.rawOutput ?? tool.rawOutput;
        const said = mcpMarkOf(call);
        const wrapped = said === undefined ? this.wrappedMcpMark(tool) : undefined;
        const unmarked = said === undefined && wrapped === undefined;
        const mark = unmarked ? this.namedMcpMark(call.name) : said === undefined ? wrapped : said;
        tool.mcp = mark === undefined ? tool.mcp : mark;

        // agy gives the call the kind of a command, under which no mark counts.
        if (wrapped) {
            tool.kind = 'other';
        }

        if (isRecord(tool.rawInput) && tool.rawInput.mode === 'async') {
            this.asyncCall = call.toolCallId;
        }

        if (call.locations) {
            tool.locations = validItems(LocationSchema, call.locations).map((location) => location.path);
            tool.unreadLocation = tool.locations.length < call.locations.length;
        }

        if (call.content) {
            tool.diffs = validItems(DiffSchema, call.content);
            tool.patches = validItems(PatchSchema, call.content).flatMap(patchChanges);
            tool.rawDiffs = call.content.filter((entry) => isRecord(entry) && entry.type === 'diff');

            tool.text = validItems(ToolContentSchema, call.content).flatMap((entry) =>
                entry.content.type === 'text' && entry.content.text ? [entry.content.text] : []
            );
        }

        this.tools.set(call.toolCallId, tool);
        const events: BackendEvent[] = [];
        const row = toolRow(tool.refused ? { ...tool, diffs: [], patches: [] } : tool);

        if (!isDeepStrictEqual(row, tool.shown)) {
            tool.shown = row;

            events.push({
                type: 'tool.started',
                ref: call.toolCallId,
                name: row.name,
                input: row.input,
                parentRef: null,
                ...(row.changes ? { changes: row.changes } : {})
            });
        }

        if (settle && !tool.settled && (tool.status === 'completed' || tool.status === 'failed')) {
            tool.settled = true;

            events.push({
                type: 'tool.done',
                ref: call.toolCallId,
                output: toolOutput(tool),
                state: tool.status === 'completed' && !exitedOnError(tool) ? 'done' : 'error',
                ...(row.changes ? { changes: row.changes } : {})
            });
        }

        return events;
    }

    /* A plan is the whole list each time; it becomes a to-do row of its own, as a plan update in the thread. */
    private plan(update: Record<string, unknown>): BackendEvent[] {
        const entries = validItems(PlanEntrySchema, Array.isArray(update.entries) ? update.entries : []);
        const ref = `plan-${++this.counter}`;

        const todos = entries.map((entry) => ({
            content: entry.content,
            status: entry.status,
            activeForm: entry.content,
            ...(entry.priority ? { priority: entry.priority } : {})
        }));

        return [
            ...this.closeText(),
            ...this.closeThought(),
            { type: 'tool.started', ref, name: 'TodoWrite', input: { todos }, parentRef: null },
            { type: 'tool.done', ref, output: null, state: 'done' }
        ];
    }
}
