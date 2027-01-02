import type { ChatApprovalItem, ChatSubagentItem, ChatThinkingItem, ChatToolItem, ModelSelection } from '@adecore/agent-contracts';
import { abortedByMachine, HOST_TASK_ORIGIN, taskIdOfRow } from '@adecore/agent-contracts';
import { formatElapsedShort, formatLocale } from '@adecore/ui/format';
import i18next from 'i18next';
import type { ChatThreadItem, ChatThreadTurn } from '../../chat-sink';
import type { CommandLook, ToolLook, ToolRunCard, ToolRunStep } from '../../host/host';
import type { Look, SubagentBranch, TimelineRow, TurnCounts, TurnStart } from '../../host/timeline-row';
import { waitsOnTheHost } from '../../state/chats';
import { foldedToolsOf, toolsOf } from './card-rows';
import { lookKey, lookRunOf, sentMessageOf } from './command-looks';
import { isImageGeneration } from './generated-image';
import { handbackReportOf } from './handback';
import { gatherLimits, joinLimits, limitFailuresOf, onlyHitLimit, withoutRetryNotices, wokenByRefusal, type LimitRow } from './limit-run';
import { parentOf } from './parent-call';
import { questionCallsOf } from './question-calls';
import { sameItems } from './same-items';
import { switchesSelection } from './selection-switch';
import { taskCallsIn } from './task-calls';
import { todoListOf, todosOf } from './todos';
import { toolEntry, toolSentenceKey } from './tool-catalog';
import { cardStepsOf, runCardOf } from './tool-looks';
import { hasFileChanges, isFileChange, readImagePath, runsInBackground, toolFailed } from './tools';

interface TimelineOptions {
    expandedGroups: ReadonlySet<string>;
    /* The calls a person opened, by item id. */
    openCalls?: ReadonlySet<string>;
    expandedTurns: ReadonlySet<string>;
    expandedSubagents: ReadonlySet<string>;
    activeTurnId: string | null;
    /* Whether items without a turn of their own, as a subagent's are, still get more. */
    running?: boolean;
    /* The settled turns a fork went on after; a thread that cannot fork leaves it out. */
    forkedTurns?: ReadonlySet<string>;
    /* The host's programs drawn as tools of their own, whose runs read as their own sentences. */
    commandLooks?: readonly CommandLook[];
    /* The host's MCP servers drawn as tools of their own, read the same way. */
    toolLooks?: readonly ToolLook[];
    /* Leaves out the tool lines and their groups, while a settled turn still says how long it worked. */
    hideTools?: boolean;
    /* Optional locale keys so callers can pass reactive language/locale values directly into cached derivation. */
    language?: string;
    locale?: string;
}

const TOOL_KINDS = new Set<TimelineRow['kind']>(['work', 'work-group', 'work-live', 'work-card']);

// A generated image is drawn as a tool call but reads as the turn's result, so it stays.
function isToolLine(row: TimelineRow): boolean {
    return TOOL_KINDS.has(row.kind) && !isImageRow(row);
}

function shownRows(rows: TimelineRow[], options: TimelineOptions): TimelineRow[] {
    return options.hideTools === true ? rows.filter((row) => !isToolLine(row)) : rows;
}

/*
 * Tool lines are a list and read as one when they sit tight against each other. Prose and cards are
 * blocks and need room around them, also from each other, so an answer never looks glued to the call
 * above it.
 */
const BLOCK_KINDS = new Set<TimelineRow['kind']>(['assistant', 'report', 'message', 'sent', 'work-card', 'changed-files', 'todos', 'app-card', 'visual']);

export function isBlock(row: TimelineRow): boolean {
    return BLOCK_KINDS.has(row.kind) || isImageRow(row) || (row.kind === 'note' && row.signIn !== undefined);
}

/*
 * The sentence of a run of calls that are all runs of one look: its group's when they share a key,
 * else the look's own; null for any other run, which reads as its calls.
 */
function lookSummary(
    tools: readonly ChatToolItem[],
    looks: readonly CommandLook[] | undefined,
    toolLooks: readonly ToolLook[] | undefined
): { look: Look; summary: string } | null {
    let look: Look | null = null;
    let group: { key: string; sentence(count: number): string } | undefined;
    let sameKey = true;

    for (const tool of tools) {
        const run = lookRunOf(tool, looks, toolLooks);

        if (run === null || (look !== null && run.look !== look)) {
            return null;
        }

        if (look === null) {
            look = run.look;
            group = run.group;
        } else if (run.group?.key !== group?.key) {
            sameKey = false;
        }
    }

    if (look === null) {
        return null;
    }

    if (sameKey && group !== undefined) {
        return { look, summary: group.sentence(tools.length) };
    }

    return look.sentence === undefined ? null : { look, summary: look.sentence(tools.length) };
}

/*
 * A run of calls counted per kind in the order the kinds first came, "4 files, 2 searches", with calls
 * without a word of their own counted together at the end; or the sentence of a look all its calls are runs of.
 */
export function summarizeGroup(tools: readonly ChatToolItem[], looks?: readonly CommandLook[], toolLooks?: readonly ToolLook[]): string {
    const looked = lookSummary(tools, looks, toolLooks);

    if (looked !== null) {
        return looked.summary;
    }

    // Keyed by the sentence, so its place is where the first call of that kind came.
    const counts = new Map<string, { count: number; say(count: number): string }>();

    const add = (key: string, say: (count: number) => string, total?: number): void => {
        const known = counts.get(key);

        if (known === undefined) {
            counts.set(key, { count: total ?? 1, say });
        } else {
            known.count = total ?? known.count + 1;
        }
    };

    const edited = new Set<string>();
    let other = 0;

    for (const tool of tools) {
        const run = lookRunOf(tool, looks, toolLooks);

        if (runsInBackground(tool)) {
            add('agent-chat:group.background', (count) => i18next.t('agent-chat:group.background', { count }));
        } else if (run !== null && 'program' in run.look && run.group !== undefined) {
            // Keyed by the look too, so two looks with a key in common keep their own sentences.
            add(`look:${lookKey(run.look)}:${run.group.key}`, run.group.sentence);
        } else if (failedFileChange(tool)) {
            other += 1;
        } else if (isFileChange(tool.name)) {
            // Counts the files rather than the calls: three edits to one file are one file edited.
            editedPaths(tool).forEach((path) => edited.add(path));
            add('agent-chat:group.edited', (count) => i18next.t('agent-chat:group.edited', { count }), edited.size);
        } else if (readImagePath(tool.name, tool.input) !== null) {
            add('agent-chat:group.images', (count) => i18next.t('agent-chat:group.images', { count }));
        } else if (toolEntry(tool.name)?.grouped === true) {
            const key = toolSentenceKey(tool.name);
            add(key, (count) => i18next.t(key, { count }));
        } else {
            other += 1;
        }
    }

    const parts = [...counts.values()].map(({ count, say }) => say(count));

    if (other > 0) {
        parts.push(i18next.t('agent-chat:group.toolCalls', { count: other }));
    }

    return parts.join(', ');
}

