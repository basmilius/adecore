import type {
    ChatBackgroundTask,
    ChatEvent,
    ChatInfo,
    ChatItem,
    ChatNoteItem,
    ChatSubagentItem,
    ChatSubagentUsage,
    ChatToolItem,
    ChatToolProgress,
    ChatTurnLimit
} from '@adecore/agent-contracts';
import { clipText } from '@adecore/agent-contracts/text';
import { isRecord } from '@adecore/utils/record';
import type { BackendEvent, UnavailableMcpServer } from '../backends/backend.ts';
import { str } from '../fields.ts';
import { estimateContextBreakdown } from './context-breakdown.ts';
import { refreshStatus, type ChatThread } from './thread.ts';

/*
 * Content of the main conversation, which the CLI only writes inside a turn it closes with a `result`.
 * A frame that carries a parent tool call is a subagent talking inside its own row.
 */
export function isMainAgentOutput(event: BackendEvent): boolean {
    switch (event.type) {
        case 'text.done':
            return !event.parentRef;
        case 'text.delta':
        case 'thinking.delta':
        case 'thinking.done':
        case 'thinking.progress':
            return true;
        case 'tool.started':
            return event.parentRef === null;
        default:
            return false;
    }
}

/*
 * What a turn of the agent's own begins with. A request may come from a background subagent while
 * the CLI runs no turn at all, and a note or a usage line is not the agent starting to work.
 */
function startsAgentTurn(event: BackendEvent): boolean {
    return (
        event.type === 'turn.started' ||
        event.type === 'turn.wakeup' ||
        isMainAgentOutput(event) ||
        ((event.type === 'approval.requested' || event.type === 'question.requested') && event.background !== true)
    );
}

/* A markdown code block around text that may hold backticks of its own. */
export function fenced(text: string): string {
    const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(Math.max(3, longest + 1));

    return `${fence}\n${text}\n${fence}`;
}

function exitReason(providerName: string, exitCode: number | null, signal: string | null): string {
    if (signal !== null) {
        return `${providerName} was killed by ${signal}`;
    }

    return exitCode === null ? `${providerName} stopped` : `${providerName} exited with code ${exitCode}`;
}

// The Agent tool is what Claude Code calls a delegation; older builds and other CLIs say Task.
function isAgentTool(name: string): boolean {
    return name === 'Agent' || name === 'Task';
}

// What the CLI answers a background launch with; the agent itself only settles much later.
const LAUNCH_PLACEHOLDER = 'Async agent launched successfully';
const WORKFLOW_LAUNCHED = 'Workflow launched in background';

// A subagent that works longer than the row can hold: what is kept is the beginning of its work.
const MAX_SUBAGENT_ITEMS = 200;
const MAX_SUBAGENT_TEXT = 64 * 1024;

// What the CLI appends to a foreground report, in its own prose. It ends the text, so a tolerant
// match is enough: when the CLI rewords it, the row shows a stray line and nothing breaks.
const AGENT_FOOTER = /\n*agentId:[^\n]*(?:\n+<usage>([\s\S]*?)<\/usage>)?\s*$/;
const NO_OUTPUT = '(Subagent completed but returned no output.)';

// How much of a notification's summary a turn header can carry before it stops being a header.
const MAX_SUMMARY_CHARS = 80;

/*
 * One line for the header of the turn a background subagent wakes. The CLI may hand its whole
 * report as the summary, so this takes the first line that says something, cut to a length a
 * header can show; the full report itself stays on the subagent's own row.
 */
export function summaryLine(summary: string): string {
    const first = summary.split('\n').find((line) => line.trim() !== '') ?? '';
    const text = first.replace(/\s+/g, ' ').trim();

    if (text.length <= MAX_SUMMARY_CHARS) {
        return text;
    }

    const cut = clipText(text, MAX_SUMMARY_CHARS);
    const space = cut.lastIndexOf(' ');

    return `${(space > MAX_SUMMARY_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}...`;
}

function usageField(text: string, name: string): number {
    const match = new RegExp(`${name}:\\s*(\\d+)`).exec(text);

    return match ? Number(match[1]) : 0;
}

/* The report a foreground subagent ended with, without the footer the CLI adds, plus what it spent. */
export function stripAgentFooter(output: string): { text: string | null; usage: ChatSubagentUsage | null } {
    const match = AGENT_FOOTER.exec(output);
    const text = (match ? output.slice(0, match.index) : output).trim();
    const block = match?.[1];

    const usage = block
        ? { totalTokens: usageField(block, 'subagent_tokens'), toolUses: usageField(block, 'tool_uses'), durationMs: usageField(block, 'duration_ms') }
        : null;

    return { text: text === '' || text === NO_OUTPUT ? null : text, usage };
}

// The row of the call that started a background task, and whether what the command writes streams into it.
export interface BackgroundTaskSource {
    itemId: string | null;
    outputInRow: boolean;
}

// How often the thread says how far the thinking got, since a CLI may move its estimate many times a second.
const THINKING_COUNT_MS = 1_000;

/* What a projector keeps beside the thread, as plain JSON, for the host that goes on with the same CLI. */
export interface ProjectorCarry {
    taskSummary: string | null;
    taskToolUseId: string | null;
    taskFailed: boolean;
    budgets: [string, { items: number; textBytes: number }][];
    handedOver: [string, string][];
    pendingMetadata: [string, { model?: string; start?: Extract<BackendEvent, { type: 'task.started' }> }][];
    backgroundCalls: string[];
    backgroundTasks: [string, BackgroundTaskSource][];
    unplacedCalls: string[];
    wokenRows: [string, string][];
    thinking: { id: string; refs: string[]; last: string | null } | null;
    stretch: { startedAt: number; tokens: number; saidAt: number | null } | null;
    costBeforeTurn: number | null;
}

function mcpServersNote(servers: readonly UnavailableMcpServer[]): string {
    const names = (needsLogin: boolean): string =>
        servers
            .filter((server) => server.needsLogin === needsLogin)
            .map((server) => `"${server.name}"`)
            .join(', ');

    const failed = names(false);
    const logins = names(true);

    return [
        `This chat runs without the tools of ${servers.length === 1 ? 'an MCP server' : `${servers.length} MCP servers`}.`,
        ...(failed === '' ? [] : [`Failed to start: ${failed}.`]),
        ...(logins === '' ? [] : [`Needs a login: ${logins}. Run /mcp in Claude Code in a terminal to log in.`])
    ].join(' ');
}

/* An agent that was woken has more than one row, all under the CLI's own id of it. */
function agentKey(row: ChatSubagentItem): string {
    return row.native?.agentId ?? row.id;
}

interface ProjectorOptions {
    // How the CLI is named in the notes a stopped process leaves behind.
    providerName: string;
    // The account the running CLI is logged in to, for the note that asks to log in again; null for a CLI with no login of its own.
    account?(): { id: string; label: string } | null;
    now?(): number;
}

/*
 * The only place that turns what a CLI said into thread items. It reads and writes one `ChatThread`
 * and never talks to a process, so a test can feed it by hand. Item ids carry the process generation,
 * since a resumed CLI numbers its messages from the start again and must not overwrite an old item.
 */
