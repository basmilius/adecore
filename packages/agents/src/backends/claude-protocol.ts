import { stripVTControlCharacters } from 'node:util';
import {
    scheduledWakeupId,
    type ChatGoal,
    type ChatQuestion,
    type ChatSubagentStatus,
    type ChatSubagentUsage,
    type ChatTurnLimit,
    type ChatWorkflow,
    type ChatWorkflowAgent,
    type ChatWorkflowPhase
} from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import type { ElicitationResult, PermissionResult, PermissionUpdate } from '@anthropic-ai/claude-agent-sdk';
import { num, str } from '../fields.ts';
import type { BackendAnswer, RejectedAnswer } from '../output-schema.ts';
import type { ApprovalDecision, BackendEvent } from './backend.ts';
import { claudeRuntimeMode } from './claude.ts';
import { readClaudeEvent } from './limits.ts';

type Frame = Record<string, unknown>;
type TaskStarted = Extract<BackendEvent, { type: 'task.started' }>;

// The tool Claude Code adds in a session with a schema, which the model calls with its answer.
const ANSWER_TOOL = 'StructuredOutput';

/*
 * The answer of a turn in a session with a schema. Claude Code 2.1.358 ends a turn the model gave no valid answer in as a
 * plain success without `structured_output`, so a call it turned down is the only word on why.
 */
function claudeAnswer(frame: Frame, rejected: RejectedAnswer | null, gaveUp: string | null): { answer?: BackendAnswer } {
    if (frame.structured_output !== undefined) {
        return { answer: { value: frame.structured_output } };
    }

    if (rejected !== null) {
        return { answer: rejected };
    }

    return gaveUp === null ? {} : { answer: { errors: [gaveUp] } };
}

// A tool result is a string or a list of content blocks; only the text is worth showing.
function resultText(content: unknown): string {
    if (typeof content === 'string') {
        return content;
    }

    if (!Array.isArray(content)) {
        return '';
    }

    return content
        .map((block) => (isRecord(block) && block.type === 'text' ? str(block.text) : null))
        .filter((text): text is string => text !== null)
        .join('\n');
}

/*
 * What Claude Code wraps around a subagent's report for the model that called it: a note naming the tools it used,
 * and for a nested subagent a hand-back frame after which every line of the report is indented by two spaces. The
 * `agentId:`/`<usage>` footer stays, since the projector reads the subagent's usage from it.
 */
const TOOLS_USED_NOTE = /^\s*<tools-used-before-summary>[^<]*<\/tools-used-before-summary>\s*/;
const HAND_BACK_FRAME = /^\[Subagent hand-back\] [^\n]* The report follows:\n/;
const HAND_BACK_INDENT = /^ {2}/gm;

function subagentReport(output: string): string {
    const report = output.replace(TOOLS_USED_NOTE, '');
    const frame = HAND_BACK_FRAME.exec(report);

    if (frame === null) {
        return report;
    }

    return report.slice(frame[0].length).replace(HAND_BACK_INDENT, '');
}

// The API names a model with its snapshot date (`claude-haiku-4-5-20251001`), the CLI's init and a pick without it.
const DATED_MODEL = /-\d{8}$/;
const MILLION_CONTEXT = /\[1m\]$/;
const PLAIN_MODEL_ID = /^claude-[a-z0-9]+(?:-[a-z0-9]+)*$/;

function plainModelId(model: string): string | null {
    return PLAIN_MODEL_ID.test(model) ? model : null;
}

// What a subagent spent, as `task_progress` and `task_notification` report it.
function taskUsage(usage: unknown): ChatSubagentUsage | null {
    return isRecord(usage) ? { totalTokens: num(usage.total_tokens), toolUses: num(usage.tool_uses), durationMs: num(usage.duration_ms) } : null;
}

function contextTokens(usage: unknown): number {
    return isRecord(usage) ? num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + num(usage.cache_read_input_tokens) : 0;
}

/*
 * Claude Code says `completed` for a subagent that stopped to wait on its own background work, and notifies
 * the same task again, under a new run, when it resumes and stops again. No field of the notification tells
 * the two apart; a task the subagent started that still runs does. Before 2.1.318 the summary said it too.
 */
const INTERIM_TASK_SUMMARY = 'This agent has not reported yet';

/* What the summary says of a subagent that handed its report over with `SubagentHandback`: words for the main agent, and no report. */
const HANDED_BACK_SUMMARY = "This agent's report was delivered to you as a message";

// How long a prompt cache entry lives, by the field of `usage.cache_creation` that counts what a request wrote with it.
const CACHE_TTL_MS: Record<string, number> = { ephemeral_5m_input_tokens: 5 * 60_000, ephemeral_1h_input_tokens: 60 * 60_000 };

// The CLI may fire a wakeup up to a minute before the time it reports, which it rounds to the minute; the rest is slack.
const WAKEUP_EARLY_FIRE_MS = 120_000;

const RECURRING_JOB_NOTE =
    "Claude scheduled a recurring task. It runs only while Claude's process does, and the process ends once this chat sits idle for a while, so the task ends with it.";

/*
 * The lifetime of the cache a response wrote, or null when it wrote none or names no lifetime. A response that wrote
 * with both answers the shorter, which is when the part of its context that goes cold first does.
 */
function cacheTtlWritten(usage: unknown): number | null {
    const creation = isRecord(usage) && isRecord(usage.cache_creation) ? usage.cache_creation : null;

    if (creation === null) {
        return null;
    }

    const written = Object.entries(CACHE_TTL_MS).filter(([field]) => num(creation[field]) > 0);

    return written.length === 0 ? null : Math.min(...written.map(([, ttl]) => ttl));
}

// An MCP call Claude Code moved to the background because it ran long; the report it owes comes as the task's notification.
const MCP_CALL_TASK = 'mcp_task';
// The kinds of task Claude Code keeps beside its turns that are a command, a monitor or an MCP call; a subagent has a row of its own.
const BACKGROUND_TASK_TYPES = new Set(['local_bash', 'monitor_mcp', 'monitor_ws', MCP_CALL_TASK]);
const ENDED_TASK_STATUSES = new Set(['completed', 'failed', 'killed', 'stopped']);

/*
 * What Claude Code names as the parent of a frame from a skill with `context: fork` that a person ran: the skill, not a
 * call, so two runs of one skill share it. The `agent_id` of the frame is the id of the task the skill runs as.
 */
const FORKED_COMMAND = 'forked-command-';

function parentOf(frame: Frame): string | null {
    const parent = str(frame.parent_tool_use_id);

    return parent?.startsWith(FORKED_COMMAND) ? (str(frame.agent_id) ?? parent) : parent;
}

// How Claude Code (2.1.273 through 2.1.282) answers a Workflow call, with the id of the task the workflow runs as.
const WORKFLOW_LAUNCHED = /^Workflow launched in background\. Task ID: (\S+)/;

const WORKFLOW_AGENT_STATUS: Record<string, ChatSubagentStatus> = { done: 'done', error: 'failed' };