/* A file change that failed or was refused changed nothing: it counts as a call, never as an edit. */
function failedFileChange(tool: ChatToolItem): boolean {
    return isFileChange(tool.name) && tool.state === 'error';
}

/* The files a call changed; a patch names them in its changes alone, and a call that names none counts as one file. */
function editedPaths(tool: ChatToolItem): string[] {
    const path = (tool.input as { file_path?: string })?.file_path;

    if (path !== undefined) {
        return [path];
    }

    return tool.changes === undefined || tool.changes.length === 0 ? [tool.id] : tool.changes.map((change) => change.path);
}

/*
 * What a turn did, for its header. A sub-agent's own work belongs to its row, a hand-back is the report it
 * carries, and the to-do list has a card, so none of the three is a step of the turn.
 */
export function turnCounts(items: readonly ChatThreadItem[], looks?: readonly CommandLook[], toolLooks?: readonly ToolLook[]): TurnCounts {
    const counts: TurnCounts = { steps: 0, thoughts: 0, questions: 0, subagents: 0, tasks: 0, messages: 0, errors: 0 };

    for (const item of items) {
        if (parentOf(item) !== null) {
            continue;
        }

        if (item.kind === 'thinking') {
            counts.thoughts += 1;
        } else if (item.kind === 'question') {
            counts.questions += item.state === 'pending' ? 0 : 1;
        } else if (item.kind === 'note' && item.message !== undefined) {
            counts.messages += 1;
        } else if (item.kind === 'subagent') {
            counts[item.origin === HOST_TASK_ORIGIN ? 'tasks' : 'subagents'] += 1;

            if (item.status === 'failed' && item.stopped !== true) {
                const taskId = taskIdOfRow(item);
                counts.errors += 1;

                if (taskId !== null) {
                    counts.failedTasks = [...(counts.failedTasks ?? []), taskId];
                }
            }
        } else if (item.kind === 'tool' && handbackReportOf(item) === null && todosOf(item) === null) {
            const sent = sentMessageOf(item, looks, toolLooks);

            counts[sent === null ? 'steps' : 'messages'] += 1;
            // A look reads a call that was cut off as a message that failed.
            counts.errors += toolFailed(item) || (sent?.state === 'failed' && item.stopped !== true) ? 1 : 0;
        }
    }

    return counts;
}

const COMMAND_COMPLETED = /^Background command "(.+)" completed\b/s;

/*
 * What a turn nobody asked for is about. The CLI wakes the agent when a background subagent settles
 * and hands over its summary; without one all that is known is that the agent went on by itself.
 */
export function agentTurnLabel(turn: ChatThreadTurn): string {
    // A turn the machine opened with the results of tasks this chat gave; the label is their titles.
    if (turn.taskIds !== undefined && turn.taskIds.length > 0) {
        return turn.taskIds.length === 1 && turn.label
            ? i18next.t('agent-chat:turn.subagentFinished', { label: turn.label })
            : i18next.t('agent-chat:turn.wokenByTask', { count: turn.taskIds.length });
    }

    // A turn the machine opened over a message another node sent. Its label is a sentence of the machine's own, and the message itself names the sender.
    if (turn.messageFrom !== undefined && turn.messageFrom.length > 0) {
        return i18next.t('agent-chat:turn.wokenByMessage', { count: turn.messageFrom.length });
    }

    if (turn.wakeup === true) {
        return i18next.t('agent-chat:turn.wokenByWakeup');
    }

    if (!turn.label) {
        return i18next.t('agent-chat:turn.continued');
    }

    if (turn.taskFailed === true) {
        return i18next.t('agent-chat:turn.subagentFailed', { label: turn.label });
    }

    if (turn.taskToolUseId !== undefined) {
        return i18next.t('agent-chat:turn.subagentFinished', { label: turn.label });
    }

    // Claude Code also wakes the agent for a command, a monitor or a workflow it ran in the background, in a sentence of its own.
    const command = COMMAND_COMPLETED.exec(turn.label)?.[1];

    return command === undefined
        ? i18next.t('agent-chat:turn.backgroundFinished', { label: turn.label })
        : i18next.t('agent-chat:turn.subagentFinished', { label: command });
}

/* Whether the agent went on at a wake-up of its own, not over the work of a task, a sub-agent or a message. */
export function wokeOnItsOwn(turn: ChatThreadTurn): boolean {
    return turn.wakeup === true || (turn.taskToolUseId === undefined && (turn.taskIds ?? turn.messageFrom) === undefined);
}

/* The items of the turn tell a turn a person stopped from one the machine ended after a restart. */
export function turnLabel(turn: ChatThreadTurn, items: readonly ChatThreadItem[] = []): string {
    const duration = formatElapsedShort((turn.endedAt ?? turn.createdAt) - turn.createdAt);

    switch (turn.state) {
        case 'aborted':
            return abortedByMachine(turn, items) ? i18next.t('agent-chat:turn.stopped', { duration }) : i18next.t('agent-chat:turn.youStopped', { duration });
        case 'error':
            return i18next.t('agent-chat:turn.failed', { duration });
        default:
            return i18next.t('agent-chat:turn.worked', { duration });
    }
}

// Deeper than the CLI forwards any call; it also ends a chain of rows that would name each other.
const MAX_NESTING = 8;

const EMPTY_ITEMS: readonly ChatThreadItem[] = [];

interface TurnTrace {
    groupStates: Array<{ id: string; expanded: boolean }>;
    callStates: Array<{ id: string; open: boolean }>;
    subagentStates: Array<{ id: string; expanded: boolean }>;
    subagentChildren: Array<{ toolUseId: string; items: readonly ChatThreadItem[] }>;
}

function branchOf(item: ChatSubagentItem, options: TimelineOptions, children: Map<string, ChatThreadItem[]>, depth = 0, trace?: TurnTrace): SubagentBranch {
    const own = children.get(item.toolUseId) ?? EMPTY_ITEMS;
    const expanded = options.expandedSubagents.has(item.id);

    if (trace !== undefined) {
        trace.subagentChildren.push({ toolUseId: item.toolUseId, items: own });
        trace.subagentStates.push({ id: item.id, expanded });
    }

    return {
        id: item.id,
        item,
        children: own.filter((child) => child.kind !== 'subagent'),
        nested:
            depth >= MAX_NESTING
                ? []
                : own
                      .filter((child): child is ChatSubagentItem => child.kind === 'subagent')
                      .map((child) => branchOf(child, options, children, depth + 1, trace)),
        expanded
    };
}