export class ThreadProjector {
    private readonly thread: ChatThread;
    private readonly providerName: string;
    private readonly account: NonNullable<ProjectorOptions['account']>;
    private readonly now: () => number;
    // What the last background task said it did; the label of the turn the CLI opens about it.
    private taskSummary: string | null = null;
    // The subagent that turn is about, so its header can point at the row.
    private taskToolUseId: string | null = null;
    // Whether that subagent failed, when its error is no name for the turn.
    private taskFailed = false;
    // Per subagent item: how much of its own work the thread already keeps.
    private readonly budgets = new Map<string, { items: number; textBytes: number }>();
    // What an agent handed over in a call of its own, by `agentKey`, until it settles; the thread may keep no row of that call.
    private readonly handedOver = new Map<string, string>();
    private readonly pendingMetadata = new Map<string, { model?: string; start?: Extract<BackendEvent, { type: 'task.started' }> }>();
    // Calls whose command runs on past the turn that made them, so settling that turn leaves their rows running.
    private readonly backgroundCalls = new Set<string>();
    // Every background task this session started, kept after it ended so its output still reads.
    private readonly backgroundTasks = new Map<string, BackgroundTaskSource>();
    // Agents a subagent opened whose call never reached the stream (a grandchild's own); only drill-in shows them.
    private readonly unplacedCalls = new Set<string>();
    // The row of an earlier process an agent woke under, by the ref of its own call in this one: its frames still name that call.
    private readonly wokenRows = new Map<string, string>();
    // The stretch of thinking still open: its item, and which refs already streamed into it.
    private thinking: { id: string; refs: Set<string>; last: string | null } | null = null;
    // The same stretch from its first block, which may hold no text: when it began, and the estimate of its tokens with when the thread last said it.
    private stretch: { startedAt: number; tokens: number; saidAt: number | null } | null = null;
    // What the chat had cost when the running turn first reported a cost of its own; null while it reported none.
    private costBeforeTurn: number | null = null;

    constructor(thread: ChatThread, options: ProjectorOptions) {
        this.thread = thread;
        this.providerName = options.providerName;
        this.account = options.account ?? (() => null);
        this.now = options.now ?? Date.now;
    }

    carry(): ProjectorCarry {
        return {
            taskSummary: this.taskSummary,
            taskToolUseId: this.taskToolUseId,
            taskFailed: this.taskFailed,
            budgets: [...this.budgets],
            handedOver: [...this.handedOver],
            pendingMetadata: [...this.pendingMetadata],
            backgroundCalls: [...this.backgroundCalls],
            backgroundTasks: [...this.backgroundTasks],
            unplacedCalls: [...this.unplacedCalls],
            wokenRows: [...this.wokenRows],
            thinking: this.thinking === null ? null : { ...this.thinking, refs: [...this.thinking.refs] },
            stretch: this.stretch === null ? null : { ...this.stretch },
            costBeforeTurn: this.costBeforeTurn
        };
    }

    /* Goes on where `carry` was taken, in a projector that saw nothing yet. */
    takeUp(carry: ProjectorCarry): void {
        this.taskSummary = carry.taskSummary;
        this.taskToolUseId = carry.taskToolUseId;
        this.taskFailed = carry.taskFailed;
        carry.budgets.forEach(([id, budget]) => this.budgets.set(id, budget));
        carry.handedOver.forEach(([key, report]) => this.handedOver.set(key, report));
        carry.pendingMetadata.forEach(([id, metadata]) => this.pendingMetadata.set(id, metadata));
        carry.backgroundCalls.forEach((id) => this.backgroundCalls.add(id));
        carry.backgroundTasks.forEach(([id, source]) => this.backgroundTasks.set(id, source));
        carry.unplacedCalls.forEach((ref) => this.unplacedCalls.add(ref));
        carry.wokenRows.forEach(([ref, id]) => this.wokenRows.set(ref, id));
        this.thinking = carry.thinking === null ? null : { ...carry.thinking, refs: new Set(carry.thinking.refs) };
        this.stretch = carry.stretch;
        this.costBeforeTurn = carry.costBeforeTurn;
    }

    /* Forgets what it kept about items of a thread that was just emptied. */
    reset(): void {
        this.taskSummary = null;
        this.taskToolUseId = null;
        this.taskFailed = false;
        this.budgets.clear();
        this.handedOver.clear();
        this.pendingMetadata.clear();
        this.backgroundCalls.clear();
        this.backgroundTasks.clear();
        this.unplacedCalls.clear();
        this.thinking = null;
        this.stretch = null;
        this.costBeforeTurn = null;
    }

