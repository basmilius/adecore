import type { ChatFileChange, ChatGoal, ChatGoalStatus, ChatQuestion, ChatTurnLimit, UsageWindow } from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import { filledStr, num, str } from '../fields.ts';
import { cleanTitle } from '../title-file.ts';
import type { ApprovalDecision, BackendEvent } from './backend.ts';
import type { CodexFrame } from './codex-transport.ts';
import { codexPolicyName, codexRuntimeMode } from './codex.ts';
import { generatedImage, savedGeneratedImage } from './generated-image.ts';
import { readCodexLimits } from './limits.ts';

type CodexRpcId = number | string;

/* How an answer reaches the app-server, as the reply to its request or as a steer into the turn. */
type CodexAnswer = { kind: 'respond'; rpcId: CodexRpcId; result: unknown } | { kind: 'steer'; text: string };

type Frame = Record<string, unknown>;

/*
 * The Responses API's code for a thread whose encrypted history it can no longer read. Codex passes the API's
 * error body on as text, with `codexErrorInfo` only `other`, so the code is found in the text.
 */
export const CODEX_REJECTED_HISTORY = 'invalid_encrypted_content';

// Its code for a turn whose `outputSchema` breaks a rule of strict structured output, passed on the same way.
const REFUSED_SCHEMA = 'invalid_json_schema';

function passesOn(error: Frame, code: string): boolean {
    return [str(error.message), str(error.additionalDetails)].some((text) => text?.includes(code) === true);
}

function rejectedHistoryCode(error: Frame): string | null {
    return passesOn(error, CODEX_REJECTED_HISTORY) ? CODEX_REJECTED_HISTORY : null;
}

/*
 * What an error says to a person. An error body of the API is cut down to its own message, since the rest of it may carry
 * the request's headers and the thread is kept on disk; null for a body that cannot be read.
 */
function errorMessage(text: string): string | null {
    const start = text.indexOf('{');

    if (start === -1) {
        return text;
    }

    try {
        const body: unknown = JSON.parse(text.slice(start, text.lastIndexOf('}') + 1));

        return isRecord(body) && isRecord(body.error) ? str(body.error.message) : null;
    } catch {
        return null;
    }
}

/* Why the API refused the turn's schema; null for an error about anything else. */
function schemaRefusal(error: Frame): string | null {
    if (!passesOn(error, REFUSED_SCHEMA)) {
        return null;
    }

    return errorMessage(str(error.message) ?? '') || 'The API does not take this JSON Schema';
}

const GOAL_STATUSES: Record<string, ChatGoalStatus> = {
    active: 'active',
    paused: 'paused',
    blocked: 'blocked',
    usageLimited: 'usage-limited',
    budgetLimited: 'budget-limited',
    complete: 'complete'
};

/* A `ThreadGoal` of the app-server (Codex 0.162.1) as a chat says it; null for a goal it cannot read, or none. */
export function codexGoal(raw: unknown): ChatGoal | null {
    if (!isRecord(raw)) {
        return null;
    }

    const objective = str(raw.objective)?.trim() ?? '';
    const status = GOAL_STATUSES[str(raw.status) ?? ''];

    if (objective === '' || status === undefined) {
        return null;
    }

    const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined);

    const tokensUsed = count(raw.tokensUsed);
    const tokenBudget = count(raw.tokenBudget);
    const secondsUsed = count(raw.timeUsedSeconds);

    return {
        objective,
        status,
        ...(tokensUsed === undefined ? {} : { tokensUsed }),
        ...(tokenBudget === undefined || tokenBudget === 0 ? {} : { tokenBudget }),
        ...(secondsUsed === undefined ? {} : { secondsUsed })
    };
}

// Codex wraps every command in a login shell; the person wants to read the command, not the wrapper.
const SHELL_WRAPPER = /^(?:\/bin\/|\/usr\/bin\/)?(?:zsh|bash|sh) -lc (.*)$/s;