function intOrNull(value: unknown): number | null {
    return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

/*
 * A workflow's `workflow_progress` (Claude Code 2.1.282): every phase the script announced and every
 * agent it started so far, one entry per index, beside log lines the thread does not show. An agent
 * reads `start` while it waits and while it works, `done` or `error` once it stopped.
 */
function parseWorkflowProgress(entries: unknown[]): Pick<ChatWorkflow, 'phases' | 'agents'> {
    const phases = new Map<number, ChatWorkflowPhase>();
    const agents = new Map<number, ChatWorkflowAgent>();

    for (const entry of entries) {
        if (!isRecord(entry)) {
            continue;
        }

        const index = intOrNull(entry.index);

        if (index === null) {
            continue;
        }

        if (entry.type === 'workflow_phase') {
            phases.set(index, { index, title: str(entry.title) ?? '' });
        } else if (entry.type === 'workflow_agent') {
            const durationMs = intOrNull(entry.durationMs);
            const lastToolSummary = str(entry.lastToolSummary);
            const promptPreview = str(entry.promptPreview);
            const resultPreview = str(entry.resultPreview);
            const error = str(entry.error);

            agents.set(index, {
                index,
                label: str(entry.label) ?? '',
                phaseIndex: intOrNull(entry.phaseIndex),
                agentId: str(entry.agentId),
                status: WORKFLOW_AGENT_STATUS[str(entry.state) ?? ''] ?? 'running',
                startedAt: typeof entry.startedAt === 'number' ? entry.startedAt : null,
                durationMs: durationMs !== null && durationMs >= 0 ? durationMs : null,
                lastTool: str(entry.lastToolName),
                ...(lastToolSummary ? { lastToolSummary } : {}),
                ...(promptPreview ? { promptPreview } : {}),
                ...(resultPreview ? { resultPreview } : {}),
                ...(error ? { error } : {})
            });
        }
    }

    const byIndex = (a: { index: number }, b: { index: number }): number => a.index - b.index;

    return { phases: [...phases.values()].sort(byIndex), agents: [...agents.values()].sort(byIndex) };
}

// The CLI hands a deny message to the model as the tool's error result, so a bare reason reads as a failure of the tool.
function denyMessage(reason: string | undefined): string {
    if (reason === undefined || reason.trim() === '') {
        return 'The user declined this action';
    }

    return `The user declined this tool call and said:\n${reason}`;
}

// The CLI's AskUserQuestion input, as far as the person needs to see it.
function parseQuestions(input: unknown): ChatQuestion[] {
    if (!isRecord(input) || !Array.isArray(input.questions)) {
        return [];
    }

    return input.questions.filter(isRecord).map((question, index) => ({
        id: String(index),
        header: str(question.header) ?? '',
        question: str(question.question) ?? '',
        choices: Array.isArray(question.options)
            ? question.options.filter(isRecord).map((option) => ({ label: str(option.label) ?? '', description: str(option.description) ?? '' }))
            : [],
        multiSelect: question.multiSelect === true
    }));
}

// What the CLI waits for on stdin, kept until `chat.approve` or `chat.answer` names the request.
type Pending =
    | { type: 'approval'; toolUseId: string | null; input: unknown; suggestions: PermissionUpdate[] }
    | { type: 'question'; toolUseId: string | null; input: unknown }
    | { type: 'elicitation' };

/* What a request is answered with; the SDK writes the `control_response` around it. */
export type ClaudeAnswer = PermissionResult | ElicitationResult;

/* A form that asks for no fields is a yes or no, which is all an approval card can answer; MCP reads a missing mode as a form. */
function isConfirmation(request: Frame): boolean {
    const schema = request.requested_schema;

    return (request.mode ?? 'form') === 'form' && isRecord(schema) && Object.keys(isRecord(schema.properties) ? schema.properties : {}).length === 0;
}

/*
 * What Claude Code 2.1.296 answers a `/goal` with, as a `<synthetic>` assistant message of its own: the goal
 * it set, the one it cleared, or the one that is active with how many turns its check sent back. Undefined
 * for any other text, null where no goal is left.
 */
const GOAL_SET = 'Goal set: ';
const GOAL_ACTIVE = /^Goal active: ([\s\S]+?) \(([^)]*)\)(?:\nLast check: ([\s\S]*))?$/;
const GOAL_GONE = ['Goal cleared: ', 'Goal cleared after ', 'No goal set'];
const GOAL_CLEARED_AFTER_ERROR = 'Goal cleared after an unrecoverable error';
/*
 * How Claude Code 2.1.336 starts the `informational` line it ends a turn with once Stop hooks sent the agent back eight
 * times in a row. A goal's check is such a hook, and the goal it did not find met stays set in the CLI.
 */
const STOP_HOOKS_OVERRIDDEN = 'A hook blocked the turn from ending ';
const GOAL_PAUSED_NOTE = 'Claude Code stopped working toward the goal after too many checks in a row sent it back. Send a message to go on.';
// The tags of `informational` lines that tell a person something is not in effect: a hook that gave no verdict, MCP servers
// or hooks of the organization that came late or not at all, and settings the CLI could not apply.
const WARNING_TAGS = new Set(['hook_no_verdict', 'managed_mcp_arrived', 'managed_hooks_not_loaded', 'settings_not_in_effect']);

// A refused key is reported as a failed login too, and logging in again does not replace it.
const API_KEY_ERROR = /\bapi[- ]key\b/i;

/* A CLI from before `source` only tells a connector by the prefix it puts before the name. */
function isClaudeAiConnector(name: string, source: unknown): boolean {
    return source === undefined ? name.startsWith('claude.ai ') : source === 'claudeai';
}

export function claudeGoalFromCommand(text: string, current: ChatGoal | null): ChatGoal | null | undefined {
    const said = text.trim();

    if (said.startsWith(GOAL_SET)) {
        const objective = said.slice(GOAL_SET.length).trim();

        return objective === '' ? undefined : { objective, status: 'active', checks: 0 };
    }

    if (GOAL_GONE.some((prefix) => said.startsWith(prefix))) {
        return null;
    }

    const active = GOAL_ACTIVE.exec(said);

    if (!active) {
        return undefined;
    }

    const objective = active[1]!;
    const checks = /\d+/.exec(active[2]!)?.[0];
    const lastCheck = active[3]?.trim();

    return {
        ...(current?.objective === objective ? current : {}),
        objective,
        status: 'active',
        checks: checks === undefined ? 0 : Number(checks),
        ...(lastCheck ? { lastCheck } : {})
    };
}

// The messages whose blocks are still counted. The frames of one message come close together, so only the newest can still grow.
const COUNTED_MESSAGES = 256;

/* The ordinal of the next block of `messageId`; a count moves to the back on every block and the oldest goes. */
function nextOrdinal(counts: Map<string, number>, messageId: string): number {
    const ordinal = counts.get(messageId) ?? 0;
    counts.delete(messageId);
    counts.set(messageId, ordinal + 1);

    if (counts.size > COUNTED_MESSAGES) {
        counts.delete(counts.keys().next().value!);
    }

    return ordinal;
}

/*
 * One check of the goal's Stop hook that found it not met yet: a synthetic user message the CLI feeds the
 * agent before it goes on, which names the objective in brackets. Undefined for any other message.
 */
export function claudeGoalCheck(text: string, current: ChatGoal | null): ChatGoal | undefined {
    if (current === null) {
        return undefined;
    }

    const prefix = `Stop hook feedback:\n[${current.objective}]: `;

    if (!text.startsWith(prefix)) {
        return undefined;
    }

    const lastCheck = text.slice(prefix.length).trim();

    return { ...current, status: 'active', checks: (current.checks ?? 0) + 1, ...(lastCheck === '' ? {} : { lastCheck }) };
}

/*
 * Claude Code's stream-json frames, in and out. Text is keyed by message id plus the ordinal of the
 * text block inside that message, because the streaming events and the final `assistant` frames
 * number their blocks differently (the final frames arrive one block at a time). One instance
 * belongs to one process, so a resumed CLI that numbers its messages from the start gets its own.
 */
export class ClaudeProtocol {
    private readonly now: () => number;
    private promptId: string | null = null;
    private readonly pending = new Map<string, Pending>();
    private streamMessageId: string | null = null;
    private streamTextCount = 0;
    private streamThinkingCount = 0;
    // Stream block index to the ref of the text block collecting its deltas.
    private readonly streamBlocks = new Map<number, string>();
    // Stream block index to the id of the call whose input is being written; stays empty unless the host follows inputs.
    private readonly inputBlocks = new Map<number, string>();
    private readonly toolInputs: boolean;
    private readonly frameTextCount = new Map<string, number>();
    private readonly frameThinkingCount = new Map<string, number>();
    // Work started in the foreground, which the CLI may still send to the background, and what runs there now.
    private readonly foregroundShells = new Map<string, { ref: string | null; type: string; description: string | null }>();
    // By task id, with the type of each.
    private readonly backgroundTasks = new Map<string, string>();
    // Workflows still running, by task id, to the Workflow call that launched each.
    private readonly workflows = new Map<string, string>();
    // Tasks that run now as `background_tasks_changed` last listed them, the subagent that started each, and the run each subagent is on.
    private readonly liveTasks = new Set<string>();
    private readonly taskParents = new Map<string, string>();
    private readonly agentRuns = new Map<string, string>();
    // Subagents no call opened, such as a skill with `context: fork`, with how each started; their rows go by the id of the task.
    private readonly uncalledAgents = new Map<string, TaskStarted>();
    // The main-chain response whose cache lifetime the thread has, and the lifetime of the cache last written.
    private cacheMessageId: string | null = null;
    private cacheTtlMs: number | null;
    // The uuid of the last main-chain assistant frame of the turn, which is the line of the transcript the turn ends on.
    private lastUuid: string | null = null;
    // The main-chain text no call came after yet, which is the reply a `result` ends the turn on.
    private replyRef: string | null = null;
    // The answers the model gave through `ANSWER_TOOL`, by call, and the last one the CLI turned down.
    private readonly answerCalls = new Map<string, unknown>();
    private rejectedAnswer: RejectedAnswer | null = null;
    // The model each subagent last answered with, so a frame only reports one it had not named yet.
    private readonly subagentModels = new Map<string, string>();
    // Only main-chain errors classify the turn; each plan window can refuse it independently.
    private apiError: string | null = null;
    // What the CLI said about a refused login, which its result does not always repeat.
    private loginError: string | null = null;
    private readonly refusedWindows = new Map<string, number | null>();
    // Sparse refusals can omit a reset; cached metadata alone must never classify a later 429.
    private readonly refusedResets = new Map<string, number>();