    project(generation: number, event: BackendEvent): ChatEvent[] {
        const events: ChatEvent[] = [];

        // The CLI talks outside a turn when it wakes the agent itself: a background task it launched
        // earlier settled. The work needs a turn of its own, or it lands in the thread unattached.
        if (this.thread.info.activeTurnId === null && startsAgentTurn(event) && !this.restatesCall(generation, event)) {
            this.openAgentTurn(events);
        }

        const info = this.thread.info;

        switch (event.type) {
            case 'session':
                events.push(
                    this.thread.patchInfo({
                        agentSessionId: event.agentSessionId ?? info.agentSessionId,
                        model: event.model ?? info.model,
                        slashCommands: event.slashCommands?.length ? event.slashCommands : info.slashCommands,
                        skills: event.skills?.length ? event.skills : info.skills,
                        ...(event.effectiveRuntimeMode === undefined ? {} : { effectiveRuntimeMode: event.effectiveRuntimeMode }),
                        ...(event.permissionMode === undefined ? {} : { permissionMode: event.permissionMode }),
                        running: true
                    })
                );

                break;
            case 'thinking.delta':
                this.appendThinking(generation, event.ref, event.text, false, events);

                break;
            case 'turn.wakeup': {
                const turn = info.activeTurnId === null ? undefined : this.thread.get(info.activeTurnId);

                if (turn?.kind === 'turn' && turn.origin === 'agent' && turn.wakeup !== true) {
                    events.push(this.thread.upsert({ ...turn, wakeup: true }));
                }

                break;
            }
            case 'permissions':
                events.push(this.thread.patchInfo({ permissionMode: event.permissionMode, effectiveRuntimeMode: event.effectiveRuntimeMode }));

                break;
            case 'workdir': {
                const workdir = event.path === info.cwd ? undefined : event.path;

                if (workdir !== info.workdir) {
                    events.push(this.thread.patchInfo({ workdir }));
                }

                break;
            }
            case 'thinking.done':
                this.appendThinking(generation, event.ref, event.text, true, events);

                break;
            case 'thinking.progress':
                this.countThinking(event.tokens, events);

                break;
            case 'thinking.ended':
                this.closeThinking(events);

                break;
            case 'text.delta':
                this.closeThinking(events);
                this.appendText(this.itemId(generation, event.ref), event.text, events, event.phase);

                break;
            case 'text.done': {
                if (event.parentRef) {
                    if (!this.insideNested(generation, event.parentRef)) {
                        this.appendSubagentText(generation, event.parentRef, event.ref, event.text, events);
                    }

                    break;
                }

                this.closeThinking(events);
                const id = this.itemId(generation, event.ref);
                const existing = this.thread.get(id);

                events.push(
                    this.thread.upsert({
                        id,
                        kind: 'assistant',
                        createdAt: existing?.createdAt ?? this.now(),
                        turnId: existing?.turnId ?? info.activeTurnId,
                        text: event.text,
                        ...(existing?.kind === 'assistant' ? { uiAnswers: existing.uiAnswers, uiQueries: existing.uiQueries } : {}),
                        ...(event.phase === undefined
                            ? existing?.kind === 'assistant' && existing.phase !== undefined
                                ? { phase: existing.phase }
                                : {}
                            : { phase: event.phase }),
                        streaming: false
                    })
                );

                break;
            }
            case 'text.final': {
                const item = this.thread.get(this.itemId(generation, event.ref));

                if (item?.kind === 'assistant' && item.phase === undefined) {
                    events.push(this.thread.upsert({ ...item, phase: 'final_answer' }));
                }

                break;
            }
            case 'tool.started':
                if (isAgentTool(event.name) && (event.parentRef === null || this.subagent(generation, event.parentRef) !== null)) {
                    if (event.parentRef === null) {
                        this.closeThinking(events);
                    }

                    this.startSubagent(generation, event, events);

                    break;
                }

                this.keepReport(generation, event);

                if (event.parentRef === null) {
                    this.closeThinking(events);
                } else if (this.insideNested(generation, event.parentRef)) {
                    break;
                }

                this.startTool(generation, event, events);

                break;
            case 'tool.progress':
                this.patchProgress(generation, event, events);

                break;
            case 'workflow.progress': {
                const tool = this.thread.get(this.itemId(generation, event.ref));

                if (tool?.kind === 'tool') {
                    const name = event.workflow.name ?? tool.workflow?.name ?? null;
                    // A late frame after the call settled must not wipe the end it noted.
                    const finishedAt = event.workflow.finishedAt ?? tool.workflow?.finishedAt;

                    events.push(
                        this.thread.upsert({
                            ...tool,
                            workflow: {
                                ...event.workflow,
                                name,
                                taskId: event.workflow.taskId ?? tool.workflow?.taskId,
                                lastProgressAt: this.now(),
                                ...(finishedAt === undefined ? {} : { finishedAt })
                            }
                        })
                    );
                }

                break;
            }
            case 'tool.output': {
                const delta = this.thread.appendText(this.itemId(generation, event.ref), event.text);

                if (delta) {
                    events.push(delta);
                }

                break;
            }
            case 'tool.done': {
                const target = this.thread.get(this.itemId(generation, event.ref));

                if (target?.kind === 'subagent') {
                    this.settleSubagent(target, event, events);

                    break;
                }

                if (target?.kind === 'tool' && target.name === 'Workflow' && event.state === 'done' && event.output?.startsWith(WORKFLOW_LAUNCHED)) {
                    // The call only launched the workflow; the row runs on past the turn until the workflow's task ends.
                    this.backgroundCalls.add(target.id);
                    const { outputRef: _earlier, ...launched } = target;
                    events.push(this.thread.upsert({ ...launched, output: event.output }));

                    break;
                }

                this.settleTool(generation, event, events);

                break;
            }
            case 'approval.requested':
                this.closeThinking(events);

                events.push(
                    this.thread.upsert({
                        id: `approval-${event.requestId}`,
                        kind: 'approval',
                        createdAt: this.now(),
                        turnId: info.activeTurnId,
                        requestId: event.requestId,
                        toolUseId: event.ref,
                        toolName: event.toolName,
                        input: event.input ?? {},
                        description: event.description,
                        ...(event.reason === undefined ? {} : { reason: event.reason }),
                        canAllowAlways: event.canAllowAlways,
                        ...(event.allowAlways ? { allowAlways: event.allowAlways } : {}),
                        decision: 'pending'
                    })
                );

                events.push(this.thread.setStatus('needs-you'));

                break;
            case 'question.requested':
                this.closeThinking(events);

                events.push(
                    this.thread.upsert({
                        id: `question-${event.requestId}`,
                        kind: 'question',
                        createdAt: this.now(),
                        turnId: info.activeTurnId,
                        requestId: event.requestId,
                        questions: event.questions,
                        async: event.async,
                        answers: null,
                        state: 'pending'
                    })
                );

                events.push(this.thread.setStatus('needs-you'));

                break;
            case 'request.withdrawn':
                this.withdraw(event.requestId, events);

                break;
            case 'task.started':
                // An agent that goes to work again has yet to say what comes of it. One that only moved to the background says so with `resumed` false.
                if (event.taskId && event.resumed !== false) {
                    this.handedOver.delete(event.taskId);
                }

                this.patchSubagentStart(generation, event, events);

                break;
            case 'task.progress':
                this.patchSubagentProgress(generation, event, events);

                break;
            case 'task.model':
                this.patchSubagentModel(generation, event, events);

                break;
            case 'task.done': {
                if (event.ref !== null) {
                    this.pendingMetadata.delete(this.itemId(generation, event.ref));
                }

                // Keep one summary line for the next turn's header; the tool row already has the result. A nested
                // agent reports to the agent that opened it, so it only names that turn when no row of the thread's own does.
                const row = this.taskSubagent(generation, event.ref, event.taskId);
                const nested = row?.parentToolUseId !== undefined || (event.ref !== null && this.unplacedCalls.has(event.ref));

                if (event.ref !== null) {
                    this.unplacedCalls.delete(event.ref);
                }

                // An agent that left no word still has a name, so the turn it wakes says what it was about.
                const report = this.reportOf(row, event);
                const line = report === '' ? (row?.description ?? '') : summaryLine(report);
                const failed = row !== null && !event.ok && event.stopped !== true;

                if (line !== '' && (!nested || this.taskSummary === null)) {
                    this.taskSummary = failed ? row.description : line;
                    this.taskFailed = failed;
                }

                if (row && (!nested || this.taskToolUseId === null)) {
                    this.taskToolUseId = row.toolUseId;
                }

                this.settleBackgroundSubagent(row, event, report, events);
                this.settleOtherRuns(row, event, report, events);

                if (row !== null) {
                    this.handedOver.delete(agentKey(row));
                }

                this.settleLaunchedCall(generation, event, events);

                break;
            }
            case 'background.started':
                this.startBackground(generation, event, events);

                break;
            case 'background.ended': {
                const background = info.background ?? [];

                if (background.some((task) => task.id === event.taskId)) {
                    events.push(this.thread.patchInfo({ background: background.filter((task) => task.id !== event.taskId) }));
                }

                break;
            }
            case 'usage': {
                const { contextPending, ...usage } = info.usage;
                const contextTokens = event.contextTokens ?? usage.contextTokens;
                // Only a real count ends the wait a compaction without a size left; a turn that reports 0 has counted nothing.
                const pending = contextPending === true && !(event.contextTokens !== undefined && event.contextTokens > 0);

                // A cost without a context is the result of a turn the CLI ran beside this one, which this one does not pay for.
                if (event.costUsd !== undefined && event.contextTokens !== undefined && info.activeTurnId !== null) {
                    this.costBeforeTurn ??= usage.costUsd;
                }

                const next = {
                    ...usage,
                    ...(pending ? { contextPending: true as const } : {}),
                    contextTokens,
                    contextWindow: event.contextWindow ?? usage.contextWindow,
                    costUsd: Math.max(usage.costUsd, event.costUsd ?? 0),
                    // The estimate reads the whole thread, so only a new count of tokens is worth it.
                    ...(contextTokens === usage.contextTokens
                        ? {}
                        : { breakdown: contextTokens > 0 ? estimateContextBreakdown(this.thread.list(), contextTokens) : undefined }),
                    ...(event.cacheTtlMs === undefined || event.cacheExpiresAt === undefined
                        ? {}
                        : { cacheTtlMs: event.cacheTtlMs, cacheExpiresAt: event.cacheExpiresAt })
                };

                if (event.cacheCleared) {
                    delete next.cacheTtlMs;
                    delete next.cacheExpiresAt;
                }

                if (
                    next.contextTokens !== usage.contextTokens ||
                    next.contextWindow !== usage.contextWindow ||
                    next.costUsd !== usage.costUsd ||
                    next.cacheTtlMs !== usage.cacheTtlMs ||
                    next.cacheExpiresAt !== usage.cacheExpiresAt ||
                    pending !== (contextPending === true)
                ) {
                    events.push(this.thread.patchInfo({ usage: next }));
                }

                break;
            }
            case 'compaction': {
                const { contextPending: _pending, breakdown: _breakdown, ...usage } = info.usage;

                events.push(
                    this.thread.upsert({
                        id: `compaction-${this.now()}`,
                        kind: 'compaction',
                        createdAt: this.now(),
                        turnId: info.activeTurnId,
                        // A CLI that reports no size before the fold still has the tokens the last request carried.
                        preTokens: event.preTokens ?? (usage.contextTokens > 0 ? usage.contextTokens : null),
                        ...(event.postTokens === undefined ? {} : { postTokens: event.postTokens })
                    })
                );

                // After the marker, so the estimate counts only what follows the fold. Without a size the old one would read as if nothing was folded.
                events.push(
                    this.thread.patchInfo({
                        usage:
                            event.postTokens === undefined
                                ? { ...usage, contextTokens: 0, contextPending: true }
                                : { ...usage, contextTokens: event.postTokens, breakdown: estimateContextBreakdown(this.thread.list(), event.postTokens) }
                    })
                );

                break;
            }
            case 'model':
                events.push(this.thread.patchInfo({ model: event.model }));

                break;
            case 'goal': {
                const goal = event.goal ?? undefined;

                if (JSON.stringify(goal) !== JSON.stringify(info.goal)) {
                    events.push(this.thread.patchInfo({ goal }));
                }

                break;
            }
            case 'note':
                events.push(
                    this.note(event.level, event.text, {
                        ...(event.limit === undefined ? {} : { limit: event.limit }),
                        ...(event.parentRef === undefined ? {} : { parentToolUseId: event.parentRef })
                    })
                );

                break;
            case 'mcp.unavailable':
                this.noteMcpServers(generation, event.servers, events);

                break;
            case 'turn.done':
                if (event.state === 'error' && event.signIn === true) {
                    events.push(this.signInNote(event.error));
                } else if (event.error) {
                    events.push(this.note('error', event.error, event.limit === undefined || event.otherError === true ? {} : { limit: event.limit }));
                }

                this.finishTurn(event.state, event.costUsd, events, event.native, event.limit);

                break;
            case 'failed':
                events.push(this.note('error', event.message));
                this.settleOpenItems(events, !event.processAlive, true);
                this.closeTurn('error', 0, events);
                events.push(this.thread.patchInfo({ status: 'error', activeTurnId: null, ...this.failureOf('error') }));

                break;
            case 'exit':
                this.pendingMetadata.clear();
                events.push(this.thread.patchInfo({ effectiveRuntimeMode: undefined, permissionMode: undefined }));
                this.finishProcess(event.exitCode, event.stderr ?? null, event.signal ?? null, events);

                break;
        }

        return events;
    }