export function unwrapCommand(command: string): string {
    const match = SHELL_WRAPPER.exec(command);

    if (!match) {
        return command;
    }

    const inner = match[1];
    const quoted = /^(["'])([\s\S]*)\1$/.exec(inner);

    return quoted ? quoted[2] : inner;
}

function textOf(content: unknown): string {
    if (typeof content === 'string') {
        return content;
    }

    if (!Array.isArray(content)) {
        return '';
    }

    return content
        .map((block) => (isRecord(block) ? (str(block.text) ?? null) : null))
        .filter((text): text is string => text !== null)
        .join('\n');
}

const SANDBOX_NOT_SET_UP = "Codex's sandbox is not set up here, so it can only read and asks before each command. Run `codex` once in a terminal to set it up.";

// What `agentsStates` says of an agent that stopped working; the call that reports it may have completed long before.
const ENDED_AGENT_STATES = new Set(['completed', 'errored', 'interrupted', 'shutdown', 'notFound']);

/* What became of every agent a collab call touched, one line each; empty while the call still runs. */
function collabAgentOutput(states: unknown): string {
    if (!isRecord(states)) {
        return '';
    }

    return Object.entries(states)
        .map(([thread, state]) => {
            const status = isRecord(state) ? (str(state.status) ?? 'unknown') : 'unknown';
            const message = isRecord(state) ? str(state.message) : null;

            return message ? `${thread}: ${status}, ${message}` : `${thread}: ${status}`;
        })
        .join('\n');
}

// A turn plan's step statuses, in the words the TodoWrite row of the other CLIs uses.
const PLAN_STATUSES: Record<string, string> = { pending: 'pending', inProgress: 'in_progress', completed: 'completed' };

/* The steps of a `turn/plan/updated`, as the todos of a TodoWrite row. */
function planTodos(plan: unknown): Array<{ content: string; status: string; activeForm: string }> {
    if (!Array.isArray(plan)) {
        return [];
    }

    return plan.filter(isRecord).map((entry) => {
        const step = str(entry.step) ?? '';
        const status = str(entry.status) ?? 'pending';

        return { content: step, status: PLAN_STATUSES[status] ?? status, activeForm: step };
    });
}

/*
 * The notes a hook leaves: its warnings, and why it stopped the turn. A stopped turn ends completed with no error
 * and no items (measured on 0.166.0), so its note is the only sign that a hook stopped it.
 */
function hookNotes(run: Frame): string[] {
    const entries = Array.isArray(run.entries) ? run.entries.filter(isRecord) : [];
    const source = str(run.source);

    const textOfKind = (kind: string): string =>
        entries
            .filter((entry) => entry.kind === kind)
            .map((entry) => (str(entry.text) ?? '').trim())
            .filter((text) => text !== '')
            .join('\n');

    return [textOfKind('warning'), run.status === 'stopped' ? textOfKind('stop') : '']
        .filter((text) => text !== '')
        .map((text) => `${str(run.eventName) ?? 'A'} hook${source === null ? '' : ` (${source})`}: ${text}`);
}

/* Why Codex's own reviewer turned an item down, for the row it leaves without output; null for a review that did not. */
function reviewRefusal(review: Frame): string | null {
    if (review.status === 'timedOut') {
        return "Codex's automatic review timed out, so this did not run.";
    }

    if (review.status !== 'denied') {
        return null;
    }

    const rationale = filledStr(review.rationale);

    return rationale === null ? "Codex's automatic review declined this." : `Codex's automatic review declined this: ${rationale}`;
}

/* A blocking `request_user_input` question, as far as the person needs to see it. */
function parseBlockingQuestions(questions: unknown): ChatQuestion[] {
    if (!Array.isArray(questions)) {
        return [];
    }

    return questions.filter(isRecord).map((question, index) => ({
        id: str(question.id) ?? String(index),
        header: str(question.header) ?? '',
        question: str(question.question) ?? '',
        choices: Array.isArray(question.options)
            ? question.options.filter(isRecord).map((option) => ({ label: str(option.label) ?? '', description: str(option.description) ?? '' }))
            : [],
        multiSelect: false
    }));
}

/* The questions an agent message carries when Codex asks without blocking the turn. */
function parseAsyncQuestions(questions: unknown): ChatQuestion[] {
    if (!Array.isArray(questions)) {
        return [];
    }

    return questions.filter(isRecord).map((question, index) => ({
        id: String(index),
        header: '',
        question: str(question.title) ?? '',
        choices: Array.isArray(question.options)
            ? question.options.filter((option): option is string => typeof option === 'string').map((option) => ({ label: option, description: '' }))
            : [],
        multiSelect: false
    }));
}

function toLines(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((line): line is string => typeof line === 'string' && line.trim() !== '') : [];
}

const CHANGE_KINDS = new Set<ChatFileChange['kind']>(['add', 'update', 'delete']);

function parseChanges(value: unknown): ChatFileChange[] {
    if (!Array.isArray(value)) {
        return [];
    }

    return value.filter(isRecord).map((change) => {
        const kind = isRecord(change.kind) ? str(change.kind.type) : str(change.kind);
        const path = str(change.path) ?? '';
        const diff = str(change.diff) ?? '';
        const movedTo = isRecord(change.kind) ? (filledStr(change.kind.move_path) ?? filledStr(change.kind.movePath)) : null;

        if (kind === 'update' && movedTo !== null && movedTo !== path) {
            return { path: movedTo, kind: 'update', diff: movedDiff(path, movedTo, diff) };
        }

        return {
            path,
            kind: kind !== null && CHANGE_KINDS.has(kind as ChatFileChange['kind']) ? (kind as ChatFileChange['kind']) : 'update',
            diff
        };
    });
}

/*
 * The diff of a file Codex moved, under a header that names both paths, which is how a diff view tells a rename from
 * an edit. Codex puts a `Moved to: <path>` line under the hunks, which the header now says.
 */
function movedDiff(from: string, to: string, diff: string): string {
    const hunks = diff.replace(/\n\nMoved to: [^\n]*$/, '');

    // Inside a hunk, `+++ ` is an added line that starts with `++ `.
    if (/^\+\+\+ /m.test(hunks.split(/^@@/m, 1)[0]!)) {
        return hunks;
    }

    const header = `--- a/${from}\n+++ b/${to}`;

    return hunks === '' ? `${header}\n` : `${header}\n${hunks}`;
}

// Partial command output arrives as text or as the raw bytes of it, depending on the build.
function outputChunk(params: Frame): string | null {
    const text = str(params.delta) ?? str(params.chunk);

    if (text !== null) {
        return text;
    }

    const bytes = params.chunk ?? params.delta;

    if (!Array.isArray(bytes)) {
        return null;
    }

    return new TextDecoder().decode(Uint8Array.from(bytes.filter((byte): byte is number => typeof byte === 'number')));
}

type RequestOwner = { threadId: string | null; turnId: string | null };

type Pending = RequestOwner &
    (
        | { type: 'approval'; rpcId: CodexRpcId; kind: 'command' | 'fileChange'; amendment: string[] | null; decisions: string[] }
        | { type: 'question'; rpcId: CodexRpcId | null; questionIds: string[]; async?: boolean }
        | { type: 'permissions'; rpcId: CodexRpcId; permissions: Frame }
        | { type: 'elicitation'; rpcId: CodexRpcId; persist: ElicitationPersist | null }
    );

type ElicitationPersist = 'always' | 'session';

/* A form that asks for no fields is a yes or no, which is all an approval card can answer. */
function isConfirmation(params: Frame): boolean {
    return (
        params.mode === 'form' &&
        isRecord(params.requestedSchema) &&
        Object.keys(isRecord(params.requestedSchema.properties) ? params.requestedSchema.properties : {}).length === 0
    );
}

/* The widest remembering the MCP server offers, which the one "always" button of a card stands for. */
function elicitationPersist(meta: Frame): ElicitationPersist | null {
    const offered = Array.isArray(meta.persist) ? meta.persist : [];

    return offered.includes('always') ? 'always' : offered.includes('session') ? 'session' : null;
}

/* The arguments as the MCP server shows them to a person, keyed by name, so the card sums up the call. */
function elicitationInput(meta: Frame): Frame {
    const input: Frame = {};

    for (const param of Array.isArray(meta.tool_params_display) ? meta.tool_params_display : []) {
        if (isRecord(param) && typeof param.name === 'string') {
            input[param.name] = param.value;
        }
    }

    return input;
}

// The latest reset of every spent window; one without a known reset leaves resuming to a person.
export function spentUntil(windows: readonly UsageWindow[]): number | null {
    const spent = windows.filter((window) => window.used >= 1);

    if (spent.length === 0 || spent.some((window) => window.resetsAt === null)) {
        return null;
    }

    return Math.max(...spent.map((window) => window.resetsAt!));
}

/*
 * The `codex app-server` protocol, in and out. Notifications and the server's own requests become
 * backend events, and an answer becomes the reply or the steer that settles one. One instance belongs
 * to one process; request ids start at 0 in every process, so they carry the generation.
 */
export class CodexProtocol {
    private readonly generation: number;
    private readonly pending = new Map<string, Pending>();
    // The input the thread shows for an item, so an approval about it can repeat what it is for.
    private readonly toolInputs = new Map<string, RequestOwner & { input: unknown; changes: ChatFileChange[] }>();
    private codexTurnId: string | null = null;
    // The last message of the turn that is no commentary along the way, which is the answer once the turn completed.
    private answerText: string | null = null;
    // The row of the turn's plan, which every `turn/plan/updated` replaces and the turn's end settles.
    private planRef: string | null = null;
    // The code of the turn's last error Codex gave up on, kept for the failed turn, whose own error may lack it.
    private failureCode: string | null = null;
    // Why the API refused the turn's schema, kept from that same error for the same reason.
    private refusedSchema: string | null = null;
    // Command items with a terminal session of their own, by item id, to the process id that ending one names.
    private readonly openTerminals = new Map<string, string>();
    private readonly backgroundTerminals = new Map<string, string>();
    // Background terminals ended because Codex no longer listed their process, so a completion that still comes only fills in the row.
    private readonly goneTerminals = new Set<string>();
    // When the plan's spent window lifts, from its last rate limit update; null while no window is spent.
    private spentUntil: number | null = null;
    // The chat's own thread. A spawned agent's thread streams over the same connection, and none of it is the chat's.
    private ownThreadId: string | null = null;
    // Codex's `$CODEX_HOME` from `initialize`, the one folder a saved image is read from.
    codexHome: string | null = null;
    // Per agent thread, the ref of the row that stands for it and whether that row has settled. A row
    // that follows turns opens and settles with its thread's own turns, which Codex streams here too.
    private readonly agentRows = new Map<string, { ref: string; label: string; settled: boolean; followsTurns?: boolean }>();
    // Agent threads the chat reached without seeing them start, which get a row only once they run a turn.
    private readonly reachedAgents = new Map<string, { ref: string; path: string }>();
    // The turn each agent thread runs now, by thread, since a stop has to name both.
    private readonly childTurns = new Map<string, string>();
    // What Codex's reviewer said of an item it turned down, by item id, until the turn ends.
    private readonly refusals = new Map<string, string>();
    // The context the last token usage named, so a compaction knows what it folded.
    private contextTokens = 0;
    // While a compaction runs: the size it started from, and the usage Codex 0.166.0 sends just before the item completes.
    private compacting: { preTokens: number; postTokens: number; contextWindow: number } | null = null;
    // True once the handshake said the thread runs full access, so the host answers what Codex still asks itself.
    private fullAccess = false;
    // Answers to server requests the protocol settled without a person, for the backend to send.
    private readonly replies: Array<{ rpcId: CodexRpcId; result: unknown }> = [];

    constructor(generation: number) {
        this.generation = generation;
    }

    /* The final message of the turn that runs, or of the last one that completed. */
    get turnAnswer(): string | null {
        return this.answerText;
    }

    /* The turn Codex is running, what `turn/interrupt` needs. */
    get turnId(): string | null {
        return this.codexTurnId;
    }

    /* The turn every agent thread runs now, by thread, agents of agents included. */
    get subagentTurns(): ReadonlyMap<string, string> {
        return this.childTurns;
    }

    /* When the plan's spent windows lift, as the last rate limit update said. */
    get spentResetsAt(): number | null {
        return this.spentUntil;
    }

    /* Whether a terminal Codex left running past its turn still waits for the item that ends it. */
    get runsTerminals(): boolean {
        return this.backgroundTerminals.size > 0;
    }

    /*
     * Ends the background terminals whose process Codex no longer lists, by process or item id. Codex can drop
     * the item that completes a command whose shell exited (openai/codex#53488), which left its row running and
     * held a task for its whole limit. How it ended is unknown, so the row ends stopped and without output.
     */
    settleGoneTerminals(live: ReadonlySet<string>): BackendEvent[] {
        const events: BackendEvent[] = [];

        for (const [ref, processId] of this.backgroundTerminals) {
            if (live.has(processId) || live.has(ref)) {
                continue;
            }

            this.backgroundTerminals.delete(ref);
            this.goneTerminals.add(ref);
            events.push({ type: 'tool.done', ref, output: null, state: 'done', stopped: true });
            events.push({ type: 'background.ended', taskId: processId });
        }

        return events;
    }

    /* The answers `handle` settled itself since the last call, which the backend sends as replies. */
    takeReplies(): Array<{ rpcId: CodexRpcId; result: unknown }> {
        return this.replies.splice(0);
    }

    /* The result of `thread/start` or `thread/resume`. The thread id is what a terminal resumes. */
    threadReady(result: unknown, askedSandbox?: string): BackendEvent[] {
        const thread = isRecord(result) && isRecord(result.thread) ? result.thread : {};
        this.ownThreadId = str(thread.id) ?? this.ownThreadId;
        const approvalPolicy = isRecord(result) ? result.approvalPolicy : null;
        const policy = codexPolicyName(approvalPolicy);
        const sandbox = isRecord(result) && isRecord(result.sandbox) ? str(result.sandbox.type) : null;
        const effectiveRuntimeMode = policy && sandbox ? codexRuntimeMode(approvalPolicy, sandbox) : undefined;
        // What the thread really runs decides, so a policy Codex's own config put in place of ours keeps asking the person.
        this.fullAccess = effectiveRuntimeMode === 'full-access';

        return [
            {
                type: 'session',
                agentSessionId: str(thread.id),
                model: (isRecord(result) ? str(result.model) : null) ?? str(thread.model),
                title: cleanTitle(thread.name),
                ...(policy && sandbox ? { permissionMode: `${policy} / ${sandbox}` } : {}),
                ...(effectiveRuntimeMode === undefined ? {} : { effectiveRuntimeMode })
            },
            // On Windows a sandbox that was never set up leaves a thread read-only without an error, and the question that sets it up lives in Codex's TUI.
            ...(askedSandbox === 'workspace-write' && sandbox === 'readOnly'
                ? [{ type: 'note' as const, level: 'warning' as const, text: SANDBOX_NOT_SET_UP }]
                : [])
        ];
    }

    handle(frame: CodexFrame): BackendEvent[] {
        const events: BackendEvent[] = [];

        if (typeof frame.method !== 'string') {
            return events;
        }

        const params = isRecord(frame.params) ? frame.params : {};

        if (frame.id !== undefined) {
            this.handleServerRequest(frame.method, frame.id as CodexRpcId, params, events);

            return events;
        }

        if (frame.method === 'serverRequest/resolved') {
            const rpcId = params.requestId;

            if (typeof rpcId === 'number' || typeof rpcId === 'string') {
                const requestId = this.requestId(rpcId);
                this.pending.delete(requestId);
                events.push({ type: 'request.withdrawn', requestId });
            }

            return events;
        }

        if (frame.method === 'item/started' || frame.method === 'item/completed') {
            this.rememberPatch(params);
        }

        // Codex 0.156.1 streams a spawned agent's turns, items and usage here too, under that agent's thread id.
        const threadId = frame.method === 'thread/started' ? (isRecord(params.thread) ? str(params.thread.id) : null) : str(params.threadId);

        if (threadId !== null && this.ownThreadId !== null && threadId !== this.ownThreadId) {
            if (frame.method === 'turn/started') {
                const turnId = isRecord(params.turn) ? str(params.turn.id) : null;

                if (turnId !== null) {
                    this.childTurns.set(threadId, turnId);
                }

                this.childTurnStarted(threadId, events);
            } else if (frame.method === 'turn/completed') {
                const turnId = isRecord(params.turn) ? str(params.turn.id) : null;
                const completed = isRecord(params.turn) && params.turn.status === 'completed';

                if (turnId === null || turnId === this.childTurns.get(threadId)) {
                    this.childTurns.delete(threadId);
                }

                this.withdrawOwner(threadId, turnId, events, completed);
                this.childTurnCompleted(threadId, completed, events);
            } else if (frame.method === 'thread/closed') {
                this.childTurns.delete(threadId);
                this.withdrawOwner(threadId, null, events);
            } else if (frame.method === 'item/started') {
                this.childCommandStarted(threadId, params, events);
            }

            return events;
        }

        switch (frame.method) {
            case 'thread/started':
                this.ownThreadId = threadId ?? this.ownThreadId;
                events.push({ type: 'session', agentSessionId: threadId, model: null });

                break;
            case 'thread/name/updated': {
                const title = cleanTitle(params.threadName);

                if (title !== null) {
                    events.push({ type: 'title', title });
                }

                break;
            }
            case 'turn/started':
                this.codexTurnId = isRecord(params.turn) ? str(params.turn.id) : null;
                this.failureCode = null;
                this.refusedSchema = null;
                this.answerText = null;
                events.push({ type: 'turn.started' });

                break;
            case 'turn/completed':
                this.handleTurnCompleted(params, events);

                break;
            case 'thread/goal/updated':
                events.push({ type: 'goal', goal: codexGoal(params.goal) });

                break;
            case 'turn/plan/updated': {
                const turnId = str(params.turnId) ?? this.codexTurnId;
                this.planRef = `turn-plan-${turnId ?? 'unknown'}`;
                events.push({ type: 'tool.started', ref: this.planRef, name: 'TodoWrite', input: { todos: planTodos(params.plan) }, parentRef: null });

                break;
            }
            case 'hook/completed': {
                for (const text of isRecord(params.run) ? hookNotes(params.run) : []) {
                    events.push({ type: 'note', level: 'warning', text });
                }

                break;
            }
            case 'item/autoApprovalReview/completed': {
                const ref = str(params.targetItemId);
                const refusal = isRecord(params.review) ? reviewRefusal(params.review) : null;

                if (ref !== null && refusal !== null) {
                    this.refusals.set(ref, refusal);
                }

                break;
            }
            case 'thread/goal/cleared':
                events.push({ type: 'goal', goal: null });

                break;
            case 'thread/closed':
                this.withdrawOwner(threadId ?? this.ownThreadId, null, events);

                break;
            case 'item/started':
            case 'item/completed':
                this.handleItem(params, frame.method === 'item/completed', events);

                break;
            case 'item/agentMessage/delta': {
                const ref = str(params.itemId);
                const text = str(params.delta);

                if (ref && text) {
                    events.push({ type: 'text.delta', ref, text });
                }

                break;
            }
            case 'item/reasoning/summaryTextDelta':
            case 'item/reasoning/textDelta': {
                const ref = str(params.itemId);
                const text = str(params.delta);

                if (ref && text) {
                    events.push({ type: 'thinking.delta', ref, text });
                }

                break;
            }
            case 'item/reasoning/summaryPartAdded': {
                // A new part of the same summary; without a break the parts run into each other.
                const ref = str(params.itemId);

                if (ref && num(params.summaryIndex) > 0) {
                    events.push({ type: 'thinking.delta', ref, text: '\n\n' });
                }

                break;
            }
            case 'item/commandExecution/outputDelta': {
                const ref = str(params.itemId);
                const text = outputChunk(params);

                if (ref && text) {
                    events.push({ type: 'tool.output', ref, text });
                }

                break;
            }
            case 'thread/tokenUsage/updated': {
                const usage = isRecord(params.tokenUsage) ? params.tokenUsage : {};
                const last = isRecord(usage.last) ? usage.last : {};
                const contextWindow = num(usage.modelContextWindow);
                const contextTokens = num(last.totalTokens);

                // Ahead of the marker it would read as the size before the fold, so it waits for the item to complete.
                if (this.compacting !== null) {
                    this.compacting.postTokens = contextTokens;
                    this.compacting.contextWindow = contextWindow;

                    break;
                }

                this.contextTokens = contextTokens;
                events.push({
                    type: 'usage',
                    contextTokens,
                    ...(contextWindow > 0 ? { contextWindow } : {})
                });

                break;
            }
            case 'error': {
                const error = isRecord(params.error) ? params.error : {};
                const code = params.willRetry === true ? null : rejectedHistoryCode(error);
                const refusal = params.willRetry === true ? null : schemaRefusal(error);

                // The failed turn says why in words of its own; the API's body may carry the request's headers.
                if (code !== null || refusal !== null) {
                    this.failureCode = code ?? this.failureCode;
                    this.refusedSchema = refusal ?? this.refusedSchema;

                    break;
                }

                events.push({ type: 'note', level: params.willRetry === true ? 'warning' : 'error', text: str(error.message) ?? 'Codex reported an error' });

                if (params.willRetry === true) {
                    events.push({ type: 'quiet.watch' });
                }

                break;
            }
            case 'account/rateLimits/updated': {
                // The plan's own numbers, sent beside a token usage tick; the usage monitor keeps them.
                const reading = readCodexLimits(isRecord(params.rateLimits) ? params.rateLimits : params);

                if (reading !== null) {
                    this.spentUntil = spentUntil(reading.windows);

                    if (reading.windows.length > 0) {
                        events.push({ type: 'limits', update: { kind: 'codex', plan: reading.plan, windows: reading.windows } });
                    }
                }

                break;
            }
            case 'mcpServer/startupStatus/updated': {
                // The only word Codex says about a server that did not start; the turn runs on without its tools.
                const name = str(params.name);

                if (params.status === 'failed' && name !== null) {
                    const error = str(params.error);

                    events.push({
                        type: 'note',
                        level: 'warning',
                        text: `The MCP server "${name}" failed to start, so this chat runs without its tools${error === null ? '.' : `: ${error}`}`
                    });
                }

                break;
            }
            case 'model/rerouted': {
                const model = str(params.toModel);

                if (model) {
                    events.push({ type: 'model', model });
                }

                break;
            }
            default:
                break;
        }

        return events;
    }

    approvalDecision(requestId: string, decision: ApprovalDecision): { rpcId: CodexRpcId; result: unknown } | null {
        const pending = this.pending.get(requestId);

        if (pending?.type === 'permissions') {
            this.pending.delete(requestId);

            return {
                rpcId: pending.rpcId,
                result: { permissions: decision === 'deny' ? {} : pending.permissions, scope: decision === 'allow-always' ? 'session' : 'turn' }
            };
        }

        if (pending?.type === 'elicitation') {
            this.pending.delete(requestId);

            return { rpcId: pending.rpcId, result: elicitationAnswer(decision, pending.persist) };
        }

        if (pending?.type !== 'approval') {
            return null;
        }

        this.pending.delete(requestId);

        return { rpcId: pending.rpcId, result: { decision: codexDecision(decision, pending) } };
    }

    /* An RPC reply, or plain text that continues the chat, for a question that still waits. */
    questionAnswer(requestId: string, answers: Record<string, string>): CodexAnswer | null {
        const pending = this.pending.get(requestId);

        if (pending?.type !== 'question') {
            return null;
        }

        this.pending.delete(requestId);
        const given = pending.questionIds.map((id) => answers[id]).filter((answer): answer is string => answer !== undefined);

        if (pending.rpcId === null) {
            // An async question is answered like a message from the person, into the running turn.
            return { kind: 'steer', text: given.join('\n') };
        }

        const byId: Record<string, { answers: string[] }> = {};

        for (const id of pending.questionIds) {
            const answer = answers[id];

            if (answer !== undefined) {
                byId[id] = { answers: [answer] };
            }
        }

        return { kind: 'respond', rpcId: pending.rpcId, result: { answers: byId } };
    }

    dismissQuestionAnswer(requestId: string): CodexAnswer | null {
        const pending = this.pending.get(requestId);

        return pending?.type === 'question' && pending.async === true && pending.rpcId !== null ? this.questionAnswer(requestId, {}) : null;
    }

    /* Drops an asynchronous question the person walked away from; a blocking one has to be answered. */
    dismissQuestion(requestId: string): boolean {
        const pending = this.pending.get(requestId);

        if (pending?.type !== 'question' || pending.rpcId !== null) {
            return false;
        }

        this.pending.delete(requestId);

        return true;
    }

    forgetPending(): void {
        this.pending.clear();
        this.toolInputs.clear();
        this.agentRows.clear();
        this.reachedAgents.clear();
        this.childTurns.clear();
        this.refusals.clear();
    }

    declineRequest(requestId: string): { rpcId: CodexRpcId; result: unknown } | null {
        const pending = this.pending.get(requestId);

        if (!pending) {
            return null;
        }

        if (pending.type !== 'question') {
            return this.approvalDecision(requestId, 'deny');
        }

        this.pending.delete(requestId);

        return pending.rpcId === null ? null : { rpcId: pending.rpcId, result: { answers: {} } };
    }

    private owner(params: Frame): RequestOwner {
        const threadId = str(params.threadId) ?? this.ownThreadId;

        return { threadId, turnId: str(params.turnId) ?? (threadId === this.ownThreadId ? this.codexTurnId : null) };
    }

    private toolKey(threadId: string | null, itemId: string): string {
        return JSON.stringify([threadId, itemId]);
    }

    private rememberPatch(params: Frame): void {
        const item = isRecord(params.item) ? params.item : null;

        if (item?.type !== 'fileChange' || typeof item.id !== 'string') {
            return;
        }

        const owner = this.owner(params);
        const changes = parseChanges(item.changes);
        this.toolInputs.set(this.toolKey(owner.threadId, item.id), { ...owner, input: { summary: changes.map((change) => change.path).join(', ') }, changes });

        // An approval copies its input into the event, so evicting cached metadata cannot change an open card.
        if (this.toolInputs.size > 512) {
            this.toolInputs.delete(this.toolInputs.keys().next().value!);
        }
    }

    private withdrawOwner(threadId: string | null, turnId: string | null, events: BackendEvent[], keepAsyncQuestions = false): void {
        const belongs = (owner: RequestOwner): boolean => owner.threadId === threadId && (turnId === null || owner.turnId === null || owner.turnId === turnId);

        for (const [requestId, pending] of this.pending) {
            if (belongs(pending) && !(keepAsyncQuestions && pending.type === 'question' && pending.async === true)) {
                this.pending.delete(requestId);
                events.push({ type: 'request.withdrawn', requestId });
            }
        }

        for (const [key, input] of this.toolInputs) {
            if (belongs(input)) {
                this.toolInputs.delete(key);
            }
        }
    }

    private isChildRequest(params: Frame): boolean {
        const threadId = str(params.threadId);

        return threadId !== null && this.ownThreadId !== null && threadId !== this.ownThreadId;
    }

    private requestDescription(params: Frame, description: string | null): string | null {
        if (!this.isChildRequest(params)) {
            return description;
        }

        const threadId = str(params.threadId)!;
        const label = this.agentRows.get(threadId)?.label || threadId;

        return [`Requested by subagent ${label}.`, description].filter(Boolean).join(' ');
    }

    private requestId(rpcId: CodexRpcId): string {
        return `${this.generation}-${rpcId}`;
    }

    private handleServerRequest(method: string, rpcId: CodexRpcId, params: Frame, events: BackendEvent[]): void {
        const requestId = this.requestId(rpcId);

        if (method === 'item/tool/requestUserInput') {
            const questions = parseBlockingQuestions(params.questions);

            if (questions.length === 0) {
                return;
            }

            this.pending.set(requestId, {
                ...this.owner(params),
                type: 'question',
                rpcId,
                questionIds: questions.map((question) => question.id),
                async: params.isBlocking === false
            });

            events.push({
                type: 'question.requested',
                requestId,
                questions,
                ...(params.isBlocking === false ? { async: true } : {}),
                ...(this.isChildRequest(params) ? { background: true } : {})
            });

            return;
        }

        if (method === 'item/permissions/requestApproval') {
            if (!isRecord(params.permissions)) {
                return;
            }

            const permissions = params.permissions;
            this.pending.set(requestId, { ...this.owner(params), type: 'permissions', rpcId, permissions });

            events.push({
                type: 'approval.requested',
                requestId,
                ref: str(params.itemId),
                toolName: 'RequestPermissions',
                input: { cwd: params.cwd, permissions },
                description: this.requestDescription(params, str(params.reason)),
                canAllowAlways: true,
                allowAlways: { label: 'Allow for this session', description: 'Grant these permissions for the rest of this session.' },
                ...(this.isChildRequest(params) ? { background: true } : {})
            });

            return;
        }

        if (method === 'mcpServer/elicitation/request') {
            this.elicitation(requestId, rpcId, params, events);

            return;
        }

        const kind = method === 'item/commandExecution/requestApproval' ? 'command' : method === 'item/fileChange/requestApproval' ? 'fileChange' : null;

        if (!kind) {
            return;
        }

        // Under full access the host answers what Codex still asks, for a subagent's thread as for its own.
        if (kind === 'command' && this.fullAccess && !asksNetwork(params)) {
            this.replies.push({ rpcId, result: { decision: 'accept' } });

            return;
        }

        const itemId = str(params.itemId);
        const known = itemId ? this.toolInputs.get(this.toolKey(this.owner(params).threadId, itemId)) : undefined;

        const decisions = Array.isArray(params.availableDecisions)
            ? params.availableDecisions.map((decision) =>
                  typeof decision === 'string' ? decision : (Object.keys(isRecord(decision) ? decision : {})[0] ?? '')
              )
            : [];

        const amendmentWords = Array.isArray(params.proposedExecpolicyAmendment)
            ? params.proposedExecpolicyAmendment.filter((word): word is string => typeof word === 'string')
            : [];

        const amendment = amendmentWords.length > 0 ? amendmentWords : null;

        // The person must see what they are approving, so a file change repeats its diffs here.
        const input =
            kind === 'command'
                ? { command: unwrapCommand(str(params.command) ?? ''), cwd: str(params.cwd) ?? undefined }
                : { ...(isRecord(known?.input) ? known.input : { itemId }), changes: known?.changes ?? [] };

        this.pending.set(requestId, {
            ...this.owner(params),
            type: 'approval',
            rpcId,
            kind,
            amendment,
            decisions
        });

        events.push({
            type: 'approval.requested',
            requestId,
            ref: itemId,
            toolName: kind === 'command' ? 'Bash' : 'ApplyPatch',
            input,
            description: this.requestDescription(params, str(params.reason)),
            canAllowAlways: amendment !== null || decisions.includes('acceptForSession'),
            ...(this.isChildRequest(params) ? { background: true } : {}),
            ...(amendment !== null
                ? {
                      allowAlways: {
                          label: 'Allow this command prefix',
                          description: `Allow future commands matching this prefix: ${JSON.stringify(amendment)}`
                      }
                  }
                : decisions.includes('acceptForSession')
                  ? { allowAlways: { label: 'Allow for this session', description: 'Allow this provider permission for the rest of the session.' } }
                  : {})
        });
    }

    /*
     * An MCP server asking the person something, such as computer use asking before it touches an app. Only a yes or no
     * can be answered: full access accepts it, any other mode shows a card. A form with fields or a link gets `cancel`,
     * never `decline`, which an MCP server may keep as the person's refusal.
     */
    private elicitation(requestId: string, rpcId: CodexRpcId, params: Frame, events: BackendEvent[]): void {
        if (!isConfirmation(params)) {
            this.replies.push({ rpcId, result: { action: 'cancel' } });

            return;
        }

        if (this.fullAccess) {
            this.replies.push({ rpcId, result: { action: 'accept', content: {} } });

            return;
        }

        const meta = isRecord(params._meta) ? params._meta : {};
        const persist = elicitationPersist(meta);
        this.pending.set(requestId, { ...this.owner(params), type: 'elicitation', rpcId, persist });

        events.push({
            type: 'approval.requested',
            requestId,
            ref: str(meta.callId),
            toolName: str(meta.connector_name) ?? str(params.serverName) ?? 'MCP',
            input: elicitationInput(meta),
            description: this.requestDescription(params, str(params.message)),
            canAllowAlways: persist !== null,
            ...(this.isChildRequest(params) ? { background: true } : {}),
            ...(persist === 'always'
                ? { allowAlways: { label: 'Always allow', description: 'Codex remembers this approval, also in later chats.' } }
                : persist === 'session'
                  ? { allowAlways: { label: 'Allow for this session', description: 'Codex remembers this approval for the rest of the session.' } }
                  : {})
        });
    }

    private handleItem(params: Frame, completed: boolean, events: BackendEvent[]): void {
        const item = isRecord(params.item) ? params.item : null;
        const ref = item ? str(item.id) : null;

        if (!item || !ref) {
            return;
        }

        switch (item.type) {
            case 'agentMessage': {
                const questions = parseAsyncQuestions(item.questions);

                if (questions.length > 0) {
                    // Codex keeps polling for an answer to this one; the id it carries is the item's own.
                    if (!completed || this.pending.has(ref)) {
                        return;
                    }

                    this.pending.set(ref, {
                        ...this.owner(params),
                        type: 'question',
                        rpcId: null,
                        questionIds: questions.map((question) => question.id),
                        async: true
                    });

                    events.push({ type: 'question.requested', requestId: ref, questions, async: true });

                    return;
                }

                if (completed && item.phase !== 'commentary') {
                    this.answerText = str(item.text);
                }

                this.text(ref, str(item.text) ?? '', completed, events, str(item.phase) ?? undefined);

                return;
            }
            case 'plan':
                this.text(`plan-${ref}`, str(item.text) ?? '', completed, events);

                return;
            case 'reasoning': {
                // The deltas already streamed this; the completed item is what a resumed thread replays.
                const lines = [...toLines(item.summary), ...toLines(item.content)];

                if (completed && lines.length > 0) {
                    events.push({ type: 'thinking.done', ref, text: lines.join('\n\n') });
                }

                return;
            }
            case 'commandExecution': {
                const output = str(item.aggregatedOutput) ?? '';
                const succeeded = str(item.status) === 'completed';
                // Its turn is long over, so only the row learns how it ended; a start again would open a turn nobody ends.
                const backgroundId = this.backgroundTerminals.get(ref);

                if (completed && backgroundId !== undefined) {
                    this.backgroundTerminals.delete(ref);
                    events.push({ type: 'tool.done', ref, output, state: succeeded ? 'done' : 'error' });
                    events.push({ type: 'background.ended', taskId: backgroundId });

                    return;
                }

                if (completed && this.goneTerminals.delete(ref)) {
                    events.push({ type: 'tool.done', ref, output, state: succeeded ? 'done' : 'error' });

                    return;
                }

                const processId = str(item.processId);

                if (!completed && processId !== null) {
                    this.openTerminals.set(ref, processId);
                } else {
                    this.openTerminals.delete(ref);
                }

                this.tool(
                    ref,
                    'Bash',
                    { command: unwrapCommand(str(item.command) ?? ''), cwd: str(item.cwd) ?? undefined },
                    completed,
                    output,
                    succeeded,
                    events
                );

                return;
            }
            case 'fileChange': {
                const changes = parseChanges(item.changes);

                this.tool(
                    ref,
                    'ApplyPatch',
                    { summary: changes.map((change) => change.path).join(', ') },
                    completed,
                    changes.map((change) => change.diff).join('\n'),
                    str(item.status) === 'completed',
                    events,
                    changes
                );

                return;
            }
            case 'mcpToolCall': {
                const result = isRecord(item.result) ? textOf(item.result.content) : '';
                const error = isRecord(item.error) ? (str(item.error.message) ?? '') : '';

                this.tool(
                    ref,
                    `${str(item.server) ?? 'mcp'}/${str(item.tool) ?? 'tool'}`,
                    item.arguments ?? {},
                    completed,
                    error || result,
                    str(item.status) === 'completed',
                    events
                );

                return;
            }
            case 'dynamicToolCall':
                this.tool(ref, str(item.tool) ?? 'tool', item.arguments ?? {}, completed, textOf(item.contentItems), item.success !== false, events);

                return;
            case 'imageGeneration': {
                const revisedPrompt = str(item.revisedPrompt) ?? undefined;
                const transparentBackground = typeof item.transparentBackground === 'boolean' ? item.transparentBackground : undefined;

                const input = {
                    ...(revisedPrompt === undefined ? {} : { revisedPrompt }),
                    ...(transparentBackground === undefined ? {} : { transparentBackground })
                };

                if (!completed) {
                    this.tool(ref, 'ImageGeneration', input, false, '', true, events);

                    return;
                }

                try {
                    if (item.failure || item.status !== 'completed') {
                        throw new Error(
                            isRecord(item.failure) ? (str(item.failure.message) ?? 'Image generation failed') : (str(item.failure) ?? 'Image generation failed')
                        );
                    }

                    const savedPath = str(item.savedPath);

                    // Newer versions name the file in Codex's store instead of sending it inline; an inline result still wins.
                    const image =
                        !str(item.result) && str(item.fileId) && savedPath
                            ? savedGeneratedImage(savedPath, this.codexHome, revisedPrompt)
                            : generatedImage(str(item.result) ?? '', revisedPrompt);
                    events.push({ type: 'image.generated', ref, ...image, ...input });
                } catch (error) {
                    this.tool(ref, 'ImageGeneration', input, true, error instanceof Error ? error.message : 'Image generation failed', false, events);
                }

                return;
            }
            case 'imageView':
                this.tool(ref, 'ImageView', { path: str(item.path) ?? '' }, completed, '', true, events);

                return;
            case 'webSearch': {
                const action = isRecord(item.action) ? item.action : {};
                this.tool(ref, 'WebSearch', { query: str(item.query) ?? str(action.query) ?? '' }, completed, '', true, events);

                return;
            }
            case 'collabAgentToolCall': {
                // Codex's own multi-agent calls; spawnAgent is the one handled as a delegation.
                const tool = str(item.tool) ?? 'collabAgent';
                const input = { tool, prompt: str(item.prompt) ?? undefined, model: str(item.model) ?? undefined, threads: item.receiverThreadIds ?? [] };

                if (tool === 'spawnAgent') {
                    this.spawnedAgent(ref, item, input, events);

                    return;
                }

                this.tool(ref, tool, input, completed, collabAgentOutput(item.agentsStates), str(item.status) === 'completed', events);
                this.settleEndedAgents(item.agentsStates, events);

                return;
            }
            case 'subAgentActivity':
                this.subAgentActivity(item, events);

                return;
            case 'contextCompaction':
                this.compaction(completed, events);

                return;
            default:
                return;
        }
    }

    /* The fold as one marker: the size it started from, and what Codex counted once it was done. */
    private compaction(completed: boolean, events: BackendEvent[]): void {
        if (!completed) {
            this.compacting = { preTokens: this.contextTokens, postTokens: 0, contextWindow: 0 };

            return;
        }

        const held = this.compacting ?? { preTokens: this.contextTokens, postTokens: 0, contextWindow: 0 };
        this.compacting = null;

        events.push({
            type: 'compaction',
            preTokens: held.preTokens > 0 ? held.preTokens : null,
            ...(held.postTokens > 0 ? { postTokens: held.postTokens } : {})
        });

        if (held.postTokens > 0) {
            this.contextTokens = held.postTokens;
        }

        if (held.contextWindow > 0) {
            events.push({ type: 'usage', contextWindow: held.contextWindow });
        }
    }

    /* A compaction that ended without its item completing lets the usage it held go as an ordinary count. */
    private releaseCompaction(events: BackendEvent[]): void {
        const held = this.compacting;
        this.compacting = null;

        if (held === null || held.postTokens === 0) {
            return;
        }

        this.contextTokens = held.postTokens;
        events.push({ type: 'usage', contextTokens: held.postTokens, ...(held.contextWindow > 0 ? { contextWindow: held.contextWindow } : {}) });
    }

    private handleTurnCompleted(params: Frame, events: BackendEvent[]): void {
        this.releaseCompaction(events);
        const turn = isRecord(params.turn) ? params.turn : {};
        const status = str(turn.status);
        const error = isRecord(turn.error) ? str(turn.error.message) : null;
        const limit = status === 'failed' && isRecord(turn.error) ? this.limitOf(turn.error.codexErrorInfo) : null;
        const code = status === 'failed' ? ((isRecord(turn.error) ? rejectedHistoryCode(turn.error) : null) ?? this.failureCode) : null;
        const refusal = status === 'failed' ? ((isRecord(turn.error) ? schemaRefusal(turn.error) : null) ?? this.refusedSchema) : null;
        const turnId = str(turn.id) ?? this.codexTurnId;
        this.codexTurnId = null;
        this.failureCode = null;
        this.refusedSchema = null;
        this.withdrawOwner(str(params.threadId) ?? this.ownThreadId, turnId, events, status === 'completed');

        // A terminal session still open as the turn ends is one Codex left running; it only completes once its process does.
        for (const [ref, processId] of this.openTerminals) {
            this.backgroundTerminals.set(ref, processId);
            events.push({ type: 'background.started', taskId: processId, ref, monitor: false, description: null, outputInRow: true });
        }

        this.openTerminals.clear();
        this.refusals.clear();

        if (this.planRef !== null) {
            events.push({ type: 'tool.done', ref: this.planRef, output: null, state: 'done' });
            this.planRef = null;
        }

        events.push({
            type: 'turn.done',
            state: status === 'interrupted' ? 'aborted' : status === 'failed' ? 'error' : 'done',
            // Codex reports no cost; the turn keeps a zero so the fold label can still say how long it took.
            costUsd: 0,
            ...(status === 'failed' ? { error: refusal ?? error ?? 'The turn failed' } : {}),
            ...(refusal === null ? {} : { schemaRefused: true }),
            ...(code === null ? {} : { code }),
            ...(turnId === null ? {} : { native: { turnId } }),
            ...(limit === null ? {} : { limit })
        });
    }

    /*
     * The `codexErrorInfo` of a failed turn, as Codex 0.156.1 names it: `usageLimitExceeded` is the plan's
     * limit, with the reset of the window its last update showed spent, and `serverOverloaded` or
     * `rateLimitExceeded` a model too busy to answer now.
     */
    private limitOf(info: unknown): ChatTurnLimit | null {
        if (info === 'usageLimitExceeded') {
            return { kind: 'usage', ...(this.spentUntil === null ? {} : { resetsAt: this.spentUntil }) };
        }

        if (info === 'serverOverloaded' || info === 'rateLimitExceeded') {
            return { kind: 'overload' };
        }

        return null;
    }

    private text(ref: string, text: string, completed: boolean, events: BackendEvent[], phase?: string): void {
        events.push({ type: completed ? 'text.done' : 'text.delta', ref, text, ...(phase === undefined ? {} : { phase }) });
    }

    /*
     * An agent Codex spawned, as a spawnAgent call reports it. It works in a thread of its own, so this row
     * never grows children or a report. The call completes once the agent runs; only the state Codex keeps
     * per agent says when it stopped. A spawn that failed opened no agent to wait for.
     */
    private spawnedAgent(ref: string, item: Frame, input: unknown, events: BackendEvent[]): void {
        const summary = collabAgentOutput(item.agentsStates);
        // One spawn opens one thread; Codex only knows its id once the call went through.
        const threadId = Array.isArray(item.receiverThreadIds) ? str(item.receiverThreadIds[0]) : null;
        events.push({ type: 'tool.started', ref, name: 'Agent', input, parentRef: null });

        events.push({
            type: 'task.started',
            ref,
            description: (str(item.prompt) ?? '').split('\n')[0] ?? '',
            subagentType: null,
            prompt: str(item.prompt),
            // A spawned agent never blocks the turn that spawned it.
            background: true,
            ...(threadId ? { threadId } : {})
        });

        if (threadId === null) {
            if (str(item.status) === 'failed') {
                events.push({ type: 'task.done', ref, summary: summary || null, ok: false });
            }

            return;
        }

        if (!this.agentRows.has(threadId)) {
            this.agentRows.set(threadId, { ref, label: (str(item.prompt) ?? '').split('\n')[0] ?? '', settled: false });
        }

        if (!this.settleEndedAgents(item.agentsStates, events)) {
            events.push({ type: 'task.progress', ref, summary: summary || null, lastTool: null, usage: null });
        }
    }

    /* A command a spawned agent starts in its own thread, as progress on the row that stands for that agent. */
    private childCommandStarted(threadId: string, params: Frame, events: BackendEvent[]): void {
        const item = isRecord(params.item) ? params.item : null;
        const row = this.agentRows.get(threadId);
        const command = item?.type === 'commandExecution' ? str(item.command) : null;

        if (row === undefined || row.settled || command === null) {
            return;
        }

        events.push({ type: 'task.progress', ref: row.ref, summary: unwrapCommand(command), lastTool: 'Bash', usage: null });
    }

    private settleEndedAgents(states: unknown, events: BackendEvent[]): boolean {
        let settled = false;

        for (const [threadId, state] of Object.entries(isRecord(states) ? states : {})) {
            const status = isRecord(state) ? str(state.status) : null;
            const row = this.agentRows.get(threadId);

            if (row === undefined || row.settled || status === null || !ENDED_AGENT_STATES.has(status)) {
                continue;
            }

            row.settled = true;
            this.withdrawOwner(threadId, null, events, status === 'completed');
            settled = true;
            events.push({ type: 'task.done', ref: row.ref, summary: collabAgentOutput({ [threadId]: state }), ok: status === 'completed' });
        }

        return settled;
    }

    /*
     * What Codex 0.156.1 reports of an agent it spawned instead of a spawnAgent call: `started` under the
     * spawn's call id with the agent's thread, then `completed` or `interrupted` under an id of its own that
     * only the thread ties back to the row. Each comes as item/started and again as item/completed.
     *
     * `interacted` stands for both a follow-up task and a plain message, and only the first starts a turn,
     * so the agent's own turns reopen and settle its row. An agent of an agent, or one spawned before a
     * restart, is only ever `interacted` here; it gets a row once a turn of its own shows it runs.
     */
    private subAgentActivity(item: Frame, events: BackendEvent[]): void {
        const ref = str(item.id);
        const threadId = str(item.agentThreadId);
        const kind = str(item.kind);

        if (ref === null || threadId === null) {
            return;
        }

        const row = this.agentRows.get(threadId);
        // The path ends in the name the parent gave the agent, which is all the stream says about its task.
        const path = str(item.agentPath) ?? '';

        if (kind === 'started' && row === undefined) {
            this.reachedAgents.delete(threadId);
            this.openAgentRow(threadId, ref, path, events);

            return;
        }

        if (kind === 'interacted' && row === undefined) {
            this.reachedAgents.set(threadId, { ref, path });

            return;
        }

        if ((kind === 'completed' || kind === 'interrupted') && row !== undefined && !row.settled) {
            row.settled = true;
            this.withdrawOwner(threadId, null, events, kind === 'completed');
            events.push({ type: 'task.done', ref: row.ref, summary: null, ok: kind === 'completed' });
        }
    }

    private openAgentRow(threadId: string, ref: string, path: string, events: BackendEvent[]): void {
        const label = path.split('/').at(-1) ?? '';
        this.agentRows.set(threadId, { ref, label, settled: false, followsTurns: true });
        events.push({ type: 'tool.started', ref, name: 'Agent', input: { agentPath: path }, parentRef: null });
        events.push({ type: 'task.started', ref, description: label, subagentType: null, prompt: null, background: true, threadId });
    }

    private childTurnStarted(threadId: string, events: BackendEvent[]): void {
        const row = this.agentRows.get(threadId);
        const reached = this.reachedAgents.get(threadId);

        if (row === undefined && reached !== undefined) {
            this.reachedAgents.delete(threadId);
            this.openAgentRow(threadId, reached.ref, reached.path, events);

            return;
        }

        if (row === undefined || !row.followsTurns || !row.settled) {
            return;
        }

        row.settled = false;

        events.push({
            type: 'task.started',
            ref: row.ref,
            description: row.label,
            subagentType: null,
            prompt: null,
            background: true,
            threadId,
            resumed: true
        });
    }

    private childTurnCompleted(threadId: string, completed: boolean, events: BackendEvent[]): void {
        const row = this.agentRows.get(threadId);

        if (row === undefined || !row.followsTurns || row.settled) {
            return;
        }

        row.settled = true;
        events.push({ type: 'task.done', ref: row.ref, summary: null, ok: completed });
    }

    private tool(
        ref: string,
        name: string,
        input: unknown,
        completed: boolean,
        output: string,
        succeeded: boolean,
        events: BackendEvent[],
        changes?: ChatFileChange[]
    ): void {
        events.push({ type: 'tool.started', ref, name, input, parentRef: null, ...(changes && changes.length > 0 ? { changes } : {}) });

        if (completed) {
            const refusal = succeeded ? undefined : this.refusals.get(ref);
            const said = refusal === undefined ? output : [output, refusal].filter((part) => part !== '').join('\n\n');
            events.push({ type: 'tool.done', ref, output: said, state: succeeded ? 'done' : 'error', ...(changes && changes.length > 0 ? { changes } : {}) });
        }
    }
}

/*
 * The decision the app-server takes for one of ours; "always" becomes its own policy amendment when it offered one.
 * `decline` is accepted even when `availableDecisions` lists only accept, the amendment and cancel.
 */
function codexDecision(decision: ApprovalDecision, pending: Extract<Pending, { type: 'approval' }>): unknown {
    if (decision === 'deny') {
        return 'decline';
    }

    if (decision === 'allow') {
        return 'accept';
    }

    if (pending.amendment) {
        return { acceptWithExecpolicyAmendment: { execpolicy_amendment: pending.amendment } };
    }

    return pending.kind === 'fileChange' || pending.decisions.includes('acceptForSession') ? 'acceptForSession' : 'accept';
}

/* A command Codex asks about for its managed network settings, which hold the person's allowlist, so only they answer it. */
function asksNetwork(params: Frame): boolean {
    const amendments = params.proposedNetworkPolicyAmendments ?? [];

    return (params.networkApprovalContext ?? null) !== null || !Array.isArray(amendments) || amendments.length > 0;
}

/* The MCP answer to a yes or no; how long it is remembered rides along in `_meta.persist`. */
function elicitationAnswer(decision: ApprovalDecision, persist: ElicitationPersist | null): unknown {
    if (decision === 'deny') {
        return { action: 'decline' };
    }

    return decision === 'allow-always' && persist !== null ? { action: 'accept', content: {}, _meta: { persist } } : { action: 'accept', content: {} };
}