    private readonly steerIds = new Set<string>();
    // The goal this process works toward, which `--resume` takes up from the transcript; a model answer since it was
    // set or last checked is what lets a turn that ends normally count as its check passing.
    private goal: ChatGoal | null;
    private goalAnswered = false;
    // The host held the goal's check back at the end of this turn, so the turn ending says nothing of the goal.
    private goalCheckHeld = false;
    private interrupting = false;
    // Background subagents still at work; Claude Code holds a goal's check until they report.
    private readonly backgroundAgents = new Set<string>();
    // Subagents that reported while their own tasks still ran, with what they reported. The CLI does not always
    // wake one when that work ends, and then never notifies for it again, so the end of its last task settles it.
    private readonly waitingAgents = new Map<string, Extract<BackendEvent, { type: 'task.done' }>>();
    // `ScheduleWakeup` calls whose result has not come in, and the one wakeup the CLI keeps per session, with when it fires.
    private readonly wakeupCalls = new Set<string>();
    // Background tasks the main agent ended with `TaskStop`; the CLI wakes it for none of them.
    private readonly agentStops = new Set<string>();
    // `Agent` and `Task` calls whose result has not come in, so only a subagent's report is unwrapped.
    private readonly agentCalls = new Set<string>();
    private wakeup: { taskId: string; scheduledFor: number } | null = null;
    // `CronCreate` and `CronDelete` calls whose result has not come in, the second with the job it deletes.
    private readonly cronCalls = new Set<string>();
    private readonly cronDeletes = new Map<string, string>();
    // One-shot jobs of `CronCreate` that wait, by the CLI's job id; each holds the process like a wakeup until it fires.
    private readonly crons = new Map<string, { taskId: string; scheduledFor: number }>();
    // A turn the CLI started by itself shortly before the wakeup's time; its result says whether the wakeup started it.
    private earlyWake = false;
    // Whether the main chain answers in a turn now; the first frame after a result starts the next, whoever asked for it.
    private turnOpen = false;
    // The model the person picked, and the one the main chain last answered with.
    private pickedModel: string | null = null;
    private answeredModel: string | null = null;
    // The MCP servers this process could not use, and whether each waits for a login.
    private readonly unavailableServers = new Map<string, boolean>();
    // The version of Claude Code this process runs, from its last `init`; null before the first.
    private version: string | null = null;

    // `cacheTtlMs` is the lifetime the chat knew before this process, so a resumed CLI that only reads the cache still moves its expiry.
    constructor(goal: ChatGoal | null = null, now: () => number = () => Date.now(), cacheTtlMs: number | null = null, toolInputs = false) {
        this.toolInputs = toolInputs;
        this.goal = goal;
        this.now = now;
        this.cacheTtlMs = cacheTtlMs;
    }

    /* The model the person picked, as the CLI was handed it; a root answer from another model is noted once. */
    expectModel(model: string): void {
        this.pickedModel = model;
        this.answeredModel = null;
    }

    /* A stop is on its way; the turn it ends leaves the goal set but nobody working on it, and the calls it rejects stopped. */
    noteInterrupt(): void {
        this.interrupting = true;
    }

    get runningVersion(): string | null {
        return this.version;
    }

    get goalActive(): boolean {
        return this.goal?.status === 'active';
    }

    /* The turn ends without the goal's check sending the agent on, so the goal stays active for the turn that comes next. */
    holdGoalCheck(): void {
        this.goalCheckHeld = true;
    }

    private setGoal(goal: ChatGoal | null, events: BackendEvent[]): void {
        this.goal = goal;
        this.goalAnswered = false;
        events.push({ type: 'goal', goal });
    }

    beginSteer(promptId: string): void {
        this.steerIds.add(promptId);
    }

    beginPrompt(promptId: string): void {
        this.steerIds.clear();
        this.promptId = promptId;
        this.forgetRefusal();
        this.expireRefusedResets();
        this.lastUuid = null;
        this.replyRef = null;
        // A turn that ended without a `result` left these, and they say nothing about this one.
        this.rejectedAnswer = null;
        this.answerCalls.clear();
    }

    private forgetRefusal(): void {
        this.apiError = null;
        this.loginError = null;
        this.refusedWindows.clear();
    }

    handle(frame: unknown): BackendEvent[] {
        const events: BackendEvent[] = [];

        if (!isRecord(frame)) {
            return events;
        }

        switch (frame.type) {
            case 'system':
                this.handleSystem(frame, events);

                break;
            case 'stream_event':
                this.handleStreamEvent(frame, events);

                break;
            case 'assistant':
                this.handleAssistant(frame, events);

                break;
            case 'user':
                this.handleUser(frame, events);

                break;
            case 'result':
                this.handleResult(frame, events);

                break;
            case 'control_request':
                this.handleControlRequest(frame, events);

                break;
            case 'control_cancel_request': {
                const requestId = str(frame.request_id);

                if (requestId) {
                    this.pending.delete(requestId);
                    events.push({ type: 'request.withdrawn', requestId });
                }

                break;
            }
            // `/clear` and its kin discard the conversation; the next `init` names the new one.
            case 'conversation_reset':
                this.cacheMessageId = null;
                events.push({ type: 'usage', contextTokens: 0, cacheCleared: true });

                if (this.goal !== null) {
                    this.setGoal(null, events);
                }

                break;
            case 'tool_progress':
                this.handleToolProgress(frame, events);

                break;
            case 'prompt_suggestion': {
                const text = str(frame.suggestion)?.trim();

                if (text) {
                    events.push({ type: 'prompt.suggestion', text });
                }

                break;
            }
            case 'rate_limit_event': {
                this.noteRefusal(frame.rate_limit_info);
                // The plan's own numbers, streamed while a turn runs; the usage monitor keeps them.
                const update = readClaudeEvent(frame.rate_limit_info);

                if (update !== null) {
                    events.push({ type: 'limits', update });
                }

                break;
            }
            default:
                break;
        }

        return events;
    }

    approvalResponse(requestId: string, decision: ApprovalDecision, message?: string): ClaudeAnswer | null {
        const pending = this.pending.get(requestId);

        if (pending?.type === 'elicitation') {
            this.pending.delete(requestId);

            return decision === 'deny' ? { action: 'decline' } : { action: 'accept', content: {} };
        }

        if (pending?.type !== 'approval') {
            return null;
        }

        this.pending.delete(requestId);
        const toolUseID = pending.toolUseId ?? undefined;

        return decision === 'deny'
            ? { behavior: 'deny', message: denyMessage(message), toolUseID }
            : {
                  behavior: 'allow',
                  updatedInput: pending.input as Record<string, unknown>,
                  toolUseID,
                  // The CLI's own suggestion of a rule; sending it back is what makes "always" stick.
                  ...(decision === 'allow-always' && pending.suggestions.length > 0 ? { updatedPermissions: pending.suggestions } : {})
              };
    }

    questionResponse(requestId: string, answers: Record<string, string>): ClaudeAnswer | null {
        const pending = this.pending.get(requestId);

        if (pending?.type !== 'question') {
            return null;
        }

        this.pending.delete(requestId);
        // The CLI keys answers by the question text, the client by the question's id.
        const byText: Record<string, string> = {};

        for (const question of parseQuestions(pending.input)) {
            const given = answers[question.id];

            if (given !== undefined) {
                byText[question.question] = given;
            }
        }

        const input = isRecord(pending.input) ? pending.input : {};

        return { behavior: 'allow', updatedInput: { ...input, answers: byText }, toolUseID: pending.toolUseId ?? undefined };
    }

    declineResponse(requestId: string, message: string): ClaudeAnswer | null {
        const pending = this.pending.get(requestId);

        if (pending === undefined) {
            return null;
        }

        this.pending.delete(requestId);

        // Nobody answered the MCP server's question, which MCP calls a cancel; a decline would say the person refused.
        if (pending.type === 'elicitation') {
            return { action: 'cancel' };
        }

        return { behavior: 'deny', message, toolUseID: pending.toolUseId ?? undefined };
    }

    forgetPending(): void {
        this.pending.clear();
    }