    /* A turn nobody asked for: no message of the person in front of it, the task's summary as its label. */
    private openAgentTurn(events: ChatEvent[]): void {
        const now = this.now();
        const turnId = `turn-${now}-${Math.random().toString(36).slice(2, 8)}`;
        const label = this.taskSummary;
        const taskToolUseId = this.taskToolUseId;
        const taskFailed = this.taskFailed;
        this.taskSummary = null;
        this.taskToolUseId = null;
        this.taskFailed = false;

        // No `selection`: the process that woke may still run on an older pick than the chat's.
        events.push(
            this.thread.upsert({
                id: turnId,
                kind: 'turn',
                createdAt: now,
                turnId,
                state: 'running',
                origin: 'agent',
                ...(label ? { label } : {}),
                ...(taskToolUseId ? { taskToolUseId } : {}),
                ...(taskFailed ? { taskFailed } : {}),
                endedAt: null,
                costUsd: 0
            })
        );

        events.push(this.thread.patchInfo({ status: this.thread.statusFor(turnId), activeTurnId: turnId }));
    }

    /*
     * Whatever was open when the turn or the process ended: nobody is going to answer it now. A
     * background subagent stays open with the calls it makes, since it outlives its turn on purpose;
     * only a process that is gone takes it down too. A request stays open as well: the CLI takes one
     * of its own turn back itself, and one of work running beside the turn waits until a person stops
     * the turn.
     */
    private settleOpenItems(events: ChatEvent[], processGone = false, dropRequests = processGone): void {
        this.thinking = null;
        this.stretch = null;

        if (processGone) {
            this.handedOver.clear();
        }

        for (const item of this.thread.list()) {
            if (item.kind === 'assistant' && item.streaming) {
                events.push(this.thread.upsert({ ...item, streaming: false }));
            } else if (item.kind === 'thinking' && item.streaming) {
                events.push(this.thread.upsert({ ...item, streaming: false, endedAt: this.now(), stopped: true }));
            } else if (item.kind === 'approval' && item.decision === 'pending' && dropRequests) {
                events.push(this.thread.upsert({ ...item, decision: 'cancelled' }));
            } else if (item.kind === 'question' && item.state === 'pending' && dropRequests) {
                events.push(this.thread.upsert({ ...item, state: 'cancelled' }));
            } else if (item.kind === 'tool' && item.state === 'running' && (processGone || !this.callOutlivesTurn(item))) {
                events.push(this.thread.upsert(this.ended({ ...item, state: 'error', stopped: true })));
            } else if (item.kind === 'subagent' && item.status === 'running' && (processGone || !this.outlivesTurn(item))) {
                events.push(this.thread.upsert({ ...item, status: 'failed', stopped: true, finishedAt: this.now() }));
            }
        }
    }

    /* A background agent, or one working for an agent that still does, since the turn ending does not end its parent either. */
    private outlivesTurn(item: ChatSubagentItem): boolean {
        return item.background || this.parentOutlivesTurn(item.parentToolUseId);
    }

    private callOutlivesTurn(call: ChatToolItem): boolean {
        return this.backgroundCalls.has(call.id) || this.parentOutlivesTurn(call.parentToolUseId);
    }