/* The branch a subagent's row sits in, its own or one it hangs under, anywhere in the thread's rows. */
export function findSubagentBranch(rows: readonly TimelineRow[], toolUseId: string): { index: number; branch: SubagentBranch } | null {
    const search = (branch: SubagentBranch): SubagentBranch | null => {
        if (branch.item.toolUseId === toolUseId) {
            return branch;
        }

        for (const child of branch.nested) {
            const found = search(child);

            if (found) {
                return found;
            }
        }

        return null;
    };

    for (let index = 0; index < rows.length; index++) {
        const row = rows[index]!;
        const branch = row.kind === 'subagent' ? search(row) : null;

        if (branch) {
            return { index, branch };
        }
    }

    return null;
}

/* What each subagent did, keyed by the call that spawned it, in the order it happened. */
function groupChildren(items: ChatThreadItem[]): Map<string, ChatThreadItem[]> {
    const children = new Map<string, ChatThreadItem[]>();

    for (const item of items) {
        const parent = parentOf(item);

        if (parent === null) {
            continue;
        }

        const bucket = children.get(parent);

        if (bucket) {
            bucket.push(item);
        } else {
            children.set(parent, [item]);
        }
    }

    return children;
}

/* The run of calls being gathered, under the thought that led to it. */
interface ToolRun {
    thought: ChatThinkingItem | null;
    tools: ChatToolItem[];
}

const OPEN_BY_ITSELF = ':open';

function openByItself(id: string): string {
    return `${id}${OPEN_BY_ITSELF}`;
}

/* Whether what `toggleId` belongs to stands open until a person closes it, so its id among the toggled ones means closed. */
export function opensByItself(toggleId: string): boolean {
    return toggleId.endsWith(OPEN_BY_ITSELF);
}

function callRow(tool: ChatToolItem, options: TimelineOptions, nested: boolean, holds: string | null = null): TimelineRow {
    return {
        kind: tool.state === 'running' ? 'work-live' : 'work',
        id: tool.id,
        tool,
        ...(nested ? { nested } : {}),
        ...(options.openCalls?.has(tool.id) === true ? { open: true } : {}),
        ...(holds === null ? {} : { holds })
    };
}

/*
 * Draws the run gathered so far. A thought alone and a single call are lines of their own; two calls or more, or
 * a call under a thought, are one line that lists them. A running call counts in that line from its start, so the
 * line stays where it is while calls come and go.
 */
function flushTools(run: ToolRun, rows: TimelineRow[], options: TimelineOptions, trace?: TurnTrace): void {
    const { thought } = run;
    const tools = run.tools.splice(0);
    const [first] = tools;
    run.thought = null;
    trace?.callStates.push(...tools.map(({ id }) => ({ id, open: options.openCalls?.has(id) === true })));

    if (first === undefined) {
        if (thought !== null) {
            rows.push({ kind: 'thinking', id: thought.id, item: thought });
        }

        return;
    }

    if (tools.length === 1 && thought === null) {
        rows.push(callRow(first, options, false));

        return;
    }

    const id = `group-${first.id}`;
    // A call a person opened stays in sight when others join it. A failure does not open the group, whose line counts it.
    // A key per way it opens by itself, so what a person did then never opens it afterwards.
    const opened = tools.filter((tool) => options.openCalls?.has(tool.id) === true);
    const opens = opened.length > 0;
    const toggleId = opens ? openByItself(id) : id;
    const toggled = options.expandedGroups.has(toggleId);
    const expanded = toggled !== opens;
    const looked = lookSummary(tools, options.commandLooks, options.toolLooks);

    const kept = options.expandedGroups.has(id);
    const holder = kept || opened.length > 1 ? undefined : opened[0];

    trace?.groupStates.push({ id: toggleId, expanded: toggled }, { id, expanded: kept });

    rows.push({
        kind: 'work-group',
        id,
        tools,
        summary: looked?.summary ?? summarizeGroup(tools, options.commandLooks, options.toolLooks),
        expanded,
        toggleId,
        ...(looked === null ? {} : { look: looked.look }),
        ...(thought === null ? {} : { thought })
    });

    if (expanded) {
        rows.push(...tools.map((tool) => callRow(tool, options, true, tool === holder ? id : null)));
    }
}

type CardRow = Extract<TimelineRow, { kind: 'work-card' }>;

/* Whether an item leaves no row between the calls of a card. */
function drawsNothing(
    item: ChatThreadItem,
    items: readonly ChatThreadItem[],
    options: TimelineOptions,
    limited: ReadonlyMap<string, LimitRow | null>
): boolean {
    return (
        parentOf(item) !== null ||
        limited.get(item.id) === null ||
        // An answered request to run one of its calls says nothing the card does not, and a turned down one shows there as failed.
        (item.kind === 'approval' && approvesCard(item, items, options))
    );
}

/*
 * The replies no card takes in: the last one before a person spoke again, and the one a settled turn ends on, also
 * when calls came after it.
 */
function standingReplies(items: readonly ChatThreadItem[], settled: boolean): ReadonlySet<string> {
    const standing = new Set<string>();
    let last: string | null = null;
    let lastAnswer: string | null = null;

    const settle = (): void => {
        [last, lastAnswer].forEach((id) => id !== null && standing.add(id));
        last = null;
        lastAnswer = null;
    };

    for (const item of items) {
        if (item.kind === 'user') {
            settle();
        } else if (item.kind === 'assistant' && parentOf(item) === null && item.text.trim() !== '') {
            last = item.id;
            lastAnswer = item.phase === 'commentary' ? lastAnswer : item.id;
        }
    }

    if (settled) {
        settle();
    }

    return standing;
}

/*
 * Whether a card that gathers goes on over an item: plain calls, what the agent said in passing and a request a person
 * allowed. Anything a person has to see, such as an error, a refusal or an answer of some length, stands by itself.
 */
function passes(item: ChatThreadItem, standing: ReadonlySet<string>, options: TimelineOptions): boolean {
    switch (item.kind) {
        case 'tool':
            return (
                item.workflow === undefined &&
                !isImageGeneration(item) &&
                handbackReportOf(item) === null &&
                sentMessageOf(item, options.commandLooks, options.toolLooks) === null &&
                runCardOf(item, options.toolLooks) === null
            );
        case 'assistant':
            return (
                !item.streaming &&
                item.phase !== 'final_answer' &&
                !standing.has(item.id) &&
                !item.ui?.length &&
                !item.text.includes('```') &&
                isShort(item.text)
            );
        case 'approval':
            return item.decision !== 'deny';
        default:
            return false;
    }
}