    private handleSystem(frame: Frame, events: BackendEvent[]): void {
        if (this.fromEarlierRun(frame)) {
            return;
        }

        if (frame.subtype === 'init') {
            const commands = Array.isArray(frame.slash_commands)
                ? frame.slash_commands.filter((command): command is string => typeof command === 'string')
                : [];

            const skills = Array.isArray(frame.skills) ? frame.skills.filter((skill): skill is string => typeof skill === 'string') : [];
            const permissionMode = str(frame.permissionMode);
            const effectiveRuntimeMode = permissionMode === null ? undefined : claudeRuntimeMode(permissionMode);
            this.version = str(frame.claude_code_version) ?? this.version;

            events.push({
                type: 'session',
                agentSessionId: str(frame.session_id),
                model: str(frame.model),
                slashCommands: commands,
                skills,
                ...(permissionMode === null ? {} : { permissionMode }),
                ...(effectiveRuntimeMode === undefined ? {} : { effectiveRuntimeMode })
            });
            this.noteMcpServers(frame.mcp_servers, events);
        } else if (frame.subtype === 'status' && typeof frame.permissionMode === 'string') {
            const effectiveRuntimeMode = claudeRuntimeMode(frame.permissionMode);
            events.push({ type: 'permissions', permissionMode: frame.permissionMode, ...(effectiveRuntimeMode === undefined ? {} : { effectiveRuntimeMode }) });
        } else if (frame.subtype === 'background_tasks_changed') {
            this.handleBackgroundTasks(frame, events);
        } else if (frame.subtype === 'task_started') {
            this.handleTaskStarted(frame, events);
        } else if (frame.subtype === 'task_updated') {
            this.handleTaskUpdated(frame, events);
        } else if (frame.subtype === 'task_progress') {
            const ref = this.taskRef(frame);

            if (!ref) {
                return;
            }

            // Only some of a workflow's progress frames carry it; the rest only count what it spent.
            if (Array.isArray(frame.workflow_progress)) {
                events.push({
                    type: 'workflow.progress',
                    ref,
                    workflow: {
                        name: null,
                        ...parseWorkflowProgress(frame.workflow_progress),
                        ...(typeof frame.task_id === 'string' ? { taskId: frame.task_id } : {})
                    }
                });
            }

            // Only a subagent reports what it spent; a task without that is a command with a description.
            if (frame.task_type === 'local_agent' || str(frame.subagent_type)) {
                events.push({
                    type: 'task.progress',
                    ref,
                    taskId: str(frame.task_id),
                    summary: str(frame.description),
                    lastTool: str(frame.last_tool_name),
                    usage: taskUsage(frame.usage)
                });
            } else {
                const description = str(frame.description);

                if (description) {
                    events.push({ type: 'tool.progress', ref, startedAt: null, description });
                }
            }
        } else if (frame.subtype === 'task_notification') {
            const ref = this.taskRef(frame);
            const taskId = str(frame.task_id);
            const summary = str(frame.summary);

            // The CLI wakes the main agent itself when a background task settles; this frame is the only
            // thing that says what it was about, and it arrives before the turn nobody asked for.
            const done: Extract<BackendEvent, { type: 'task.done' }> = {
                type: 'task.done',
                ref,
                taskId,
                summary: summary?.startsWith(HANDED_BACK_SUMMARY) ? null : summary,
                ok: str(frame.status) === 'completed',
                ...(str(frame.status) === 'stopped' ? { stopped: true } : {}),
                usage: taskUsage(frame.usage),
                outputFile: str(frame.output_file) || null
            };

            if (taskId) {
                this.liveTasks.delete(taskId);
                this.waitingAgents.delete(taskId);
            }

            if (str(frame.status) === 'completed' && (summary?.startsWith(INTERIM_TASK_SUMMARY) || (taskId !== null && this.hasLiveChild(taskId)))) {
                // `task_updated` already took it off the list of running agents.
                if (taskId) {
                    this.backgroundAgents.add(taskId);

                    if (this.hasLiveChild(taskId)) {
                        this.waitingAgents.set(taskId, done);
                    }
                }

                if (ref) {
                    events.push({ type: 'task.progress', ref, taskId, summary: null, lastTool: null, usage: taskUsage(frame.usage) });
                }

                return;
            }

            this.settleTask(done, events);
            this.settleWaitingAgents(events);
        } else if (frame.subtype === 'informational') {
            this.handleInformational(frame, events);
        } else if (frame.subtype === 'model_refusal_fallback') {
            this.handleRefusalFallback(frame, events);
        } else if (frame.subtype === 'compact_boundary' && !str(frame.parent_tool_use_id)) {
            // A subagent's fold, should the CLI ever stream one with its parent, is not the size of this chat's context.
            const meta = isRecord(frame.compact_metadata) ? frame.compact_metadata : {};
            const preTokens = num(meta.pre_tokens);
            const postTokens = num(meta.post_tokens);
            events.push({ type: 'compaction', preTokens: preTokens > 0 ? preTokens : null, ...(postTokens > 0 ? { postTokens } : {}) });
        }
    }

    /* The CLI lists its servers at the start of every turn, so a later list may hold one that failed or connected since. */
    private noteMcpServers(servers: unknown, events: BackendEvent[]): void {
        let changed = false;

        for (const server of Array.isArray(servers) ? servers.filter(isRecord) : []) {
            const name = str(server.name);
            const needsLogin = server.status === 'needs-auth';

            if (name !== null && server.status === 'connected') {
                changed = this.unavailableServers.delete(name) || changed;

                continue;
            }

            // Claude Code lists every connector of claude.ai, also those the person never logged in to.
            if (name === null || (!needsLogin && server.status !== 'failed') || (needsLogin && isClaudeAiConnector(name, server.source))) {
                continue;
            }

            changed ||= this.unavailableServers.get(name) !== needsLogin;
            this.unavailableServers.set(name, needsLogin);
        }

        if (changed) {
            events.push({ type: 'mcp.unavailable', servers: [...this.unavailableServers].map(([name, needsLogin]) => ({ name, needsLogin })) });
        }
    }

    /*
     * Whether a task frame is about a run its subagent already left behind: a notification may wait in the CLI while a
     * message starts the subagent again. The Agent SDK promises that the run ids of one task sort in the order they began.
     */
    private fromEarlierRun(frame: Frame): boolean {
        const taskId = str(frame.task_id);
        const run = str(frame.run_id);
        const current = taskId === null ? undefined : this.agentRuns.get(taskId);

        return run !== null && current !== undefined && run < current;
    }

    /* The row a task frame is about: the call that opened it, or the task itself for a subagent without one. */
    private taskRef(frame: Frame): string | null {
        const ref = str(frame.tool_use_id);
        const taskId = str(frame.task_id);

        return ref || (taskId !== null && this.uncalledAgents.has(taskId) ? taskId : null);
    }

    private handleTaskStarted(frame: Frame, events: BackendEvent[]): void {
        // A task in the foreground ends before the agent that waits on it can stop.
        if (frame.is_backgrounded !== false) {
            this.noteTask(frame);
        }

        if (frame.task_type === 'local_agent') {
            const agentTask = str(frame.task_id);
            const run = str(frame.run_id);

            if (agentTask) {
                this.waitingAgents.delete(agentTask);
            }

            if (agentTask && frame.is_backgrounded === true) {
                this.backgroundAgents.add(agentTask);
            }

            // A subagent that resumes after a stop keeps its call and its task id; only its run is new.
            const previousRun = agentTask === null ? undefined : this.agentRuns.get(agentTask);
            const resumed = previousRun !== undefined && run !== null && run !== previousRun;

            if (agentTask && run) {
                this.agentRuns.set(agentTask, run);
            }

            // The chat itself, once sent to the background, is a `local_agent` without a call too.
            const uncalled = !str(frame.tool_use_id) && frame.subagent_type !== 'main-session';
            const agentRef = uncalled ? agentTask : str(frame.tool_use_id);

            if (agentRef) {
                const started: TaskStarted = {
                    type: 'task.started',
                    ref: agentRef,
                    taskId: str(frame.task_id),
                    description: str(frame.description),
                    subagentType: str(frame.subagent_type),
                    prompt: str(frame.prompt),
                    background: frame.is_backgrounded === true,
                    ...(typeof frame.spawn_depth === 'number' ? { depth: frame.spawn_depth } : {}),
                    ...(resumed ? { resumed: true } : {})
                };

                if (uncalled) {
                    this.uncalledAgents.set(agentRef, started);
                }

                events.push(started);
            }

            return;
        }

        const ref = str(frame.tool_use_id);
        const taskId = str(frame.task_id);
        const description = str(frame.description);

        if (taskId && ref && frame.task_type === 'local_workflow') {
            this.workflows.set(taskId, ref);
            events.push({ type: 'workflow.progress', ref, workflow: { name: str(frame.workflow_name), taskId, phases: [], agents: [] } });
        }

        if (taskId && typeof frame.task_type === 'string' && BACKGROUND_TASK_TYPES.has(frame.task_type) && frame.ambient !== true) {
            if (frame.is_backgrounded === false) {
                this.foregroundShells.set(taskId, { ref, type: frame.task_type, description });
            } else {
                this.startBackground(taskId, ref, frame.task_type, description, events);
            }
        }

        // A Bash call became a task; its description is the CLI's own words for the work.
        if (ref && description) {
            events.push({ type: 'tool.progress', ref, startedAt: null, description });
        }
    }