    private parentOutlivesTurn(parentRef: string | null | undefined): boolean {
        const parent = parentRef ? this.thread.find('subagent', (candidate) => candidate.toolUseId === parentRef) : undefined;

        return parent?.status === 'running' && this.outlivesTurn(parent);
    }

    /* A call the thread already has a row for, told again after its turn ended (a snapshot Codex sends late), is no new work. */
    private restatesCall(generation: number, event: BackendEvent): boolean {
        return event.type === 'tool.started' && this.thread.get(this.itemId(generation, event.ref)) !== undefined;
    }

    /* Where a background task this session started reads its output from; null for one it never started. */
    backgroundTask(taskId: string): BackgroundTaskSource | null {
        return this.backgroundTasks.get(taskId) ?? null;
    }

    /* The item a ref of that generation names, without a walk through the thread. */
    itemOf(generation: number, ref: string): ChatItem | undefined {
        return this.thread.get(this.itemId(generation, ref));
    }

    private itemId(generation: number, ref: string): string {
        return `${generation}:${ref}`;
    }

    /*
     * One thinking item per stretch: consecutive blocks (Claude's thinking blocks, Codex's reasoning
     * parts) land in the same item, separated by a blank line, and the first real content of the turn
     * closes it. A `.done` for a ref that already streamed adds nothing; it is what a replayed item
     * carries for a client that missed the deltas.
     */
    private appendThinking(generation: number, ref: string, text: string, done: boolean, events: ChatEvent[]): void {
        const key = this.itemId(generation, ref);
        const open = this.thinking;

        if (open?.refs.has(key) && done) {
            return;
        }

        const { startedAt } = this.openStretch();

        if (!open && text.trim() === '') {
            return;
        }

        if (!open) {
            const id = `${key}:think`;
            this.thinking = { id, refs: new Set([key]), last: key };

            events.push(
                this.thread.upsert({ id, kind: 'thinking', createdAt: startedAt, turnId: this.thread.info.activeTurnId, text, streaming: true, endedAt: null })
            );

            return;
        }

        const separator = open.last !== null && open.last !== key ? '\n\n' : '';
        open.refs.add(key);
        open.last = key;
        const delta = this.thread.appendText(open.id, `${separator}${text}`);

        if (delta) {
            events.push(delta);
        }
    }

    private openStretch(): { startedAt: number; tokens: number; saidAt: number | null } {
        this.stretch ??= { startedAt: this.now(), tokens: 0, saidAt: null };

        return this.stretch;
    }

    private countThinking(tokens: number, events: ChatEvent[]): void {
        const stretch = this.openStretch();
        const now = this.now();
        stretch.tokens += tokens;

        if (stretch.saidAt !== null && now - stretch.saidAt < THINKING_COUNT_MS) {
            return;
        }

        stretch.saidAt = now;
        events.push(this.thread.setThinking({ tokens: stretch.tokens }));
    }

    /* Ends the stretch: the row stops shimmering and starts saying how long it took. */
    private closeThinking(events: ChatEvent[]): void {
        const open = this.thinking;
        this.thinking = null;
        this.stretch = null;

        if (this.thread.info.thinking !== undefined) {
            events.push(this.thread.setThinking(undefined));
        }

        const item = open ? this.thread.get(open.id) : undefined;

        if (item?.kind === 'thinking' && item.streaming) {
            events.push(this.thread.upsert({ ...item, streaming: false, endedAt: this.now() }));
        }
    }

    private appendText(id: string, text: string, events: ChatEvent[], phase?: string): void {
        const existing = this.thread.get(id);

        if (!existing) {
            events.push(
                this.thread.upsert({
                    id,
                    kind: 'assistant',
                    createdAt: this.now(),
                    turnId: this.thread.info.activeTurnId,
                    text,
                    ...(phase === undefined ? {} : { phase }),
                    streaming: true
                })
            );

            return;
        }

        const delta = text === '' ? null : this.thread.appendText(id, text);

        if (delta) {
            events.push(delta);
        }
    }

    private startTool(generation: number, event: Extract<BackendEvent, { type: 'tool.started' }>, events: ChatEvent[]): void {
        const id = this.itemId(generation, event.ref);
        const existing = this.thread.get(id);
        const previous = existing?.kind === 'tool' ? existing : undefined;
        const parent = event.parentRef === null ? null : this.subagent(generation, event.parentRef);

        if (parent && !existing && !this.takeChildSlot(parent, 0, events)) {
            return;
        }

        const item: ChatToolItem = {
            id,
            kind: 'tool',
            createdAt: existing?.createdAt ?? this.now(),
            turnId: existing?.turnId ?? parent?.turnId ?? this.thread.info.activeTurnId,
            toolUseId: event.ref,
            name: event.name,
            input: event.input ?? {},
            output: previous?.output ?? null,
            state: previous?.state ?? 'running',
            parentToolUseId: event.parentRef
        };

        if (previous?.progress) {
            item.progress = previous.progress;
        }

        if (previous?.outputRef) {
            item.outputRef = previous.outputRef;
        }

        if (previous?.stopped) {
            item.stopped = previous.stopped;
        }

        if (previous?.outcomeUnknown) {
            item.outcomeUnknown = previous.outcomeUnknown;
        }

        const changes = event.changes ?? previous?.changes;

        if (changes) {
            item.changes = changes;
        }

        events.push(this.thread.upsert(item));
    }

    private settleTool(generation: number, event: Extract<BackendEvent, { type: 'tool.done' }>, events: ChatEvent[]): void {
        const tool = this.thread.get(this.itemId(generation, event.ref));

        if (tool?.kind !== 'tool') {
            return;
        }

        this.backgroundCalls.delete(tool.id);

        if (tool.parentToolUseId !== null) {
            const parent = this.subagent(generation, tool.parentToolUseId);

            if (parent) {
                this.budgetFor(parent).textBytes += (event.output ?? '').length;
            }
        }

        const settled: ChatToolItem = { ...tool, output: event.output ?? tool.output, state: event.state };
        delete settled.progress;

        // Only this answer says whether the call was cut off, also for one that was marked so before it answered.
        if (event.stopped) {
            settled.stopped = true;
        } else {
            delete settled.stopped;
        }

        if (event.outcomeUnknown) {
            settled.outcomeUnknown = true;
        } else {
            delete settled.outcomeUnknown;
        }

        // A stored whole of an earlier output would answer for this one.
        if (event.output != null) {
            delete settled.outputRef;
        }

        if (event.changes) {
            settled.changes = event.changes;
        }

        events.push(this.thread.upsert(this.ended(settled)));
    }

    private patchProgress(generation: number, event: Extract<BackendEvent, { type: 'tool.progress' }>, events: ChatEvent[]): void {
        const tool = this.thread.get(this.itemId(generation, event.ref));

        if (tool?.kind !== 'tool' || tool.state !== 'running') {
            return;
        }

        // A null field means the CLI said nothing about it this time, so what it said before stands.
        const progress: ChatToolProgress = {
            startedAt: event.startedAt ?? tool.progress?.startedAt ?? null,
            description: event.description ?? tool.progress?.description ?? null,
            output: tool.progress?.output ?? null
        };

        const patched = this.thread.upsert({ ...tool, progress });

        // The event would carry the whole script and every agent, for a line the workflow's own row does not show.
        if (tool.workflow === undefined) {
            events.push(patched);
        }
    }

