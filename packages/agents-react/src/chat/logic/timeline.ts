import type { ChatApprovalItem, ChatSubagentItem, ChatThinkingItem, ChatToolItem, ModelSelection } from '@adecore/agent-contracts';
import { abortedByMachine } from '@adecore/agent-contracts';
import { formatElapsedShort, formatLocale } from '@adecore/ui/format';
import i18next from 'i18next';
import type { ChatThreadItem, ChatThreadTurn } from '../../chat-sink';
import type { CommandLook, ToolLook, ToolRunCard } from '../../host/host';
import type { Look, SubagentBranch, TimelineRow } from '../../host/timeline-row';
import { waitsOnTheHost } from '../../state/chats';
import { lookKey, lookRunOf, sentMessageOf } from './command-looks';
import { isImageGeneration } from './generated-image';
import { handbackReportOf } from './handback';
import { sameItems } from './same-items';
import { switchesSelection } from './selection-switch';
import { todosOf } from './todos';
import { toolEntry, toolSentenceKey } from './tool-catalog';
import { runCardOf } from './tool-looks';
import { hasFileChanges, isFileChange } from './tools';

interface TimelineOptions {
    expandedGroups: ReadonlySet<string>;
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
 * A turn runs in two rhythms. The tool lines are a list and read as one when they sit tight
 * against each other; prose and cards are blocks and need room around them. Where the two meet,
 * the block gap marks the seam, so an answer never looks glued to the call above it.
 */
const BLOCK_KINDS = new Set<TimelineRow['kind']>([
    'assistant',
    'report',
    'sent',
    'thinking',
    'work-card',
    'changed-files',
    'todos',
    'compaction',
    'selection-switch',
    'app-card',
    'visual'
]);

export function isBlock(row: TimelineRow): boolean {
    return BLOCK_KINDS.has(row.kind) || isImageRow(row);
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

/* "Read 4 files", "Ran 2 commands", "12 tool calls" when the run mixes kinds, or the sentence of a look all its calls are runs of. */
export function summarizeGroup(tools: ChatToolItem[], looks?: readonly CommandLook[], toolLooks?: readonly ToolLook[]): string {
    const looked = lookSummary(tools, looks, toolLooks);

    if (looked !== null) {
        return looked.summary;
    }

    const names = new Set(tools.map((tool) => tool.name));
    const only = names.size === 1 ? tools[0]!.name : null;
    const failed = tools.filter(failedFileChange);

    if (only !== null && toolEntry(only)?.grouped === true && failed.length === 0) {
        return i18next.t(toolSentenceKey(only), { count: tools.length });
    }

    // Counts the files rather than the calls: three edits to one file are one file edited.
    if (tools.every((tool) => isFileChange(tool.name)) && failed.length < tools.length) {
        const paths = new Set(tools.filter((tool) => !failedFileChange(tool)).flatMap(editedPaths));

        return i18next.t('agent-chat:group.edited', { count: paths.size });
    }

    if (only !== null) {
        return i18next.t('agent-chat:group.calls', { name: only, count: tools.length });
    }

    return i18next.t('agent-chat:group.toolCalls', { count: tools.length });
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
 * What a folded turn did, a sentence per kind of call in the order it first came: "Read 11 files",
 * "Searched 2 patterns". Every file change reads as one sentence, and calls without a sentence of
 * their own are counted together at the end.
 */
export function summarizeTurn(tools: readonly ChatToolItem[], looks?: readonly CommandLook[], toolLooks?: readonly ToolLook[]): string[] {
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
        const group = run?.group;
        const sent = sentMessageOf(tool, looks, toolLooks);

        if (sent !== null && sent.state !== 'failed') {
            add('agent-chat:group.sent', (count) => i18next.t('agent-chat:group.sent', { count }));
        } else if (sent !== null) {
            other += 1;
        } else if (run !== null && group !== undefined) {
            // Keyed by the look too, so two looks with a key in common keep their own sentences.
            add(`look:${lookKey(run.look)}:${group.key}`, group.sentence);
        } else if (failedFileChange(tool)) {
            other += 1;
        } else if (isFileChange(tool.name)) {
            editedPaths(tool).forEach((path) => edited.add(path));
            add('agent-chat:group.edited', (count) => i18next.t('agent-chat:group.edited', { count }), edited.size);
        } else if (toolEntry(tool.name)?.grouped === true) {
            const key = toolSentenceKey(tool.name);
            add(key, (count) => i18next.t(key, { count }));
        } else {
            other += 1;
        }
    }

    const parts = [...counts.values()].map(({ count, say }) => say(count));

    if (other > 0) {
        parts.push(i18next.t(parts.length === 0 ? 'agent-chat:group.toolCalls' : 'agent-chat:group.otherCalls', { count: other }));
    }

    return parts;
}

/*
 * What a turn nobody asked for is about. The CLI wakes the agent when a background subagent settles
 * and hands over its summary; without one all that is known is that the agent went on by itself.
 */
export function agentTurnLabel(turn: ChatThreadTurn): string {
    const about = (what: string): string => (turn.label ? i18next.t('agent-chat:turn.about', { what, label: turn.label }) : what);

    // A turn the machine opened with the results of tasks this chat gave; the label is their titles.
    if (turn.taskIds !== undefined && turn.taskIds.length > 0) {
        return about(i18next.t('agent-chat:turn.wokenByTask', { count: turn.taskIds.length }));
    }

    // A turn the machine opened over a message another node sent; the label names who sent it.
    if (turn.messageFrom !== undefined && turn.messageFrom.length > 0) {
        return about(i18next.t('agent-chat:turn.wokenByMessage', { count: turn.messageFrom.length }));
    }

    if (turn.wakeup === true) {
        return i18next.t('agent-chat:activity.wakeup');
    }

    if (!turn.label) {
        return i18next.t('agent-chat:turn.continued');
    }

    // The machine names the subagent row a wake is about; Claude Code also wakes the agent for a command, a monitor or a
    // workflow it ran in the background, which has no such row.
    const key = turn.taskToolUseId === undefined ? 'agent-chat:turn.backgroundFinished' : 'agent-chat:turn.subagentFinished';

    return i18next.t(key, { label: turn.label });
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

// A subagent's own work, and an agent it opened, belong to its row, not to the thread; an old record has no row for it.
function parentOf(item: ChatThreadItem): string | null {
    return item.kind === 'tool' || item.kind === 'assistant' || item.kind === 'subagent' ? (item.parentToolUseId ?? null) : null;
}

// Deeper than the CLI forwards any call; it also ends a chain of rows that would name each other.
const MAX_NESTING = 8;

const EMPTY_ITEMS: readonly ChatThreadItem[] = [];

interface TurnTrace {
    groupStates: Array<{ id: string; expanded: boolean }>;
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

function flushTools(buffer: ChatToolItem[], rows: TimelineRow[], options: TimelineOptions, trace?: TurnTrace): void {
    if (buffer.length === 0) {
        return;
    }

    const tools = buffer.splice(0);
    const first = tools[0]!;
    const id = `group-${first.id}`;
    const expanded = options.expandedGroups.has(id);

    if (trace !== undefined) {
        trace.groupStates.push({ id, expanded });
    }

    const looked = lookSummary(tools, options.commandLooks, options.toolLooks);

    rows.push(
        looked === null
            ? { kind: 'work-group', id, tools, summary: summarizeGroup(tools), expanded }
            : { kind: 'work-group', id, tools, summary: looked.summary, expanded, look: looked.look }
    );

    if (expanded) {
        for (const tool of tools) {
            rows.push({ kind: tool.state === 'running' ? 'work-live' : 'work', id: tool.id, tool });
        }
    }
}

/*
 * The run a card is gathering. A thought is held until the next call of the run says it lies between two, and
 * stands under the card as a row of its own until then.
 */
interface CardRun {
    card: ToolRunCard;
    items: Array<ChatToolItem | ChatThinkingItem>;
    thoughts: ChatThinkingItem[];
}

function flushCard(run: CardRun | null, rows: TimelineRow[], options: TimelineOptions, trace?: TurnTrace): null {
    if (run === null) {
        return null;
    }

    const id = `card-${run.items[0]!.id}`;
    const expanded = options.expandedGroups.has(id);

    trace?.groupStates.push({ id, expanded });
    rows.push({ kind: 'work-card', id, card: run.card, items: run.items, expanded });
    rows.push(...run.thoughts.map((item): TimelineRow => ({ kind: 'thinking', id: item.id, item })));

    return null;
}

function isImageRow(row: TimelineRow): boolean {
    return (row.kind === 'work' || row.kind === 'work-live') && isImageGeneration(row.tool);
}

type TodosRow = Extract<TimelineRow, { kind: 'todos' }>;

/*
 * The one list of a turn: where the agent began it, as its last update left it. An agent sends the whole list at every
 * change, so a row for each would repeat it. A finished list closes with its turn, and one with steps left stays open.
 */
function todosRowOf(items: readonly ChatThreadItem[], running: boolean, options: TimelineOptions, trace?: TurnTrace): TodosRow | null {
    const updates = items.flatMap((item) => {
        const todos = item.kind === 'tool' && parentOf(item) === null ? todosOf(item) : null;

        return item.kind === 'tool' && todos !== null ? [{ tool: item, todos }] : [];
    });

    const tool = updates.find((update) => update.todos.length > 0)?.tool;
    const todos = updates.at(-1)?.todos ?? [];

    if (tool === undefined || todos.length === 0) {
        return null;
    }

    // A key per way it opens by itself, so what a person did to the open list never opens the finished one.
    const closes = !running && todos.every((todo) => todo.state === 'done');
    const toggleId = closes ? tool.id : `${tool.id}:open`;
    const toggled = options.expandedGroups.has(toggleId);

    trace?.groupStates.push({ id: toggleId, expanded: toggled });

    return { kind: 'todos', id: tool.id, tool, todos, running, expanded: toggled === closes, toggleId };
}

function rowsForItems(
    items: ChatThreadItem[],
    todos: TodosRow | null,
    options: TimelineOptions,
    children: Map<string, ChatThreadItem[]>,
    trace?: TurnTrace
): TimelineRow[] {
    const rows: TimelineRow[] = [];
    const tools: ChatToolItem[] = [];
    let run: CardRun | null = null;

    for (const item of items) {
        if (parentOf(item) !== null) {
            continue;
        }

        if (item.kind === 'tool' && todosOf(item) !== null) {
            if (item.id === todos?.id) {
                run = flushCard(run, rows, options, trace);
                flushTools(tools, rows, options, trace);
                rows.push(todos);
            }

            continue;
        }

        // Without tool lines there is no card either, and a thought between two calls stands by itself.
        const card = item.kind === 'tool' && options.hideTools !== true ? runCardOf(item, options.toolLooks) : null;

        if (item.kind === 'tool' && card !== null) {
            flushTools(tools, rows, options, trace);

            if (run !== null && run.card !== card) {
                run = flushCard(run, rows, options, trace);
            }

            run ??= { card, items: [], thoughts: [] };
            run.items.push(...run.thoughts, item);
            run.thoughts = [];

            continue;
        }

        if (run !== null && item.kind === 'thinking') {
            run.thoughts.push(item);

            continue;
        }

        // An answered request to run one of its calls says nothing the card does not, and a turned down one shows there as failed.
        if (options.hideTools !== true && item.kind === 'approval' && approvesCard(item, items, options)) {
            continue;
        }

        run = flushCard(run, rows, options, trace);

        const report = handbackReportOf(item);
        const sent = item.kind === 'tool' ? sentMessageOf(item, options.commandLooks, options.toolLooks) : null;

        if (item.kind === 'tool' && sent !== null) {
            flushTools(tools, rows, options, trace);
            rows.push({ kind: 'sent', id: item.id, tool: item, sent });

            continue;
        }

        if (item.kind === 'tool' && item.workflow !== undefined) {
            flushTools(tools, rows, options, trace);
            rows.push({ kind: 'workflow', id: item.id, tool: item, workflow: item.workflow });

            continue;
        }

        if (item.kind === 'tool' && isImageGeneration(item)) {
            flushTools(tools, rows, options, trace);
            rows.push({ kind: item.state === 'running' ? 'work-live' : 'work', id: item.id, tool: item });

            continue;
        }

        if (item.kind === 'tool' && report === null) {
            tools.push(item);

            continue;
        }

        if (report !== null) {
            flushTools(tools, rows, options, trace);
            rows.push({ kind: 'report', id: item.id, text: report });

            continue;
        }

        flushTools(tools, rows, options, trace);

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
                rows.push({ kind: 'thinking', id: item.id, item });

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

    flushCard(run, rows, options, trace);
    flushTools(tools, rows, options, trace);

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

function isWrapUp(row: AssistantRow): boolean {
    return row.item.text.trim().length < WRAP_UP_LENGTH;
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
                isImageRow(row) ||
                (row.kind === 'approval' && row.item.decision === 'deny') ||
                (row.kind === 'work' && refused.has(row.tool.toolUseId)) ||
                (row.kind === 'work-group' && row.tools.length === 1 && refused.has(row.tools[0]!.toolUseId))
        )
    );
}

/*
 * The rows of a running turn with its latest thought over the running image generation it led to, the
 * only call drawn outside a tool group. Nothing while no finished call stands between the thought's
 * own row and that image, since the thought still shows there, or when a newer thought came after it.
 */
function withLiveThought(rows: TimelineRow[], items: readonly ChatThreadItem[]): TimelineRow[] {
    const thoughtAt = items.findLastIndex((item) => item.kind === 'thinking' && parentOf(item) === null);
    const thought = items[thoughtAt];

    if (thought?.kind !== 'thinking' || thought.text === '') {
        return rows;
    }

    const after = new Set(items.slice(thoughtAt + 1).map((item) => item.id));
    const index = rows.findIndex((row) => row.kind === 'work-live' && isImageRow(row) && after.has(row.tool.id));
    const call = rows[index];
    const shownAt = rows.findIndex((row) => row.kind === 'thinking' && row.id === thought.id);
    const inSight = shownAt !== -1 && shownAt < index && !rows.slice(shownAt + 1, index).some((row) => row.kind === 'work' || row.kind === 'work-group');

    if (call?.kind !== 'work-live' || inSight) {
        return rows;
    }

    return [...rows.slice(0, index), { kind: 'live-thought', id: `live-thought-${thought.id}`, item: thought, at: call.tool.createdAt }, ...rows.slice(index)];
}

interface TurnChunk {
    turnId: string | null;
    items: ChatThreadItem[];
}

/* Items grouped by turn, in order of first appearance; runs of turnless items keep their place. */
function chunksByTurn(items: ChatThreadItem[]): TurnChunk[] {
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

function openingRows(turnId: string, turn: ChatThreadTurn | undefined, previousSelection: ModelSelection | null, underMessages: boolean): TimelineRow[] {
    const rows: TimelineRow[] = [];

    if (turn?.selection !== undefined && previousSelection !== null && switchesSelection(previousSelection, turn.selection)) {
        rows.push({ kind: 'selection-switch', id: `switch-${turnId}`, from: previousSelection, to: turn.selection });
    }

    if (turn?.origin === 'agent' && !underMessages) {
        // The agent started this one itself, so there is no message of the person to show above it.
        rows.push({ kind: 'turn-start', id: `start-${turnId}`, turn, label: agentTurnLabel(turn) });
    }

    return rows;
}

function deriveActiveChunk(
    turnId: string,
    turn: ChatThreadTurn | undefined,
    chunkItems: ChatThreadItem[],
    previousSelection: ModelSelection | null,
    underMessages: boolean,
    active: boolean,
    options: TimelineOptions,
    children: Map<string, ChatThreadItem[]>
): TimelineRow[] {
    const rows = openingRows(turnId, turn, previousSelection, underMessages);
    const conversation = chunkItems.filter((item) => item.kind !== 'turn');

    const todos = todosRowOf(conversation, active || (turn === undefined && options.running === true), options);

    // Without its call, a thought has nothing to stand over and stays where it was thought.
    const live = shownRows(rowsForItems(conversation, todos, options, children), options);
    rows.push(...(active ? withLiveThought(live, conversation) : live));

    if (active) {
        const tool = conversation.findLast(
            (item): item is ChatToolItem => item.kind === 'tool' && item.state === 'running' && parentOf(item) === null && todosOf(item) === null
        );

        rows.push({ kind: 'working', id: `working-${turnId}`, startedAt: turn?.createdAt ?? Date.now(), ...(tool === undefined ? {} : { tool }) });
    }

    return rows;
}

function deriveSettledTurn(
    turnId: string,
    turn: ChatThreadTurn,
    chunkItems: ChatThreadItem[],
    previousSelection: ModelSelection | null,
    underMessages: boolean,
    options: TimelineOptions,
    children: Map<string, ChatThreadItem[]>,
    trace: TurnTrace
): TimelineRow[] {
    const rows = openingRows(turnId, turn, previousSelection, underMessages);
    const conversation = chunkItems.filter((item) => item.kind !== 'turn');

    const todos = todosRowOf(conversation, false, options, trace);

    // Steering, by a person or a message of another node, splits the conversation inside a turn. Earlier responses keep their place above it.
    const lastInput = conversation.findLastIndex((item) => item.kind === 'user' || (item.kind === 'note' && item.message !== undefined));
    rows.push(...shownRows(rowsForItems(conversation.slice(0, lastInput + 1), todos, options, children, trace), options));
    const rest = conversation.slice(lastInput + 1);
    const work = rowsForItems(rest, todos, options, children, trace);
    // The closing answer stays visible; the work after the last input folds behind the label.
    // A turn the machine ended mid-call has no closing answer, but what it last said is still the most a person can read of it.
    const cutShort = turn.state === 'aborted' && abortedByMachine(turn, chunkItems);
    const lastSaid = cutShort ? work.findLast((row) => row.kind === 'assistant') : undefined;
    const replies = closingReplies(work);
    const kept: TimelineRow[] = replies.length === 0 && lastSaid !== undefined ? [lastSaid] : replies;
    const first = kept.at(0);
    const last = kept.at(-1);
    const split = first === undefined ? work.length : work.indexOf(first);
    const trailing = last === undefined ? new Set<TimelineRow>() : trailingRows(work.slice(work.indexOf(last) + 1));
    // A turn that failed before it said anything has only its error to show, so that one is not folded away.
    const failure = turn.state === 'error' && last === undefined ? work.findLast((row) => row.kind === 'note' && row.level === 'error') : undefined;

    // Images and subagents remain a turn's visible result, and a workflow may still be running after its turn ends.
    // A compaction is never folded away, so a turn that only compacted shows its divider and no fold.
    const visible = (row: TimelineRow): boolean =>
        kept.includes(row) ||
        trailing.has(row) ||
        row === failure ||
        (row.kind === 'note' && row.stays === true) ||
        isImageRow(row) ||
        row.kind === 'compaction' ||
        row.kind === 'todos' ||
        row.kind === 'subagent' ||
        (row.kind === 'work-card' && options.hideTools !== true) ||
        (row.kind === 'workflow' && row.tool.state === 'running');

    const hidden = work.filter((row) => !visible(row));
    // With the tool lines left out, a turn that only ran tools has nothing behind its fold to open.
    const expandable = shownRows(hidden, options).length > 0;
    const expanded = expandable && options.expandedTurns.has(turnId);
    const shows = (row: TimelineRow): boolean => visible(row) || (expanded && !(options.hideTools === true && isToolLine(row)));

    if (hidden.length > 0) {
        const tools = rest.filter(
            (item): item is ChatToolItem =>
                item.kind === 'tool' &&
                parentOf(item) === null &&
                handbackReportOf(item) === null &&
                !isImageGeneration(item) &&
                todosOf(item) === null &&
                (options.hideTools === true || runCardOf(item, options.toolLooks) === null)
        );

        rows.push({
            kind: 'turn-fold',
            id: `fold-${turnId}`,
            turn,
            label: turnLabel(turn, chunkItems),
            work: summarizeTurn(tools, options.commandLooks, options.toolLooks),
            hiddenCount: hidden.length,
            expanded,
            expandable
        });
    }

    // The fold counts the tool lines it would hide, so a turn of only tools still says how long it worked.
    rows.push(...work.slice(0, split).filter(shows));
    const changed = changedFilesRow(turn, conversation);

    if (changed) {
        rows.push(changed);
    }

    rows.push(...work.slice(split).filter(shows));

    if (options.forkedTurns?.has(turnId) === true) {
        rows.push({ kind: 'forks', id: `forks-${turnId}`, turnId });
    }

    return rows;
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
    underMessages: boolean;
    expandedTurn: boolean;
    forked: boolean;
    hideTools: boolean;
    commandLooks: readonly CommandLook[] | undefined;
    toolLooks: readonly ToolLook[] | undefined;
    language: string | undefined;
    locale: string;
    groupStates: ReadonlyArray<{ id: string; expanded: boolean }>;
    subagentStates: ReadonlyArray<{ id: string; expanded: boolean }>;
    subagentChildren: ReadonlyArray<{ toolUseId: string; items: readonly ChatThreadItem[] }>;
    rows: TimelineRow[];
}

function cachedTurnMatches(
    cached: CachedTurn,
    chunkItems: readonly ChatThreadItem[],
    previousSelection: ModelSelection | null,
    hasSelection: boolean,
    underMessages: boolean,
    options: TimelineOptions,
    children: Map<string, ChatThreadItem[]>,
    turnId: string,
    language: string | undefined,
    locale: string
): boolean {
    if (
        (hasSelection && !sameValue(cached.previousSelection, previousSelection)) ||
        cached.underMessages !== underMessages ||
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
                const todos = todosRowOf(chunk.items, options.running === true, options);
                const kept = keepChunkRows(shownRows(rowsForItems(chunk.items, todos, options, children), options), uncachedById);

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
            const underMessages = !switches && turn?.origin === 'agent' && opensUnderItsMessages(turn, rows);
            const active = turnId === options.activeTurnId || turn?.state === 'running';

            if (!turn || active) {
                const prior = turnCache.get(turnId);
                const priorTurn = prior === undefined ? undefined : new Map(prior.rows.map((row) => [row.id, row]));
                const kept = keepChunkRows(
                    deriveActiveChunk(turnId, turn, chunk.items, previousSelection, underMessages, active, options, children),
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
                cachedTurnMatches(cached, chunk.items, previousSelection, hasSelection, underMessages, options, children, turnId, language, locale)
            ) {
                rows.push(...cached.rows);

                continue;
            }

            const trace: TurnTrace = { groupStates: [], subagentStates: [], subagentChildren: [] };
            const raw = deriveSettledTurn(turnId, turn, chunk.items, previousSelection, underMessages, options, children, trace);
            const kept =
                cached === undefined ? keepChunkRows(raw, uncachedById) : keepChunkRows(raw, new Map(cached.rows.map((row) => [row.id, row])), uncachedById);

            turnCache.set(turnId, {
                items: chunk.items,
                previousSelection: hasSelection ? previousSelection : null,
                underMessages,
                expandedTurn: options.expandedTurns.has(turnId),
                forked: options.forkedTurns?.has(turnId) === true,
                hideTools: options.hideTools === true,
                commandLooks: options.commandLooks,
                toolLooks: options.toolLooks,
                language,
                locale,
                groupStates: trace.groupStates,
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

        if (sameItems(rows, previousRows)) {
            return previousRows;
        }

        previousRows = rows;

        return rows;
    };
}