    /* A command the person or the CLI sent to the background halfway, or a task that ended. */
    private handleTaskUpdated(frame: Frame, events: BackendEvent[]): void {
        const taskId = str(frame.task_id);
        const patch = isRecord(frame.patch) ? frame.patch : {};

        if (!taskId) {
            return;
        }

        const shell = this.foregroundShells.get(taskId);

        if (shell && patch.is_backgrounded === true) {
            this.foregroundShells.delete(taskId);
            this.startBackground(taskId, shell.ref, shell.type, str(patch.description) ?? shell.description, events);
        }

        // An agent with a call hears this from the answer to that call.
        const uncalled = this.uncalledAgents.get(taskId);

        if (uncalled && patch.is_backgrounded === true) {
            this.backgroundAgents.add(taskId);
            events.push({ ...uncalled, background: true, resumed: false });
        }

        const status = str(patch.status);

        if (status === null || !ENDED_TASK_STATUSES.has(status)) {
            return;
        }

        const waiting = this.waitingAgents.get(taskId);
        this.liveTasks.delete(taskId);
        this.foregroundShells.delete(taskId);
        this.backgroundAgents.delete(taskId);
        this.endBackground(taskId, events);
        this.endWorkflow(taskId, status === 'completed', events);

        if (waiting !== undefined) {
            this.waitingAgents.delete(taskId);
            this.settleTask({ ...waiting, ok: status === 'completed' }, events);
        }

        this.settleWaitingAgents(events);
    }

    /*
     * A line the CLI shows its own person beside the turn. Most are noise in a chat (a Stop hook's summary, slash command
     * output), so only a goal the CLI dropped or stopped working toward, a prompt a hook blocked and the tagged warnings of
     * Claude Agent SDK 0.3.326 to 0.3.330 say anything.
     */
    private handleInformational(frame: Frame, events: BackendEvent[]): void {
        const content = str(frame.content)?.trim();

        if (!content) {
            return;
        }

        // Claude Code 2.1.322 echoes no blocked prompt, so this line is all the chat hears of why its turn ended at once.
        const outcome = isRecord(frame.prompt_submit_outcome) ? frame.prompt_submit_outcome : null;

        if (outcome?.kind === 'blocked_by_hook') {
            const reason = str(outcome.reason)?.trim();
            events.push({ type: 'note', level: 'warning', text: reason ? `A hook blocked this message: ${reason}` : 'A hook blocked this message.' });

            return;
        }

        // Claude Code 2.1.323 clears the goal after a context, sign-in, credit, disk or model failure, and has no goal to take up again.
        if (content.startsWith(GOAL_CLEARED_AFTER_ERROR)) {
            if (this.goal !== null) {
                this.setGoal(null, events);
            }

            events.push({ type: 'note', level: 'warning', text: content });

            return;
        }

        if (content.startsWith(STOP_HOOKS_OVERRIDDEN) && this.goal?.status === 'active') {
            this.setGoal({ ...this.goal, status: 'paused' }, events);
            events.push({ type: 'note', level: 'warning', text: GOAL_PAUSED_NOTE });

            return;
        }

        const tag = str(frame.tag);

        if (tag !== null && WARNING_TAGS.has(tag)) {
            events.push({ type: 'note', level: 'warning', text: content });
        }
    }

    /* The whole set of tasks that run now, which replaces the one before it. */
    private handleBackgroundTasks(frame: Frame, events: BackendEvent[]): void {
        if (!Array.isArray(frame.tasks)) {
            return;
        }

        this.liveTasks.clear();

        for (const task of frame.tasks) {
            if (isRecord(task)) {
                this.noteTask(task);
            }
        }

        this.settleWaitingAgents(events);
    }

    /* A subagent that reported while its own tasks ran, once the last of them ended without waking it. */
    private settleWaitingAgents(events: BackendEvent[]): void {
        for (const [taskId, done] of this.waitingAgents) {
            if (!this.hasLiveChild(taskId)) {
                this.waitingAgents.delete(taskId);
                this.settleTask(done, events);
            }
        }
    }

    private settleTask(done: Extract<BackendEvent, { type: 'task.done' }>, events: BackendEvent[]): void {
        if (done.ref) {
            this.subagentModels.delete(done.ref);
        }

        if (done.taskId) {
            this.endBackground(done.taskId, events);
            this.workflows.delete(done.taskId);
            this.backgroundAgents.delete(done.taskId);
        }

        events.push(done);
    }

    /* A watcher that is no activity may run as long as the session does, so it never keeps a subagent from settling. */
    private noteTask(task: Record<string, unknown>): void {
        const taskId = str(task.task_id);

        if (!taskId || task.ambient === true) {
            return;
        }

        this.liveTasks.add(taskId);
        const parent = str(task.parent_task_id);

        if (parent) {
            this.taskParents.set(taskId, parent);
        }
    }

    private hasLiveChild(taskId: string): boolean {
        return [...this.liveTasks].some((live) => this.taskParents.get(live) === taskId);
    }

    private startBackground(taskId: string, ref: string | null, type: string, description: string | null, events: BackendEvent[]): void {
        if (this.backgroundTasks.has(taskId)) {
            return;
        }

        this.backgroundTasks.set(taskId, type);
        events.push({ type: 'background.started', taskId, ref, monitor: type !== 'local_bash', description });
    }

    private endBackground(taskId: string, events: BackendEvent[]): void {
        const stoppedByAgent = this.agentStops.delete(taskId);

        if (this.backgroundTasks.delete(taskId)) {
            events.push({ type: 'background.ended', taskId, ...(stoppedByAgent ? { stoppedByAgent } : {}) });
        }
    }

    /*
     * A workflow that ended by the task's own status; `settleTask` takes its notification. Whichever comes first
     * ends it: the stream of a workflow run was not seen live, and both are what every other task sends.
     */
    private endWorkflow(taskId: string, ok: boolean, events: BackendEvent[]): void {
        const ref = this.workflows.get(taskId);

        if (ref === undefined) {
            return;
        }

        this.workflows.delete(taskId);
        events.push({ type: 'task.done', ref, taskId, summary: null, ok });
    }

    private handleStreamEvent(frame: Frame, events: BackendEvent[]): void {
        const event = frame.event;

        if (!isRecord(event) || str(frame.parent_tool_use_id)) {
            return;
        }

        if (event.type === 'message_start') {
            // A message the CLI asks for again starts over without closing the blocks of the one that broke off.
            this.breakInputs(events);
            this.beginTurn(events);
            const message = isRecord(event.message) ? event.message : {};
            this.noteCache(str(message.id), message.usage, events);
            this.streamMessageId = str(message.id);
            this.streamTextCount = 0;
            this.streamThinkingCount = 0;
            this.streamBlocks.clear();

            return;
        }

        const index = num(event.index);

        if (event.type === 'content_block_start' && isRecord(event.content_block) && this.streamMessageId) {
            if (event.content_block.type === 'text') {
                const ref = this.textRef(this.streamMessageId, this.streamTextCount++);
                this.streamBlocks.set(index, ref);
                events.push({ type: 'text.delta', ref, text: str(event.content_block.text) ?? '' });

                return;
            }

            if (event.content_block.type === 'thinking') {
                const ref = this.thinkingRef(this.streamMessageId, this.streamThinkingCount++);
                this.streamBlocks.set(index, ref);
                events.push({ type: 'thinking.delta', ref, text: str(event.content_block.thinking) ?? '' });

                return;
            }

            if (event.content_block.type === 'tool_use') {
                events.push({ type: 'thinking.ended' });
                const ref = str(event.content_block.id);
                const name = str(event.content_block.name);

                if (this.toolInputs && ref && name) {
                    this.inputBlocks.set(index, ref);
                    events.push({ type: 'input.started', ref, name });
                }

                return;
            }
        }

        if (event.type === 'content_block_stop') {
            const ref = this.inputBlocks.get(index);

            if (ref !== undefined) {
                this.inputBlocks.delete(index);
                events.push({ type: 'input.ended', ref, complete: true });
            }

            return;
        }

        if (event.type === 'content_block_delta' && isRecord(event.delta)) {
            if (event.delta.type === 'input_json_delta') {
                const ref = this.inputBlocks.get(index);
                const text = str(event.delta.partial_json);

                if (ref !== undefined && text) {
                    events.push({ type: 'input.delta', ref, text });
                }

                return;
            }

            // Read here and not from the CLI's `thinking_tokens` frames, which do not say when a subagent is the one thinking.
            const estimated = event.delta.type === 'thinking_delta' ? num(event.delta.estimated_tokens) : 0;

            if (estimated > 0) {
                events.push({ type: 'thinking.progress', tokens: estimated });
            }

            const ref = this.streamBlocks.get(index);
            const text = str(event.delta.text) ?? str(event.delta.thinking);

            if (!ref || !text) {
                return;
            }

            if (event.delta.type === 'text_delta') {
                events.push({ type: 'text.delta', ref, text });
            } else if (event.delta.type === 'thinking_delta') {
                events.push({ type: 'thinking.delta', ref, text });
            }
        }
    }