    private subagent(generation: number, ref: string): ChatSubagentItem | null {
        const id = this.itemId(generation, ref);
        const item = this.thread.get(id) ?? this.thread.get(this.wokenRows.get(id) ?? '');

        return item?.kind === 'subagent' ? item : null;
    }

    /*
     * The row a task frame is about. A message that wakes a settled agent again names the call that
     * sent it (SendMessage), so only the agent's own id still leads to the row it already has.
     */
    private taskSubagent(generation: number, ref: string | null, taskId: string | null | undefined): ChatSubagentItem | null {
        const byRef = ref === null ? null : this.subagent(generation, ref);

        if (byRef || !taskId) {
            return byRef;
        }

        return this.thread.list().findLast((item): item is ChatSubagentItem => item.kind === 'subagent' && item.native?.agentId === taskId) ?? null;
    }

    /*
     * Whether a frame belongs to an agent a subagent opened. Its work stays out of the thread, however
     * much the CLI forwards: the row says it runs and how it ended, its own conversation says the rest.
     */
    private insideNested(generation: number, parentRef: string): boolean {
        return this.subagent(generation, parentRef)?.parentToolUseId !== undefined;
    }

    private budgetFor(parent: ChatSubagentItem): { items: number; textBytes: number } {
        const budget = this.budgets.get(parent.id) ?? { items: 0, textBytes: 0 };
        this.budgets.set(parent.id, budget);

        return budget;
    }

    /*
     * Whether a subagent may keep one more piece of its work in the thread. Past the cap the row says
     * so and stops collecting; a research agent can make hundreds of calls and the thread is a file.
     */
    private takeChildSlot(parent: ChatSubagentItem, textBytes: number, events: ChatEvent[]): boolean {
        const budget = this.budgetFor(parent);

        if (budget.items >= MAX_SUBAGENT_ITEMS || budget.textBytes >= MAX_SUBAGENT_TEXT) {
            if (!parent.itemsTruncated) {
                events.push(this.thread.upsert({ ...parent, itemsTruncated: true }));
            }

            return false;
        }

        budget.items += 1;
        budget.textBytes += textBytes;

        return true;
    }

    /*
     * A delegation: the row that carries the agent's own work and the report it ends with. One a subagent
     * opened hangs under that agent's row, in the turn its parent works in.
     */
    private startSubagent(generation: number, event: Extract<BackendEvent, { type: 'tool.started' }>, events: ChatEvent[]): void {
        const id = this.itemId(generation, event.ref);
        const previous = this.subagent(generation, event.ref);
        const parent = event.parentRef === null ? null : this.subagent(generation, event.parentRef);
        const input = isRecord(event.input) ? event.input : {};
        const now = this.now();
        const parentToolUseId = previous?.parentToolUseId ?? parent?.toolUseId;
        const metadata = this.pendingMetadata.get(id);
        const model = metadata?.model ?? previous?.model ?? (str(input.model) || undefined);
        this.pendingMetadata.delete(id);
        this.unplacedCalls.delete(event.ref);

        const item: ChatSubagentItem = {
            id,
            kind: 'subagent',
            createdAt: previous?.createdAt ?? now,
            turnId: previous?.turnId ?? parent?.turnId ?? this.thread.info.activeTurnId,
            toolUseId: event.ref,
            description: previous?.description || str(input.description) || '',
            subagentType: previous?.subagentType ?? str(input.subagent_type),
            ...(model === undefined ? {} : { model }),
            prompt: previous?.prompt ?? str(input.prompt),
            background: previous?.background ?? input.run_in_background === true,
            status: previous?.status ?? 'running',
            ...(previous?.stopped ? { stopped: true } : {}),
            startedAt: previous?.startedAt ?? now,
            finishedAt: previous?.finishedAt ?? null,
            summary: previous?.summary ?? null,
            result: previous?.result ?? null,
            usage: previous?.usage ?? null,
            lastTool: previous?.lastTool ?? null,
            itemsTruncated: previous?.itemsTruncated ?? false,
            ...(previous?.outputFile ? { outputFile: previous.outputFile } : {}),
            ...(previous?.native ? { native: previous.native } : {}),
            ...(parentToolUseId === undefined ? {} : { parentToolUseId })
        };

        events.push(this.thread.upsert(item));

        if (metadata?.start) {
            this.patchSubagentStart(generation, metadata.start, events);
        }
    }

    /* What the CLI itself says about the delegation: which agent it is, and whether it blocks the turn. */
    private patchSubagentStart(generation: number, event: Extract<BackendEvent, { type: 'task.started' }>, events: ChatEvent[]): void {
        const id = this.itemId(generation, event.ref);
        // An agent no call opened goes by its own id, under which an earlier process may have left its row.
        const existing = this.thread.get(id) ?? (event.ref === event.taskId ? this.taskSubagent(generation, event.ref, event.taskId) : null);

        // An agent a subagent opened, whose call the stream never showed, has no row to hang under.
        if (!existing && (event.depth ?? 1) > 1) {
            this.unplacedCalls.add(event.ref);
            this.deferMetadata(generation, event.ref, { start: event });

            return;
        }

        if (!existing) {
            this.startSubagent(generation, { type: 'tool.started', ref: event.ref, name: 'Agent', input: {}, parentRef: null }, events);
        }

        const item = this.taskSubagent(generation, event.ref, event.taskId);

        if (!item) {
            return;
        }

        // A settled agent that starts again under another call was woken by a message, and works on in the background.
        const resumed = event.resumed === true || (item.status !== 'running' && item.id !== id);
        const ownCall = this.itemId(generation, item.toolUseId);

        if (resumed && item.id !== ownCall) {
            this.wokenRows.set(ownCall, item.id);
        }

        events.push(
            this.thread.upsert({
                ...item,
                description: item.description || event.description || '',
                subagentType: item.subagentType ?? event.subagentType,
                prompt: item.prompt ?? event.prompt,
                background: event.background,
                ...(resumed ? { status: 'running', stopped: undefined, startedAt: this.now(), finishedAt: null } : {}),
                ...(event.taskId || event.threadId
                    ? {
                          native: {
                              ...item.native,
                              ...(event.taskId ? { agentId: event.taskId } : {}),
                              ...(event.threadId ? { threadId: event.threadId } : {})
                          }
                      }
                    : {})
            })
        );
    }

    private deferMetadata(generation: number, ref: string, metadata: { model?: string; start?: Extract<BackendEvent, { type: 'task.started' }> }): void {
        const id = this.itemId(generation, ref);
        this.pendingMetadata.set(id, { ...this.pendingMetadata.get(id), ...metadata });

        // Only unplaced snapshots are bounded; established child identities stay with their rows.
        if (this.pendingMetadata.size > 512) {
            this.pendingMetadata.delete(this.pendingMetadata.keys().next().value!);
        }
    }

    private patchSubagentModel(generation: number, event: Extract<BackendEvent, { type: 'task.model' }>, events: ChatEvent[]): void {
        const item = this.subagent(generation, event.ref);

        if (!item) {
            this.deferMetadata(generation, event.ref, { model: event.model });

            return;
        }

        if (item.model !== event.model) {
            events.push(this.thread.upsert({ ...item, model: event.model }));
        }
    }