/* The last call of the run a card draws from `start` on. What follows that call stands under the card, until another call of it comes. */
function endOfCard(
    items: readonly ChatThreadItem[],
    start: number,
    card: ToolRunCard,
    todos: TodosRow | null,
    standing: ReadonlySet<string>,
    options: TimelineOptions,
    limited: ReadonlyMap<string, LimitRow | null>
): number {
    let end = start;

    for (let i = start + 1; i < items.length; i++) {
        const item = items[i]!;

        if (drawsNothing(item, items, options, limited) || item.kind === 'thinking') {
            continue;
        }

        if (item.kind === 'tool' && todosOf(item) !== null) {
            if (item.id === todos?.id) {
                break;
            }
        } else if (item.kind === 'tool' && runCardOf(item, options.toolLooks) === card) {
            end = i;
        } else if (limited.has(item.id) || card.gathers !== true || !passes(item, standing, options)) {
            break;
        }
    }

    return end;
}

/* A run as one card. Thoughts between two calls are steps of it, and anything else between them is the rows it would be outside. */
function cardRowOf(
    items: readonly ChatThreadItem[],
    card: ToolRunCard,
    options: TimelineOptions,
    limited: ReadonlyMap<string, LimitRow | null>,
    trace?: TurnTrace
): CardRow {
    const steps: CardRow['items'] = [];
    const between: NonNullable<CardRow['between']>[number][] = [];
    let passed: ChatThreadItem[] = [];

    for (const item of items) {
        if (drawsNothing(item, items, options, limited)) {
            continue;
        }

        if (item.kind !== 'tool' || runCardOf(item, options.toolLooks) !== card) {
            passed.push(item);

            continue;
        }

        const rows = passed.every((other) => other.kind === 'thinking')
            ? []
            : rowsForItems(
                  passed.filter((other) => other.kind !== 'thinking' || other.text.trim() !== ''),
                  null,
                  options,
                  new Map(),
                  limited,
                  true,
                  trace
              );

        if (rows.length > 0) {
            between.push({ after: steps.at(-1)!.id, rows });
        } else {
            steps.push(...passed.filter((other) => other.kind === 'thinking'));
        }

        steps.push(item);
        passed = [];
    }

    const id = `card-${steps[0]!.id}`;
    // A call a person opened stays in sight when the card goes on over it, as it does in a group. The key names the last
    // of them, so closing the card counts for the calls that were open then and not for one opened later.
    const opened = between
        .flatMap(({ rows }) => rows.flatMap(toolsOf))
        .filter((tool) => options.openCalls?.has(tool.id) === true)
        .at(-1);
    const opens = opened !== undefined;
    const toggleId = opens ? openByItself(`${id}:${opened.id}`) : id;
    const toggled = options.expandedGroups.has(toggleId);
    trace?.groupStates.push({ id: toggleId, expanded: toggled });

    return { kind: 'work-card', id, card, items: steps, expanded: toggled !== opens, toggleId, ...(between.length === 0 ? {} : { between }) };
}

function isImageRow(row: TimelineRow): boolean {
    return (row.kind === 'work' || row.kind === 'work-live') && isImageGeneration(row.tool);
}

type TodosRow = Extract<TimelineRow, { kind: 'todos' }>;

/* The list of a turn. A finished one closes with its turn, and one with steps left stays open. */
function todosRowOf(items: readonly ChatThreadItem[], running: boolean, options: TimelineOptions, trace?: TurnTrace): TodosRow | null {
    const list = todoListOf(items);

    if (list === null) {
        return null;
    }

    const { tool, todos } = list;

    // A key per way it opens by itself, so what a person did to the open list never opens the finished one.
    const closes = !running && todos.every((todo) => todo.state === 'done');
    const toggleId = closes ? tool.id : openByItself(tool.id);
    const toggled = options.expandedGroups.has(toggleId);

    trace?.groupStates.push({ id: toggleId, expanded: toggled });

    return { kind: 'todos', id: tool.id, tool, todos, running, expanded: toggled === closes, toggleId };
}

function rowsForItems(
    items: ChatThreadItem[],
    todos: TodosRow | null,
    options: TimelineOptions,
    children: Map<string, ChatThreadItem[]>,
    limited: ReadonlyMap<string, LimitRow | null>,
    settled: boolean,
    trace?: TurnTrace
): TimelineRow[] {
    const rows: TimelineRow[] = [];
    const work: ToolRun = { thought: null, tools: [] };
    const standing = standingReplies(items, settled);

    const flush = (): void => flushTools(work, rows, options, trace);

    for (let i = 0; i < items.length; i++) {
        const item = items[i]!;

        if (parentOf(item) !== null) {
            continue;
        }

        const refused = limited.get(item.id);

        if (refused === null) {
            continue;
        }

        if (refused !== undefined) {
            flush();
            const previous = rows.at(-1);

            if (previous?.kind === 'limit') {
                rows[rows.length - 1] = joinLimits(previous, refused);
            } else {
                rows.push(refused);
            }

            continue;
        }

        if (item.kind === 'tool' && todosOf(item) !== null) {
            if (item.id === todos?.id) {
                flush();
                rows.push(todos);
            }

            continue;
        }

        // Without tool lines there is no card either, and a thought between two calls stands by itself.
        const card = item.kind === 'tool' && options.hideTools !== true ? runCardOf(item, options.toolLooks) : null;

        if (card !== null) {
            flush();
            const end = endOfCard(items, i, card, todos, standing, options, limited);
            rows.push(cardRowOf(items.slice(i, end + 1), card, options, limited, trace));
            i = end;

            continue;
        }

        // An answered request to run a call of a card shows in that card.
        if (options.hideTools !== true && item.kind === 'approval' && approvesCard(item, items, options)) {
            continue;
        }

        const report = handbackReportOf(item);
        const sent = item.kind === 'tool' ? sentMessageOf(item, options.commandLooks, options.toolLooks) : null;

        if (item.kind === 'tool' && sent !== null) {
            flush();
            rows.push({ kind: 'sent', id: item.id, tool: item, sent });

            continue;
        }

        if (item.kind === 'tool' && item.workflow !== undefined) {
            flush();
            rows.push({ kind: 'workflow', id: item.id, tool: item, workflow: item.workflow });

            continue;
        }

        if (item.kind === 'tool' && isImageGeneration(item)) {
            const thought = item.state === 'running' && work.tools.length === 0 ? work.thought : null;

            if (thought !== null) {
                work.thought = null;
            }

            flush();

            rows.push(
                item.state === 'running'
                    ? { kind: 'work-live', id: item.id, tool: item, ...(thought === null ? {} : { thought }) }
                    : { kind: 'work', id: item.id, tool: item }
            );

            continue;
        }

        if (item.kind === 'tool' && report === null) {
            work.tools.push(item);

            continue;
        }

        if (report !== null) {
            flush();
            rows.push({ kind: 'report', id: item.id, text: report });

            continue;
        }

        flush();

        switch (item.kind) {
            case 'subagent':
                rows.push({ kind: 'subagent', ...branchOf(item, options, children, 0, trace) });

                break;
            case 'user':
                rows.push({ kind: 'user', id: item.id, item });

                break;
            case 'assistant':
                if (item.text.trim() !== '' || item.streaming) {
                    rows.push({ kind: 'assistant', id: item.id, item });
                }

                break;
            case 'thinking':
                // Held until the next item says whether calls follow it. Without words, or without the tool lines, there is nothing for it to be the title of.
                if (item.text.trim() !== '' && !item.streaming && options.hideTools !== true) {
                    work.thought = item;
                } else {
                    rows.push({ kind: 'thinking', id: item.id, item });
                }

                break;
            case 'approval':
                // A pending one sits on the composer; only its outcome belongs in the transcript.
                if (item.decision !== 'pending') {
                    rows.push({ kind: 'approval', id: item.id, item });
                }

                break;
            case 'question':
                if (item.state !== 'pending') {
                    rows.push({ kind: 'question', id: item.id, item });
                }

                break;
            case 'note':
                if (item.message !== undefined) {
                    rows.push({ kind: 'message', id: item.id, message: item.message, createdAt: item.createdAt });
                } else {
                    rows.push({
                        kind: 'note',
                        id: item.id,
                        level: item.level,
                        text: item.text,
                        ...(item.from === undefined ? {} : { from: item.from }),
                        ...(item.said === undefined ? {} : { said: item.said, createdAt: item.createdAt }),
                        ...(item.stops === undefined ? {} : { stops: item.stops }),
                        ...(item.signIn === undefined ? {} : { signIn: item.signIn }),
                        ...((item.mcpServers ?? []).length === 0 ? {} : { stays: true })
                    });
                }

                break;
            case 'compaction':
                rows.push({
                    kind: 'compaction',
                    id: item.id,
                    preTokens: item.preTokens,
                    ...(item.postTokens === undefined ? {} : { postTokens: item.postTokens })
                });

                break;
            case 'secret':
                rows.push({ kind: 'secret', id: item.id, item });

                break;
            case 'unknown':
                rows.push({ kind: 'unknown', id: item.id, item, waits: waitsOnTheHost(item) });

                break;
            case 'turn':
                break;
        }
    }

    flush();

    return rows;
}