    private breakInputs(events: BackendEvent[]): void {
        for (const ref of this.inputBlocks.values()) {
            events.push({ type: 'input.ended', ref, complete: false });
        }

        this.inputBlocks.clear();
    }

    /*
     * When the prompt cache goes cold, from the first frame of each main-chain response: its `message_start`, or its
     * first `assistant` frame when the CLI streams no partial messages. The lifetime runs from the start of the request,
     * and a response that only read the cache starts the lifetime it was written with again, as a cache hit does.
     */
    private noteCache(messageId: string | null, usage: unknown, events: BackendEvent[]): void {
        if (messageId === null || messageId === this.cacheMessageId || !isRecord(usage)) {
            return;
        }

        this.cacheMessageId = messageId;
        const written = cacheTtlWritten(usage);

        if (written !== null) {
            this.cacheTtlMs = written;
        } else if (num(usage.cache_read_input_tokens) === 0) {
            return;
        }

        if (this.cacheTtlMs !== null) {
            events.push({ type: 'usage', cacheTtlMs: this.cacheTtlMs, cacheExpiresAt: this.now() + this.cacheTtlMs });
        }
    }

    private handleAssistant(frame: Frame, events: BackendEvent[]): void {
        const message = isRecord(frame.message) ? frame.message : {};
        const messageId = str(message.id) ?? 'message';
        const parentRef = parentOf(frame);
        const content = Array.isArray(message.content) ? message.content : [];
        const uuid = str(frame.uuid);

        if (!parentRef && uuid) {
            this.lastUuid = uuid;
        }

        if (!parentRef) {
            this.beginTurn(events);
        }

        if (!parentRef && typeof frame.error === 'string') {
            this.apiError = frame.error;
        }

        const error = str(frame.error);
        // The end of the turn says this text with what to do about it, so it is neither a reply nor a note here.
        const loginRefused = !parentRef && error === 'authentication_failed';
        const model = str(message.model);

        if (!parentRef) {
            this.trackGoal(model, content, events);
            this.noteModel(model, events);
        }

        // The CLI answers some frames itself and names them `<synthetic>`; no model wrote those.
        if (parentRef && model && model !== '<synthetic>' && this.subagentModels.get(parentRef) !== model) {
            this.subagentModels.set(parentRef, model);
            events.push({ type: 'task.model', ref: parentRef, model });
        }

        // The text would have opened a turn the CLI began itself, and without a turn the failure reaches no task.
        if (loginRefused) {
            events.push({ type: 'turn.started' });
        }

        for (const block of content) {
            if (!isRecord(block)) {
                continue;
            }

            if (loginRefused && block.type === 'text') {
                this.loginError = str(block.text) ?? this.loginError;

                continue;
            }

            if (block.type === 'text') {
                const ordinal = nextOrdinal(this.frameTextCount, messageId);
                const ref = this.textRef(messageId, ordinal);
                // A subagent's text is its own report, not the thread's answer; the parent says whose row it is.
                events.push({ type: 'text.done', ref, text: str(block.text) ?? '', ...(parentRef ? { parentRef } : {}) });

                if (!parentRef) {
                    this.replyRef = ref;
                }
            } else if (block.type === 'thinking' && !parentRef) {
                const ordinal = nextOrdinal(this.frameThinkingCount, messageId);
                events.push({ type: 'thinking.done', ref: this.thinkingRef(messageId, ordinal), text: str(block.thinking) ?? '' });
            } else if (block.type === 'tool_use') {
                const ref = str(block.id) ?? `tool-${Date.now()}`;

                if (!parentRef && block.name === 'ScheduleWakeup') {
                    this.wakeupCalls.add(ref);
                }

                if (!parentRef && block.name === 'TaskStop' && isRecord(block.input)) {
                    const stopped = str(block.input.task_id) ?? str(block.input.shell_id);

                    if (stopped) {
                        this.agentStops.add(stopped);
                    }
                }

                if (!parentRef && block.name === 'CronCreate') {
                    this.cronCalls.add(ref);
                }

                if (!parentRef && block.name === 'CronDelete' && isRecord(block.input) && typeof block.input.id === 'string') {
                    this.cronDeletes.set(ref, block.input.id);
                }

                if (block.name === 'Agent' || block.name === 'Task') {
                    this.agentCalls.add(ref);
                }

                if (!parentRef && block.name === ANSWER_TOOL) {
                    // No work after the reply, so the text before it stays the one the turn ends on.
                    this.answerCalls.set(ref, block.input ?? {});
                } else if (!parentRef) {
                    this.replyRef = null;
                }

                events.push({
                    type: 'tool.started',
                    ref,
                    name: str(block.name) ?? 'tool',
                    input: block.input ?? {},
                    parentRef
                });
            }
        }

        const tokens = parentRef ? 0 : contextTokens(message.usage);

        if (tokens > 0) {
            events.push({ type: 'usage', contextTokens: tokens });
        }

        if (!parentRef) {
            this.noteCache(str(message.id), message.usage, events);
        }

        if (error && !loginRefused) {
            events.push({ type: 'note', level: 'error', text: `The request failed: ${error.replaceAll('_', ' ')}` });
        }
    }

    /*
     * Bedrock or Vertex with an `availableModels` allowlist swaps a pick that is not on it for the default without an
     * error, and only `message.model` shows it. A pick or an answer that is not a plain model id (an alias, an inference
     * profile) says nothing, since a wrong note is worse than none.
     */
    private noteModel(model: string | null, events: BackendEvent[]): void {
        const answered = model === null ? null : plainModelId(model.replace(DATED_MODEL, ''));
        const picked = this.pickedModel === null ? null : plainModelId(this.pickedModel.replace(MILLION_CONTEXT, ''));

        if (answered === null || picked === null || answered === this.answeredModel) {
            return;
        }

        this.answeredModel = answered;

        if (answered !== picked) {
            events.push({ type: 'note', level: 'warning', text: `Claude Code runs ${answered}, not ${picked} as picked.` });
        }
    }

    /*
     * Claude Code answers a request its safeguards refused on a fallback model, and for the main thread it keeps that
     * model for the rest of the session, a resume included. A `local` one only answered a subagent or a side question.
     */
    private handleRefusalFallback(frame: Frame, events: BackendEvent[]): void {
        const original = str(frame.original_model);
        const fallback = str(frame.fallback_model);

        if (original === null || fallback === null || frame.scope === 'local' || frame.direction === 'revert') {
            return;
        }

        const picked = this.pickedModel?.replace(MILLION_CONTEXT, '') ?? null;
        // Only a chat that still runs the model that refused follows; one picked since stays the person's.
        const follows = picked !== null && picked === original.replace(DATED_MODEL, '');

        if (follows) {
            this.expectModel(fallback);
        }

        events.push(
            { type: 'model', model: fallback, ...(follows ? { replaces: picked } : {}) },
            { type: 'note', level: 'warning', text: `Claude Code switched this chat from ${original} to ${fallback} after a refusal.` }
        );
    }

    private trackGoal(model: string | null, content: unknown[], events: BackendEvent[]): void {
        if (model === '<synthetic>') {
            const next = claudeGoalFromCommand(resultText(content), this.goal);

            if (next !== undefined) {
                this.setGoal(next, events);
            }

            return;
        }

        if (this.goal === null) {
            return;
        }

        this.goalAnswered = true;

        // A message after a stop takes the goal up again; its hook never went away.
        if (this.goal.status === 'paused') {
            this.goal = { ...this.goal, status: 'active' };
            events.push({ type: 'goal', goal: this.goal });
        }
    }