    private patchSubagentProgress(generation: number, event: Extract<BackendEvent, { type: 'task.progress' }>, events: ChatEvent[]): void {
        const item = this.taskSubagent(generation, event.ref, event.taskId);

        if (!item || item.status !== 'running') {
            return;
        }

        events.push(
            this.thread.upsert({
                ...item,
                summary: event.summary ?? item.summary,
                lastTool: event.lastTool ?? item.lastTool,
                usage: event.usage ?? item.usage
            })
        );
    }

    /* Text a subagent wrote: part of its row, and the candidate for the report it ends with. */
    private appendSubagentText(generation: number, parentRef: string, ref: string, text: string, events: ChatEvent[]): void {
        const parent = this.subagent(generation, parentRef);

        if (!parent) {
            return;
        }

        const id = this.itemId(generation, ref);
        const existing = this.thread.get(id);

        if (existing || this.takeChildSlot(parent, text.length, events)) {
            events.push(
                this.thread.upsert({
                    id,
                    kind: 'assistant',
                    createdAt: existing?.createdAt ?? this.now(),
                    turnId: parent.turnId,
                    text,
                    streaming: false,
                    parentToolUseId: parentRef
                })
            );
        }

        // Past the cap as well, or an early remark would stand as the report.
        const open = this.subagent(generation, parentRef);

        if (open && text.trim() !== '') {
            events.push(this.thread.upsert({ ...open, result: text }));
        }
    }

    /* The Agent call answered: a foreground agent is done, a background one has only been launched. */
    private settleSubagent(item: ChatSubagentItem, event: Extract<BackendEvent, { type: 'tool.done' }>, events: ChatEvent[]): void {
        const output = event.output ?? '';

        if (output.startsWith(LAUNCH_PLACEHOLDER)) {
            const outputFile = /output_file: *(\S.*)/.exec(output)?.[1];
            events.push(this.thread.upsert({ ...item, background: true, ...(outputFile ? { outputFile } : {}) }));

            return;
        }

        const report = stripAgentFooter(output);

        events.push(
            this.thread.upsert({
                ...item,
                status: event.state === 'error' ? 'failed' : 'done',
                ...(event.stopped ? { stopped: true } : {}),
                finishedAt: this.now(),
                result: report.text ?? item.result,
                usage: report.usage ?? item.usage
            })
        );
    }

    /* Keeps the report of a `SubagentHandback` call, also where the thread draws no more of what its agent does. */
    private keepReport(generation: number, event: Extract<BackendEvent, { type: 'tool.started' }>): void {
        const agent = event.name === 'SubagentHandback' && event.parentRef !== null ? this.subagent(generation, event.parentRef) : null;
        const message = isRecord(event.input) ? event.input.message : undefined;

        if (agent !== null && typeof message === 'string') {
            this.handedOver.set(agentKey(agent), message.trim());
        }
    }

    /* What a task that ended has to say: the summary it came with, or else the report its agent handed over in a call of its own. */
    private reportOf(row: ChatSubagentItem | null, event: Extract<BackendEvent, { type: 'task.done' }>): string {
        const summary = event.summary?.trim() ?? '';

        return summary === '' && row !== null ? (this.handedOver.get(agentKey(row)) ?? '') : summary;
    }

    /* The notification a background agent settles with; its report is the last text it wrote. */
    private settleBackgroundSubagent(
        item: ChatSubagentItem | null,
        event: Extract<BackendEvent, { type: 'task.done' }>,
        full: string,
        events: ChatEvent[]
    ): void {
        if (!item) {
            return;
        }

        this.settleCallsOf(item, events);
        const line = full === '' ? null : summaryLine(full);
        // The row says in one line what the agent did. When the CLI put its whole report in the
        // summary, that report is the best one this row will ever get: it goes behind the fold.
        // One it handed over in a call beats its last text, which then only points at that.
        const handedOver = full !== '' && !event.summary?.trim();
        const result = handedOver ? full : (item.result ?? (line !== null && full !== line ? full : null));

        // A resumed agent notifies more than once; one that already settled only learns what came of it.
        if (item.status !== 'running') {
            events.push(this.thread.upsert({ ...item, summary: line ?? item.summary, result }));

            return;
        }

        events.push(
            this.thread.upsert({
                ...item,
                status: event.ok ? 'done' : 'failed',
                ...(event.stopped ? { stopped: true } : {}),
                finishedAt: this.now(),
                summary: line ?? item.summary,
                result,
                usage: event.usage ?? item.usage,
                ...(event.outputFile ? { outputFile: event.outputFile } : {})
            })
        );
    }

    /* The calls a background agent that ended, as one that was stopped, left open; the end of a turn passed them by. */
    private settleCallsOf(agent: ChatSubagentItem, events: ChatEvent[]): void {
        for (const item of this.thread.list()) {
            if (item.kind === 'tool' && item.state === 'running' && item.parentToolUseId === agent.toolUseId && !this.backgroundCalls.has(item.id)) {
                events.push(this.thread.upsert(this.ended({ ...item, state: 'error', stopped: true })));
            }
        }
    }

    /*
     * A message that wakes an agent whose row still runs, as one waiting on an agent of its own, opens a
     * second row, and the CLI names only that one when the agent ends. The end is the agent's, so every row of it settles.
     */
    private settleOtherRuns(row: ChatSubagentItem | null, event: Extract<BackendEvent, { type: 'task.done' }>, report: string, events: ChatEvent[]): void {
        const agentId = event.taskId ?? row?.native?.agentId;

        if (!agentId) {
            return;
        }

        const others = this.thread
            .list()
            .filter(
                (item): item is ChatSubagentItem =>
                    item.kind === 'subagent' && item.id !== row?.id && item.status === 'running' && item.native?.agentId === agentId
            );

        for (const other of others) {
            this.settleBackgroundSubagent(other, event, report, events);
        }
    }

    /* A call whose work ran on past its own answer, such as a workflow, settled by the task it ran as. */
    private settleLaunchedCall(generation: number, event: Extract<BackendEvent, { type: 'task.done' }>, events: ChatEvent[]): void {
        const call = event.ref === null ? undefined : this.thread.get(this.itemId(generation, event.ref));

        if (call?.kind !== 'tool' || call.state !== 'running' || !this.backgroundCalls.has(call.id)) {
            return;
        }

        this.backgroundCalls.delete(call.id);
        const summary = event.summary?.trim() ?? '';
        const output = summary === '' ? call.output : [call.output, summary].filter((part) => part !== null && part !== '').join('\n\n');
        const settled: ChatToolItem = { ...call, output, state: event.ok ? 'done' : 'error' };
        delete settled.progress;
        events.push(this.thread.upsert(this.ended(settled)));
    }

    /* A settling Workflow call notes when, since a tool item has no end of its own to tell a finished workflow's age by. */
    private ended(tool: ChatToolItem): ChatToolItem {
        return tool.workflow === undefined ? tool : { ...tool, workflow: { ...tool.workflow, finishedAt: this.now() } };
    }