/* The last run of a thread that a card draws, by the id of its row. */
export function latestCardOf(rows: readonly TimelineRow[]): string | null {
    return rows.findLast((row) => row.kind === 'work-card')?.id ?? null;
}

function approvesCard(approval: ChatApprovalItem, items: readonly ChatThreadItem[], options: TimelineOptions): boolean {
    return (
        approval.toolUseId !== null &&
        items.some(
            (item) => item.kind === 'tool' && item.toolUseId === approval.toolUseId && parentOf(item) === null && runCardOf(item, options.toolLooks) !== null
        )
    );
}

/* The card of a settled turn: the checkpoint diff when the host took one, else what the tool calls carry. */
function changedFilesRow(turn: ChatThreadTurn, items: ChatThreadItem[]): TimelineRow | null {
    const edits = items.filter(
        (item): item is ChatToolItem => item.kind === 'tool' && item.state === 'done' && isFileChange(item.name) && hasFileChanges(item)
    );

    const diff = turn.checkpointDiff ?? null;
    const empty = diff === null ? edits.length === 0 : diff.files.length === 0;

    if (empty) {
        return null;
    }

    const moved = turn.checkpointHead !== undefined && turn.checkpointHeadAfter !== undefined && turn.checkpointHead !== turn.checkpointHeadAfter;

    return {
        kind: 'changed-files',
        id: `files-${turn.id}`,
        turnId: turn.id,
        tools: edits,
        diff,
        checkpoint: turn.checkpoint !== undefined,
        ...(moved ? { baseMoved: { from: turn.checkpointHead!, to: turn.checkpointHeadAfter! } } : {}),
        ...(turn.checkpointDiffRef ? { heldBack: true } : {})
    };
}

type AssistantRow = Extract<TimelineRow, { kind: 'assistant' }>;

// Under this many characters a closing reply reads as a wrap-up, as "Watching #3." or "The review above is complete." do.
const WRAP_UP_LENGTH = 200;

function isReply(row: TimelineRow): row is AssistantRow {
    return row.kind === 'assistant' && row.item.text.trim() !== '' && row.item.phase !== 'commentary';
}

function isShort(text: string): boolean {
    return text.trim().length < WRAP_UP_LENGTH;
}

function isWrapUp(row: AssistantRow): boolean {
    return isShort(row.item.text);
}

/*
 * The replies a settled turn keeps in sight. The closing answer is the last reply the CLI marked as the turn's final
 * answer, else the last reply, also when housekeeping calls came after it. A short closing reply wraps up what came
 * before, so the last longer reply before it stays in sight as well.
 */
function closingReplies(rows: readonly TimelineRow[]): AssistantRow[] {
    const replies = rows.filter(isReply);
    const finals = replies.filter((row) => row.item.phase === 'final_answer');
    const candidates = finals.length > 0 ? finals : replies;
    const closing = candidates.at(-1);

    if (closing === undefined) {
        return [];
    }

    const answer = isWrapUp(closing) ? candidates.slice(0, -1).findLast((row) => !isWrapUp(row)) : undefined;

    return answer === undefined ? [closing] : [answer, closing];
}

/*
 * What stays in sight below the closing answer: notes, images, and a call the person turned down with its denial, as an
 * agent that stops on a refusal leaves them.
 */
function trailingRows(rows: readonly TimelineRow[]): Set<TimelineRow> {
    const refused = new Set(
        rows.flatMap((row) => (row.kind === 'approval' && row.item.decision === 'deny' && row.item.toolUseId !== null ? [row.item.toolUseId] : []))
    );

    return new Set(
        rows.filter(
            (row) =>
                row.kind === 'note' ||
                row.kind === 'limit' ||
                isImageRow(row) ||
                (row.kind === 'approval' && row.item.decision === 'deny') ||
                (row.kind === 'work' && refused.has(row.tool.toolUseId)) ||
                (row.kind === 'work-group' && row.tools.length === 1 && refused.has(row.tools[0]!.toolUseId))
        )
    );
}

/*
 * Where the work of a turn starts: after what a person said last, since steering splits the conversation and
 * earlier responses keep their place above it, and after the messages of other nodes that opened the turn.
 * A message that comes in later is part of the work.
 */
function workStart(items: readonly ChatThreadItem[]): number {
    let start = items.findLastIndex((item) => item.kind === 'user') + 1;

    for (let item = items[start]; item?.kind === 'note' && (item.message !== undefined || item.said === true); item = items[start]) {
        start += 1;
    }

    return start;
}

/* Marks what others said before the work starts, which opens a turn the way a person's message does. */
function openingWords(rows: readonly TimelineRow[]): TimelineRow[] {
    return rows.map((row) => (row.kind === 'message' || (row.kind === 'note' && row.said === true) ? { ...row, opens: true } : row));
}