    /*
     * Where a turn leaves the goal. Claude Code ends a turn on its own only once the goal's check passed, so
     * a turn that ends normally after the model answered met it; Claude Code 2.1.296 says nothing more
     * about it in stream-json. A check it defers while background work runs leaves the goal active. It
     * waits for commands and agents and, in 2.1.336, not for an MCP call. A stopped or failed turn leaves the goal set
     * with nobody working on it.
     */
    private settleGoal(failed: boolean, events: BackendEvent[]): void {
        const goal = this.goal;
        const interrupted = this.interrupting;
        const held = this.goalCheckHeld;
        const deferred = [...this.backgroundTasks.values()].some((type) => type !== MCP_CALL_TASK) || this.workflows.size > 0 || this.backgroundAgents.size > 0;
        this.interrupting = false;
        this.goalCheckHeld = false;

        if (goal?.status !== 'active') {
            return;
        }

        if (failed || interrupted) {
            this.setGoal({ ...goal, status: 'paused' }, events);
        } else if (!held && !deferred && this.goalAnswered) {
            this.setGoal({ ...goal, status: 'complete' }, events);
        }
    }

    /*
     * `tool_progress` carries how long the call has run (once per 30 s for a Bash under the CLI's
     * remote gate, or a heartbeat for a slow MCP tool); the start is kept so the client can count on.
     * That gate is `CLAUDE_CODE_REMOTE` or `CLAUDE_CODE_CONTAINER_ID`, never set here since both change other behavior.
     */
    private handleToolProgress(frame: Frame, events: BackendEvent[]): void {
        const elapsed = frame.elapsed_time_seconds;
        const ref = str(frame.tool_use_id);

        if (!ref || typeof elapsed !== 'number' || !Number.isFinite(elapsed) || elapsed < 0) {
            return;
        }

        events.push({ type: 'tool.progress', ref, startedAt: Date.now() - Math.round(elapsed * 1000), description: null });
    }

    private handleUser(frame: Frame, events: BackendEvent[]): void {
        if (this.promptId !== null && frame.uuid === this.promptId) {
            events.push({ type: 'turn.accepted', promptId: this.promptId });
        }

        const message = isRecord(frame.message) ? frame.message : {};
        const content = Array.isArray(message.content) ? message.content : [];

        if (frame.isSynthetic === true && !str(frame.parent_tool_use_id)) {
            const checked = claudeGoalCheck(resultText(message.content), this.goal);

            if (checked !== undefined) {
                this.setGoal(checked, events);
                events.push({ type: 'note', level: 'info', text: `Goal not met yet: ${checked.lastCheck ?? checked.objective}` });
            }
        }

        for (const block of content) {
            if (!isRecord(block) || block.type !== 'tool_result') {
                continue;
            }

            const ref = str(block.tool_use_id);

            if (ref) {
                this.subagentModels.delete(ref);
                const text = resultText(block.content);
                const output = this.agentCalls.delete(ref) ? subagentReport(text) : text;
                const workflow = WORKFLOW_LAUNCHED.exec(output)?.[1];

                if (workflow) {
                    this.workflows.set(workflow, ref);
                    events.push({ type: 'workflow.progress', ref, workflow: { name: null, taskId: workflow, phases: [], agents: [] } });
                }

                if (this.wakeupCalls.delete(ref)) {
                    this.noteWakeup(ref, block.is_error === true ? null : frame.tool_use_result, events);
                }

                if (this.cronCalls.delete(ref) && block.is_error !== true) {
                    this.noteCron(ref, frame.tool_use_result, events);
                }

                const deleted = this.cronDeletes.get(ref);

                if (deleted !== undefined && this.cronDeletes.delete(ref) && block.is_error !== true) {
                    this.endCron(deleted, events);
                }

                const failed = block.is_error === true;

                if (this.answerCalls.has(ref)) {
                    this.rejectedAnswer = failed ? { errors: [output], value: this.answerCalls.get(ref) } : null;
                    this.answerCalls.delete(ref);
                }

                const stopped = failed && this.stoppedTool(frame, ref);
                events.push({ type: 'tool.done', ref, output, state: failed ? 'error' : 'done', ...(stopped ? { stopped } : {}) });
            }
        }
    }

    /*
     * Whether a call that came back as an error was stopped rather than failed, from the `tool_result_meta` Claude
     * Code sends beside the results. A stop reports the running call as `user-rejected`, which a person's own
     * decline reports as well, so that kind counts only in a turn a person stopped.
     */
    private stoppedTool(frame: Frame, ref: string): boolean {
        const metas = Array.isArray(frame.tool_result_meta) ? frame.tool_result_meta : [];
        const meta = metas.find((entry) => isRecord(entry) && entry.id === ref);
        const kind = isRecord(meta) ? meta.non_execution_kind : null;

        return kind === 'interrupted' || kind === 'cancelled' || (kind === 'user-rejected' && this.interrupting);
    }

    /*
     * A `ScheduleWakeup` the CLI took holds its process until the turn it starts: the CLI keeps the wakeup in memory,
     * so a process that ends loses it. A new call replaces the one that waits, and `stop: true` reports `scheduledFor`
     * 0. A failed call clears it as well, since a hold that outlives its wakeup costs more than one lost early.
     */
    private noteWakeup(ref: string, result: unknown, events: BackendEvent[]): void {
        const scheduledFor = isRecord(result) ? result.scheduledFor : null;
        this.endWakeup(events);

        if (typeof scheduledFor !== 'number' || !Number.isFinite(scheduledFor) || scheduledFor <= 0) {
            return;
        }

        this.wakeup = { taskId: scheduledWakeupId(ref, scheduledFor), scheduledFor };
        events.push({ type: 'background.started', taskId: this.wakeup.taskId, ref: null, monitor: true, description: 'Scheduled wakeup' });
    }

    /*
     * A job of `CronCreate` lives only in the CLI's process. A one-shot one holds the process until it fires, under a
     * wakeup's id so the chat shows it and stops it as one; a recurring one holds nothing, and the chat says it ends
     * with the process.
     */
    private noteCron(ref: string, result: unknown, events: BackendEvent[]): void {
        const job = isRecord(result) ? result : {};
        const id = str(job.id);

        if (id === null) {
            return;
        }

        if (job.recurring === true) {
            events.push({ type: 'note', level: 'info', text: RECURRING_JOB_NOTE });

            return;
        }

        const scheduledFor = job.nextFireAt;

        if (typeof scheduledFor !== 'number' || !Number.isFinite(scheduledFor) || scheduledFor <= 0) {
            return;
        }

        const taskId = scheduledWakeupId(ref, scheduledFor);
        this.crons.set(id, { taskId, scheduledFor });
        events.push({ type: 'background.started', taskId, ref: null, monitor: true, description: 'Scheduled task' });
    }

    private endCron(id: string, events: BackendEvent[]): void {
        const job = this.crons.get(id);

        if (job !== undefined) {
            this.crons.delete(id);
            events.push({ type: 'background.ended', taskId: job.taskId });
        }
    }

    /*
     * Ends the one-shot jobs whose time came, which the turn the CLI starts by itself then is; true when one did.
     * Claude Code 2.1.322 fired a one-shot job two seconds after its `nextFireAt`, never before.
     */
    private fireCrons(now: number, events: BackendEvent[]): boolean {
        let fired = false;

        for (const [id, job] of this.crons) {
            if (now >= job.scheduledFor) {
                this.endCron(id, events);
                fired = true;
            }
        }

        return fired;
    }

    private endWakeup(events: BackendEvent[]): void {
        this.earlyWake = false;

        if (this.wakeup !== null) {
            events.push({ type: 'background.ended', taskId: this.wakeup.taskId });
            this.wakeup = null;
        }
    }

    /*
     * A turn that starts once the wakeup's time came is its turn, or one it would have joined. One the CLI starts by
     * itself shortly before may be the wakeup fired early, which only its result tells apart from a task's notification.
     */
    private beginTurn(events: BackendEvent[]): void {
        if (this.turnOpen) {
            return;
        }

        this.turnOpen = true;

        const now = this.now();
        const prompted = this.promptId !== null;
        // A job fires a turn nobody prompted; a person's own prompt leaves it waiting.
        const fired = !prompted && this.fireCrons(now, events);
        const due = this.wakeup !== null && now >= this.wakeup.scheduledFor;

        if (due) {
            this.endWakeup(events);
        }

        // A prompt of the person's that starts after the time took the wakeup along; that turn stays theirs.
        if (!prompted && (fired || due)) {
            events.push({ type: 'turn.wakeup' });
        }

        this.earlyWake = !prompted && !fired && this.wakeup !== null && now >= this.wakeup.scheduledFor - WAKEUP_EARLY_FIRE_MS;
    }