    /* A shell or a monitor, told apart by the call that started it when the CLI's frame does not say. */
    private startBackground(generation: number, event: Extract<BackendEvent, { type: 'background.started' }>, events: ChatEvent[]): void {
        const background = this.thread.info.background ?? [];

        if (background.some((task) => task.id === event.taskId)) {
            return;
        }

        const call = event.ref === null ? undefined : this.thread.get(this.itemId(generation, event.ref));
        const tool = call?.kind === 'tool' ? call : null;

        if (tool !== null) {
            this.backgroundCalls.add(tool.id);
        }

        this.backgroundTasks.set(event.taskId, { itemId: tool?.id ?? null, outputInRow: event.outputInRow === true && tool !== null });

        const input = tool && isRecord(tool.input) ? tool.input : {};

        const task: ChatBackgroundTask = {
            id: event.taskId,
            kind: event.monitor || event.ref === null || tool?.name === 'Monitor' ? 'monitor' : 'shell',
            description: event.description ?? str(input.description) ?? '',
            command: str(input.command),
            startedAt: this.now()
        };

        events.push(this.thread.patchInfo({ background: [...background, task] }));
    }

    private withdraw(requestId: string, events: ChatEvent[]): void {
        const approval = this.thread.get(`approval-${requestId}`);

        if (approval?.kind === 'approval' && approval.decision === 'pending') {
            events.push(this.thread.upsert({ ...approval, decision: 'cancelled' }));
            events.push(refreshStatus(this.thread));
        }

        const question = this.thread.get(`question-${requestId}`);

        if (question?.kind === 'question' && question.state === 'pending') {
            events.push(this.thread.upsert({ ...question, state: 'cancelled' }));
            events.push(refreshStatus(this.thread));
        }
    }

    private finishTurn(
        state: 'done' | 'aborted' | 'error',
        costUsd: number,
        events: ChatEvent[],
        native: { turnId?: string; lastUuid?: string } | undefined,
        limit: ChatTurnLimit | undefined
    ): void {
        // A turn that ended on its own finished its thought; every other end leaves the thought cut off.
        if (state === 'done') {
            this.closeThinking(events);
        }

        this.settleOpenItems(events, false, state === 'aborted');
        this.closeTurn(state, costUsd, events, native, limit);
        const { usage, activeTurnId } = this.thread.info;

        events.push(
            this.thread.patchInfo({
                status: this.thread.statusFor(null),
                activeTurnId: null,
                usage: { ...usage, costUsd: costUsd || usage.costUsd, turns: usage.turns + 1 },
                // A result outside a turn (a background subagent that failed) says nothing about the limit the last turn stopped on.
                ...(activeTurnId === null ? {} : { limit: state === 'error' ? limit : undefined }),
                ...this.failureOf(state, limit)
            })
        );
    }

    private finishProcess(exitCode: number | null, stderr: string | null, signal: string | null, events: ChatEvent[]): void {
        this.settleOpenItems(events, true);
        // Waiting on a person between turns is not a turn the process took down with it.
        const { status, activeTurnId } = this.thread.info;
        const busy = status === 'running' || (status === 'needs-you' && activeTurnId !== null);

        if (busy || (exitCode !== null && exitCode !== 0)) {
            const reason = exitReason(this.providerName, exitCode, signal);
            // A note shows its first line and folds the rest open as markdown.
            events.push(this.note('error', stderr === null ? reason : `${reason}\n\n${fenced(stderr)}`));
        }

        this.closeTurn(busy ? 'error' : 'done', 0, events);

        // Whatever ran beside the turns went with the process.
        events.push(
            this.thread.patchInfo({
                running: false,
                status: busy ? 'error' : 'idle',
                activeTurnId: null,
                ...this.failureOf(busy ? 'error' : 'done'),
                ...(this.thread.info.background?.length ? { background: [] } : {})
            })
        );
    }

    private closeTurn(
        state: 'done' | 'aborted' | 'error',
        costUsd: number,
        events: ChatEvent[],
        native?: { turnId?: string; lastUuid?: string },
        limit?: ChatTurnLimit
    ): void {
        const turnId = this.thread.info.activeTurnId;
        const turn = turnId ? this.thread.get(turnId) : undefined;
        const costBefore = this.costBeforeTurn ?? this.thread.info.usage.costUsd;
        this.costBeforeTurn = null;

        if (turn?.kind !== 'turn') {
            return;
        }

        // The CLI reports what the whole chat cost so far; the turn keeps what it added.
        events.push(
            this.thread.upsert({
                ...turn,
                state,
                endedAt: this.now(),
                costUsd: Math.max(0, costUsd - costBefore),
                ...(native === undefined ? {} : { native }),
                ...(limit === undefined || state !== 'error' ? {} : { limit })
            })
        );
    }

    /* What the chat says about the turn `closeTurn` just settled; nothing when the error came outside a turn. */
    private failureOf(state: 'done' | 'aborted' | 'error', limit?: ChatTurnLimit): Pick<ChatInfo, 'failure'> {
        const turnId = this.thread.info.activeTurnId;
        const turn = turnId === null ? undefined : this.thread.get(turnId);

        return state === 'error' && turn?.kind === 'turn' ? { failure: { at: turn.endedAt ?? this.now(), kind: limit?.kind ?? 'error' } } : {};
    }

    /* One note per process, which names more servers as they fail, and leaves out those an earlier process already named. */
    private noteMcpServers(generation: number, servers: readonly UnavailableMcpServer[], events: ChatEvent[]): void {
        const id = this.itemId(generation, 'mcp');
        const said = new Set(this.thread.list().flatMap((item) => (item.kind === 'note' && item.id !== id ? (item.mcpServers ?? []) : [])));
        const unsaid = servers.filter((server) => !said.has(server.name));
        const written = this.thread.get(id);

        if (unsaid.length === 0) {
            // They all connected after all, so the warning no longer holds and folds away with its turn.
            if (written?.kind === 'note') {
                events.push(this.thread.upsert({ ...written, mcpServers: [] }));
            }

            return;
        }

        const extra = { id, mcpServers: unsaid.map((server) => server.name) };

        events.push(
            written?.kind === 'note'
                ? this.thread.upsert({ ...written, ...extra, text: mcpServersNote(unsaid) })
                : this.note('warning', mcpServersNote(unsaid), extra)
        );
    }

    /* A note shows its first line and folds the rest open, so what the API said stays within reach. */
    private signInNote(error = 'The API refused the login of the CLI.'): ChatEvent {
        const account = this.account();

        return account === null
            ? this.note('error', error)
            : this.note('error', `The login of ${account.label} no longer works. Log in again, then send your message again.\n\n${error}`, {
                  signIn: { account: account.id }
              });
    }

    private note(
        level: 'info' | 'warning' | 'error',
        text: string,
        extra: Partial<Pick<ChatNoteItem, 'id' | 'signIn' | 'mcpServers' | 'limit' | 'parentToolUseId'>> = {}
    ): ChatEvent {
        const item: ChatItem = {
            id: `note-${this.now()}-${Math.random().toString(36).slice(2, 8)}`,
            kind: 'note',
            createdAt: this.now(),
            turnId: this.thread.info.activeTurnId,
            level,
            text,
            ...extra
        };

        return this.thread.upsert(item);
    }
}