interface TurnChunk {
    turnId: string | null;
    items: ChatThreadItem[];
}

/* Items grouped by turn, in order of first appearance; runs of turnless items keep their place. */
export function chunksByTurn(items: readonly ChatThreadItem[]): TurnChunk[] {
    const chunks: TurnChunk[] = [];
    const byTurn = new Map<string, ChatThreadItem[]>();

    for (const item of items) {
        if (item.turnId === null) {
            const last = chunks.at(-1);

            if (last?.turnId === null) {
                last.items.push(item);
            } else {
                chunks.push({ turnId: null, items: [item] });
            }

            continue;
        }

        let bucket = byTurn.get(item.turnId);

        if (!bucket) {
            bucket = [];
            byTurn.set(item.turnId, bucket);
            chunks.push({ turnId: item.turnId, items: bucket });
        }

        bucket.push(item);
    }

    return chunks;
}

function opensUnderItsMessages(turn: ChatThreadTurn, rows: readonly TimelineRow[]): boolean {
    const from = turn.messageFrom ?? [];

    if (from.length === 0) {
        return false;
    }

    const senders = new Set<string>();

    for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i]!;

        if (row.kind !== 'message') {
            break;
        }

        senders.add(row.message.from);
    }

    return from.every((id) => senders.has(id));
}

/* What right above a turn already says why the agent went on: the messages that woke it, or the line of a limit when the turn joins that. */
type ToldBy = 'messages' | 'limit' | null;

function openingRows(turnId: string, turn: ChatThreadTurn | undefined, previousSelection: ModelSelection | null, told: boolean): TimelineRow[] {
    const rows: TimelineRow[] = [];

    if (turn?.selection !== undefined && previousSelection !== null && switchesSelection(previousSelection, turn.selection)) {
        rows.push({ kind: 'selection-switch', id: `switch-${turnId}`, from: previousSelection, to: turn.selection });
    }

    if (turn?.origin === 'agent' && !told) {
        // The agent started this one itself, so there is no message of the person to show above it.
        rows.push({ kind: 'turn-start', id: `start-${turnId}`, turn, label: agentTurnLabel(turn) });
    }

    return rows;
}

/* Why the agent went on, on a header that took in the line that says so. */
export function startOf(row: TimelineRow): TurnStart | undefined {
    return row.kind === 'turn-fold' || row.kind === 'working' ? row.start : undefined;
}

/*
 * The line of why the agent went on, taken into the header of its work right under it, so the turn
 * opens on one line. Words the agent said before it started working keep the two apart.
 */
function joinStart(rows: TimelineRow[]): TimelineRow[] {
    const index = rows.findIndex((row) => row.kind === 'turn-start');
    const start = rows[index];
    const header = rows[index + 1];

    if (start?.kind !== 'turn-start' || (header?.kind !== 'turn-fold' && header?.kind !== 'working')) {
        return rows;
    }

    return [...rows.slice(0, index), { ...header, start: { turn: start.turn, label: start.label } }, ...rows.slice(index + 2)];
}

/* What a turn draws rows of. */
function conversationOf(chunkItems: readonly ChatThreadItem[], toolLooks: readonly ToolLook[] | undefined): ChatThreadItem[] {
    const asked = questionCallsOf(chunkItems);
    const delegated = taskCallsIn(chunkItems, toolLooks);

    return chunkItems.filter((item) => item.kind !== 'turn' && !asked.has(item.id) && !delegated.has(item.id));
}

/*
 * The calls of a thread that draw no line because the rows of the tasks they opened say it all, by item id, each
 * with the id of the row that stands for it.
 */
export function taskCallsOf(items: readonly ChatThreadItem[], toolLooks: readonly ToolLook[] | undefined): ReadonlyMap<string, string> {
    return new Map(chunksByTurn(items).flatMap((chunk) => [...taskCallsIn(chunk.items, toolLooks)]));
}

const NOTHING_OPEN: ReadonlySet<string> = new Set();
const NONE_LIMITED: ReadonlyMap<string, LimitRow | null> = new Map();

/* The runs of a thread that a card draws, folded turns included, each as the steps its card gets. */
export function cardRunsOf(items: readonly ChatThreadItem[], toolLooks: readonly ToolLook[] | undefined): ToolRunStep[][] {
    const options: TimelineOptions = {
        expandedGroups: NOTHING_OPEN,
        expandedTurns: NOTHING_OPEN,
        expandedSubagents: NOTHING_OPEN,
        activeTurnId: null,
        toolLooks
    };

    return chunksByTurn(items).flatMap((chunk) => {
        const conversation = conversationOf(chunk.items, toolLooks);
        const settled = chunk.items.every((item) => item.kind !== 'turn' || item.state !== 'running');
        const rows = rowsForItems(conversation, todosRowOf(conversation, false, options), options, new Map(), NONE_LIMITED, settled);

        return rows.flatMap((row) => (row.kind === 'work-card' ? [cardStepsOf(row.items, toolLooks)] : []));
    });
}

function deriveActiveChunk(
    turnId: string,
    turn: ChatThreadTurn | undefined,
    chunkItems: ChatThreadItem[],
    previousSelection: ModelSelection | null,
    toldBy: ToldBy,
    active: boolean,
    options: TimelineOptions,
    children: Map<string, ChatThreadItem[]>
): TimelineRow[] {
    const rows = openingRows(turnId, turn, previousSelection, toldBy === 'messages');
    const conversation = conversationOf(chunkItems, options.toolLooks);

    const live = active || (turn === undefined && options.running === true);
    const todos = todosRowOf(conversation, live, options);
    const start = active ? workStart(conversation) : 0;
    const work = conversation.slice(start);
    const limited = limitFailuresOf(turn, conversation);

    rows.push(...openingWords(shownRows(rowsForItems(conversation.slice(0, start), todos, options, children, limited, !live), options)));

    if (active) {
        rows.push({
            kind: 'working',
            id: `working-${turnId}`,
            turnId,
            startedAt: turn?.createdAt ?? chunkItems[0]?.createdAt ?? Date.now(),
            counts: turnCounts(work, options.commandLooks, options.toolLooks)
        });
    }

    rows.push(...shownRows(rowsForItems(work, todos, options, children, limited, !live), options));

    return joinStart(rows);
}