    private handleResult(frame: Frame, events: BackendEvent[]): void {
        this.breakInputs(events);
        this.turnOpen = false;
        const replyRef = this.replyRef;
        this.replyRef = null;
        const rejected = this.rejectedAnswer;
        this.rejectedAnswer = null;
        this.answerCalls.clear();
        // The CLI gave up on the schema, not on the turn: the agent did its work and never put it in the form asked for.
        const gaveUp = frame.subtype === 'error_max_structured_output_retries';
        const failed = !gaveUp && (frame.is_error === true || (typeof frame.subtype === 'string' && frame.subtype.startsWith('error')));

        if (replyRef !== null && !failed) {
            events.push({ type: 'text.final', ref: replyRef });
        }

        const echoed = Array.isArray(frame.user_message_uuids) ? frame.user_message_uuids.filter((value): value is string => typeof value === 'string') : [];
        const origin = str(frame.origin) ?? (isRecord(frame.origin) ? str(frame.origin.kind) : null);

        if (this.earlyWake && origin !== 'task-notification') {
            this.endWakeup(events);
            events.push({ type: 'turn.wakeup' });
        }

        this.earlyWake = false;

        if (
            this.promptId !== null &&
            (echoed.length > 0
                ? !echoed.includes(this.promptId) && !echoed.some((id) => this.steerIds.has(id))
                : origin !== null && origin !== 'human' && origin !== 'user')
        ) {
            if (typeof frame.total_cost_usd === 'number') {
                events.push({ type: 'usage', costUsd: num(frame.total_cost_usd) });
            }

            if (frame.is_error === true) {
                events.push({ type: 'note', level: 'warning', text: 'Claude could not finish a turn in the background. Your message is still waiting.' });
                // What refused that turn says nothing of the person's own.
                this.forgetRefusal();
            }

            return;
        }

        const promptId = this.promptId !== null && echoed.includes(this.promptId) ? this.promptId : null;
        this.promptId = null;

        for (const id of echoed) {
            this.steerIds.delete(id);
        }

        const errors = Array.isArray(frame.errors) ? frame.errors.filter((error): error is string => typeof error === 'string') : [];
        const lastUuid = this.lastUuid;
        this.lastUuid = null;
        const limit = failed ? this.limit([str(frame.result), ...errors].join('\n')) : null;
        const replaceProcess = failed && this.apiError === 'authentication_failed';
        const error = (replaceProcess ? this.loginError : null) ?? errors[0] ?? str(frame.result) ?? `The turn ended with ${str(frame.subtype) ?? 'an error'}`;

        if (limit?.kind !== 'usage') {
            this.refusedResets.clear();
        }

        this.forgetRefusal();

        // A Stop drops the wakeup in the CLI too; a turn that failed on a live process leaves it waiting.
        if (this.interrupting) {
            this.endWakeup(events);
        }

        // Before the turn ends, so whoever settles work on that end already reads where the goal stands.
        this.settleGoal(failed, events);

        events.push({
            type: 'turn.done',
            ...(promptId === null ? {} : { promptId }),
            state: failed ? 'error' : 'done',
            costUsd: num(frame.total_cost_usd),
            ...(failed ? { error } : {}),
            ...(lastUuid === null ? {} : { native: { lastUuid } }),
            ...(limit === null ? {} : { limit }),
            ...(replaceProcess ? { replaceProcess: true } : {}),
            ...(replaceProcess && !API_KEY_ERROR.test(error) ? { signIn: true } : {}),
            ...claudeAnswer(frame, rejected, gaveUp ? error : null)
        });
    }

    private noteRefusal(info: unknown): void {
        if (!isRecord(info) || typeof info.status !== 'string') {
            return;
        }

        this.expireRefusedResets();
        const namedWindow = str(info.rateLimitType);
        const window = namedWindow ?? 'unknown';

        const overageAllowed =
            info.overageStatus === 'allowed' || info.overageStatus === 'allowed_warning' || info.isUsingOverage === true || info.overageInUse === true;

        if (info.status === 'rejected' && !overageAllowed) {
            const resetsAt = typeof info.resetsAt === 'number' ? info.resetsAt * 1000 : NaN;
            const validReset = Number.isFinite(resetsAt) && resetsAt > this.now() && resetsAt < 8.64e15 ? resetsAt : null;
            const reset = validReset ?? (info.resetsAt === undefined && namedWindow ? (this.refusedResets.get(window) ?? null) : null);
            this.refusedWindows.set(window, reset);

            if (namedWindow && reset !== null && reset > this.now()) {
                this.refusedResets.set(window, reset);
            } else {
                this.refusedResets.delete(window);
            }
        } else if (info.status === 'allowed' || info.status === 'allowed_warning' || overageAllowed) {
            this.refusedWindows.delete(window);
            this.refusedResets.delete(window);
        }
    }

    private expireRefusedResets(): void {
        const now = this.now();

        for (const [window, reset] of this.refusedResets) {
            if (reset <= now) {
                this.refusedResets.delete(window);
            }
        }
    }

    /*
     * What stopped a failed turn, in the words of Claude Code 2.1.281: a window of the plan that refused
     * the request or an explicit spent-plan message is a usage limit. A bare `rate_limit` (a 429
     * the plan did not explain) or `overloaded` is a model too busy to answer.
     */
    private limit(message: string): ChatTurnLimit | null {
        if (this.refusedWindows.size > 0) {
            let resetsAt = 0;

            for (const reset of this.refusedWindows.values()) {
                if (reset === null || reset <= this.now()) {
                    return { kind: 'usage' };
                }

                resetsAt = Math.max(resetsAt, reset);
            }

            return { kind: 'usage', resetsAt };
        }

        // The first refusal can name the spent plan before a rate_limit_event supplies its window.
        if (this.apiError === 'rate_limit' && /you(?:'|’)ve hit your (?:5[- ]hour|weekly|session|usage) limit\b/i.test(message)) {
            return { kind: 'usage' };
        }

        if (this.apiError === 'rate_limit' || this.apiError === 'overloaded') {
            return { kind: 'overload' };
        }

        return null;
    }

    private handleControlRequest(frame: Frame, events: BackendEvent[]): void {
        const request = isRecord(frame.request) ? frame.request : {};
        const requestId = str(frame.request_id);

        if (requestId && request.subtype === 'elicitation') {
            this.handleElicitation(requestId, request, events);

            return;
        }

        if (!requestId || request.subtype !== 'can_use_tool') {
            return;
        }

        const toolUseId = str(request.tool_use_id);
        const toolName = str(request.tool_name) ?? 'tool';
        const background = Boolean(str(request.agent_id));

        if (toolName === 'AskUserQuestion') {
            const questions = parseQuestions(request.input);

            if (questions.length === 0) {
                return;
            }

            this.pending.set(requestId, { type: 'question', toolUseId, input: request.input });
            events.push({ type: 'question.requested', requestId, questions, ...(background ? { background: true } : {}) });

            return;
        }

        const suggestions = Array.isArray(request.permission_suggestions) && request.suppress_always_allow_rule !== true ? request.permission_suggestions : [];
        const reason = stripVTControlCharacters(str(request.decision_reason) ?? '').trim();
        this.pending.set(requestId, { type: 'approval', toolUseId, input: request.input ?? {}, suggestions });

        events.push({
            type: 'approval.requested',
            ...(background ? { background: true } : {}),
            requestId,
            ref: toolUseId,
            toolName,
            input: request.input ?? {},
            description: str(request.description),
            ...(reason === '' ? {} : { reason }),
            canAllowAlways: suggestions.length > 0,
            ...(suggestions.length > 0 ? { allowAlways: { label: 'Allow with these rules', description: JSON.stringify(suggestions, null, 2) } } : {})
        });
    }

    /*
     * An MCP server asking the person something. Only a yes or no becomes a card; a form with fields or a link raises
     * nothing, so the backend answers it `cancel` at once (`elicitationRaised`).
     */
    private handleElicitation(requestId: string, request: Frame, events: BackendEvent[]): void {
        if (!isConfirmation(request)) {
            return;
        }

        const message = str(request.message);
        this.pending.set(requestId, { type: 'elicitation' });

        events.push({
            type: 'approval.requested',
            requestId,
            ref: null,
            toolName: str(request.display_name) ?? str(request.mcp_server_name) ?? 'MCP',
            input: {},
            description: [str(request.title), str(request.description), message].filter((line) => line !== null).join('\n') || null,
            canAllowAlways: false
        });
    }

    elicitationRaised(requestId: string): boolean {
        return this.pending.get(requestId)?.type === 'elicitation';
    }

    private textRef(messageId: string, ordinal: number): string {
        return `${messageId}:t${ordinal}`;
    }

    private thinkingRef(messageId: string, ordinal: number): string {
        return `${messageId}:k${ordinal}`;
    }
}