function deriveSettledTurn(
    turnId: string,
    turn: ChatThreadTurn,
    chunkItems: ChatThreadItem[],
    previousSelection: ModelSelection | null,
    toldBy: ToldBy,
    options: TimelineOptions,
    children: Map<string, ChatThreadItem[]>,
    trace: TurnTrace
): TimelineRow[] {
    const conversation = conversationOf(chunkItems, options.toolLooks);
    const limited = limitFailuresOf(turn, conversation);

    const todos = todosRowOf(conversation, false, options, trace);

    const start = workStart(conversation);
    const rest = conversation.slice(start);
    const refused = onlyHitLimit(turn, rest, limited);
    const told = toldBy === 'messages' || (refused && toldBy === 'limit');
    const rows = openingRows(turnId, turn, previousSelection, told);
    rows.push(...openingWords(shownRows(rowsForItems(conversation.slice(0, start), todos, options, children, limited, true, trace), options)));
    // A turn the host took up again keeps the messages and tasks of the one before it, and its header names those first.
    const headedByLabel = turn.origin === 'agent' && Boolean(turn.label) && (turn.messageFrom ?? []).length === 0 && (turn.taskIds ?? []).length === 0;
    const saysRetry = refused && (toldBy === 'limit' || headedByLabel);
    const drawn = saysRetry ? withoutRetryNotices(rest, limited) : { work: rest, limited };
    const work = rowsForItems(drawn.work, todos, options, children, drawn.limited, true, trace);
    // The closing answer stays visible; the work after the last input folds behind the header.
    // A turn the machine ended mid-call has no closing answer, but what it last said is still the most a person can read of it.
    const cutShort = turn.state === 'aborted' && abortedByMachine(turn, chunkItems);
    const lastSaid = cutShort ? work.findLast((row) => row.kind === 'assistant') : undefined;
    const replies = closingReplies(work);
    const kept: TimelineRow[] = replies.length === 0 && lastSaid !== undefined ? [lastSaid] : replies;
    const last = kept.at(-1);
    const trailing = last === undefined ? new Set<TimelineRow>() : trailingRows(work.slice(work.indexOf(last) + 1));
    // A turn that failed before it said anything has only its error to show, so that one is not folded away.
    const failure = turn.state === 'error' && last === undefined ? work.findLast((row) => row.kind === 'note' && row.level === 'error') : undefined;

    // Images and subagents remain a turn's visible result, and a workflow may still be running after its turn ends.
    // A compaction is never folded away, so a turn that only compacted shows its divider and no fold.
    const visible = (row: TimelineRow): boolean =>
        // Such a turn has no header to open.
        refused ||
        kept.includes(row) ||
        trailing.has(row) ||
        row === failure ||
        (row.kind === 'note' && row.stays === true) ||
        // A turn the limit stopped shows so, also when it had said something before.
        (row.kind === 'limit' && row.failures.some((failure) => failure.turn !== undefined)) ||
        isImageRow(row) ||
        row.kind === 'compaction' ||
        row.kind === 'todos' ||
        row.kind === 'subagent' ||
        (row.kind === 'workflow' && row.tool.state === 'running');

    const hidden = work.filter((row) => !visible(row));
    // With the tool lines left out, a turn that only ran tools has nothing behind its fold to open.
    const folded = shownRows(hidden, options);
    const expandable = folded.length > 0;
    const expanded = expandable && options.expandedTurns.has(turnId);
    const shows = (row: TimelineRow): boolean => visible(row) || (expanded && !(options.hideTools === true && isToolLine(row)));

    // A turn that ended badly says so, also when nothing is behind its header.
    if (!refused && (hidden.length > 0 || turn.state !== 'done')) {
        rows.push({
            kind: 'turn-fold',
            id: `fold-${turnId}`,
            turn,
            label: turnLabel(turn, chunkItems),
            counts: turnCounts(rest, options.commandLooks, options.toolLooks),
            tools: foldedToolsOf(folded),
            hiddenCount: hidden.length,
            expanded,
            expandable
        });
    }

    // The fold counts the tool lines it would hide, so a turn of only tools still says how long it worked.
    const shown = work.filter(shows);
    // Last of the turn, so it stands beside the failures that came right after and gathers them.
    const stoppedOn = shown.at(-1)?.kind === 'limit' ? shown.pop() : undefined;
    rows.push(...shown);
    const changed = changedFilesRow(turn, conversation);

    if (changed) {
        rows.push(changed);
    }

    if (options.forkedTurns?.has(turnId) === true) {
        rows.push({ kind: 'forks', id: `forks-${turnId}`, turnId });
    }

    if (stoppedOn !== undefined) {
        rows.push(stoppedOn);
    }

    return joinStart(rows);
}

/* The whole thread as rows; items without a turn (older records) are shown as they are. */
export function deriveTimelineRows(items: ChatThreadItem[], options: TimelineOptions): TimelineRow[] {
    return createTimelineDeriver()(items, options);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null) {
        return false;
    }

    const prototype = Object.getPrototypeOf(value);

    return prototype === Object.prototype || prototype === null;
}

/* Equal all the way down; an item the store left alone is the same object, so a row is compared without opening it. */
function sameValue(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) {
        return true;
    }

    if (Array.isArray(left)) {
        return Array.isArray(right) && left.length === right.length && left.every((value, index) => sameValue(value, right[index]));
    }

    if (!isPlainObject(left) || !isPlainObject(right)) {
        return false;
    }

    const keys = Object.keys(left);

    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]));
}

/*
 * `next`, with every row that holds what the row of the same id in `previous` held swapped for that
 * row, and `previous` itself when nothing changed. Deriving the rows makes every row anew, so without
 * this one tool that starts would draw every row of the thread again.
 */
export function keepUnchangedRows(previous: TimelineRow[], next: TimelineRow[]): TimelineRow[] {
    const byId = new Map(previous.map((row) => [row.id, row]));
    let changed = previous.length !== next.length;

    const kept = next.map((row, index) => {
        const before = byId.get(row.id);
        const keep = before !== undefined && sameValue(before, row) ? before : row;

        if (keep !== previous[index]) {
            changed = true;
        }

        return keep;
    });

    return changed ? kept : previous;
}

/* A `keepUnchangedRows` that remembers the rows it handed out last, for a thread that derives its rows again. */
export function createRowKeeper(): (rows: TimelineRow[]) => TimelineRow[] {
    let kept: TimelineRow[] = [];

    return (rows) => {
        kept = keepUnchangedRows(kept, rows);

        return kept;
    };
}

interface CachedTurn {
    items: readonly ChatThreadItem[];
    previousSelection: ModelSelection | null;
    toldBy: ToldBy;
    expandedTurn: boolean;
    forked: boolean;
    hideTools: boolean;
    commandLooks: readonly CommandLook[] | undefined;
    toolLooks: readonly ToolLook[] | undefined;
    language: string | undefined;
    locale: string;
    groupStates: ReadonlyArray<{ id: string; expanded: boolean }>;
    callStates: ReadonlyArray<{ id: string; open: boolean }>;
    subagentStates: ReadonlyArray<{ id: string; expanded: boolean }>;
    subagentChildren: ReadonlyArray<{ toolUseId: string; items: readonly ChatThreadItem[] }>;
    rows: TimelineRow[];
}

function cachedTurnMatches(
    cached: CachedTurn,
    chunkItems: readonly ChatThreadItem[],
    previousSelection: ModelSelection | null,
    hasSelection: boolean,
    toldBy: ToldBy,
    options: TimelineOptions,
    children: Map<string, ChatThreadItem[]>,
    turnId: string,
    language: string | undefined,
    locale: string
): boolean {
    if (
        (hasSelection && !sameValue(cached.previousSelection, previousSelection)) ||
        cached.toldBy !== toldBy ||
        cached.expandedTurn !== options.expandedTurns.has(turnId) ||
        cached.forked !== (options.forkedTurns?.has(turnId) === true) ||
        cached.hideTools !== (options.hideTools === true) ||
        cached.commandLooks !== options.commandLooks ||
        cached.toolLooks !== options.toolLooks ||
        cached.language !== language ||
        cached.locale !== locale ||
        !sameItems(cached.items, chunkItems)
    ) {
        return false;
    }

    for (const entry of cached.groupStates) {
        if (options.expandedGroups.has(entry.id) !== entry.expanded) {
            return false;
        }
    }

    for (const entry of cached.callStates) {
        if ((options.openCalls?.has(entry.id) === true) !== entry.open) {
            return false;
        }
    }

    for (const entry of cached.subagentStates) {
        if (options.expandedSubagents.has(entry.id) !== entry.expanded) {
            return false;
        }
    }

    for (const entry of cached.subagentChildren) {
        if (!sameItems(entry.items, children.get(entry.toolUseId) ?? EMPTY_ITEMS)) {
            return false;
        }
    }

    return true;
}

function keepChunkRows(next: TimelineRow[], primary: ReadonlyMap<string, TimelineRow>, fallback?: ReadonlyMap<string, TimelineRow>): TimelineRow[] {
    if (primary.size === 0 && (fallback === undefined || fallback.size === 0)) {
        return next;
    }

    return next.map((row) => {
        const before = primary.get(row.id) ?? fallback?.get(row.id);

        return before !== undefined && sameValue(before, row) ? before : row;
    });
}

/*
 * Stateful row derivation that caches each settled turn by its inputs and preserves row object
 * identity across calls, so structural events in a live turn skip recomputing earlier turns.
 */
export function createTimelineDeriver(): (items: ChatThreadItem[], options: TimelineOptions) => TimelineRow[] {
    const turnCache = new Map<string, CachedTurn>();
    let uncachedById = new Map<string, TimelineRow>();
    let previousRows: TimelineRow[] = [];

    return (items, options) => {
        const rows: TimelineRow[] = [];
        const children = groupChildren(items);
        const seenTurns = new Set<string>();
        const nextUncached = new Map<string, TimelineRow>();
        const language = options.language ?? i18next.language;
        const locale = options.locale ?? formatLocale();
        let selection: ModelSelection | null = null;

        for (const chunk of chunksByTurn(items)) {
            if (chunk.turnId === null) {
                const conversation = conversationOf(chunk.items, options.toolLooks);
                const todos = todosRowOf(conversation, options.running === true, options);
                const limited = limitFailuresOf(undefined, conversation);
                const shown = shownRows(rowsForItems(conversation, todos, options, children, limited, options.running !== true), options);
                const kept = keepChunkRows(openingWords(shown), uncachedById);

                for (const row of kept) {
                    nextUncached.set(row.id, row);
                    rows.push(row);
                }

                continue;
            }

            const turnId = chunk.turnId;
            const turn = chunk.items.find((item): item is ChatThreadTurn => item.kind === 'turn');
            const previousSelection = selection;
            const switches = turn?.selection !== undefined && previousSelection !== null && switchesSelection(previousSelection, turn.selection);

            // A turn without a selection (older ones, or one the CLI started on its own) compares the next with the one before it.
            if (turn?.selection !== undefined) {
                selection = turn.selection;
            }

            // A turn a message opened needs no line of its own when that message stands right above it.
            const woken = !switches && turn?.origin === 'agent';
            const toldBy: ToldBy = !woken
                ? null
                : opensUnderItsMessages(turn, rows)
                  ? 'messages'
                  : turn.limit !== undefined && wokenByRefusal(turn, chunk.items, rows, items)
                    ? 'limit'
                    : null;
            const active = turnId === options.activeTurnId || turn?.state === 'running';

            if (!turn || active) {
                const prior = turnCache.get(turnId);
                const priorTurn = prior === undefined ? undefined : new Map(prior.rows.map((row) => [row.id, row]));
                const kept = keepChunkRows(
                    deriveActiveChunk(turnId, turn, chunk.items, previousSelection, toldBy, active, options, children),
                    uncachedById,
                    priorTurn
                );

                for (const row of kept) {
                    nextUncached.set(row.id, row);
                    rows.push(row);
                }

                continue;
            }

            seenTurns.add(turnId);
            const cached = turnCache.get(turnId);
            const hasSelection = turn.selection !== undefined;

            if (
                cached !== undefined &&
                cachedTurnMatches(cached, chunk.items, previousSelection, hasSelection, toldBy, options, children, turnId, language, locale)
            ) {
                rows.push(...cached.rows);

                continue;
            }

            const trace: TurnTrace = { groupStates: [], callStates: [], subagentStates: [], subagentChildren: [] };
            const raw = deriveSettledTurn(turnId, turn, chunk.items, previousSelection, toldBy, options, children, trace);
            const kept =
                cached === undefined ? keepChunkRows(raw, uncachedById) : keepChunkRows(raw, new Map(cached.rows.map((row) => [row.id, row])), uncachedById);

            turnCache.set(turnId, {
                items: chunk.items,
                previousSelection: hasSelection ? previousSelection : null,
                toldBy,
                expandedTurn: options.expandedTurns.has(turnId),
                forked: options.forkedTurns?.has(turnId) === true,
                hideTools: options.hideTools === true,
                commandLooks: options.commandLooks,
                toolLooks: options.toolLooks,
                language,
                locale,
                groupStates: trace.groupStates,
                callStates: trace.callStates,
                subagentStates: trace.subagentStates,
                subagentChildren: trace.subagentChildren,
                rows: kept
            });

            rows.push(...kept);
        }

        for (const turnId of turnCache.keys()) {
            if (!seenTurns.has(turnId)) {
                turnCache.delete(turnId);
            }
        }

        uncachedById = nextUncached;
        const gathered = gatherLimits(rows, items, options.expandedGroups);
        // Gathering makes the rows of a run anew, after the caches of the turns they come from.
        const drawn = gathered === rows ? rows : keepUnchangedRows(previousRows, gathered);

        if (sameItems(drawn, previousRows)) {
            return previousRows;
        }

        previousRows = drawn;

        return drawn;
    };
}
