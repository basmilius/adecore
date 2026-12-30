import type { ChatSubagentItem } from '@adecore/agent-contracts';
import type { ChatThreadItem, ChatThreadTurn } from '../../chat-sink';
import type { LimitFailure, TimelineRow } from '../../host/timeline-row';
import { parentOf } from './parent-call';

export type LimitRow = Extract<TimelineRow, { kind: 'limit' }>;

type NoteItem = Extract<ChatThreadItem, { kind: 'note' }>;

// How a host from before `ChatNoteItem.limit` wrote a refused request, by the kind of limit it surely was.
const UNMARKED_REFUSALS = new Map<string, LimitRow['limit']>([
    ['The request failed: rate limit', null],
    ['The request failed: overloaded', 'overload']
]);

const REQUEST_FAILED = 'The request failed: ';

// What a host writes in a turn that takes up one a limit stopped.
const TRIED_AGAIN = 'Tried again after the model was overloaded';
const RETRY_NOTICES: ReadonlySet<string> = new Set(['Resumed after the usage limit reset', TRIED_AGAIN]);

function refusalOf(note: NoteItem): LimitRow['limit'] | undefined {
    return note.limit === undefined ? UNMARKED_REFUSALS.get(note.text) : note.limit.kind;
}

function isOwnError(item: ChatThreadItem | undefined): item is NoteItem {
    return item?.kind === 'note' && item.level === 'error' && item.parentToolUseId === undefined;
}

function repeats(item: ChatThreadItem | undefined, ending: NoteItem): boolean {
    return item?.kind === 'assistant' && parentOf(item) === null && item.text.trim() === ending.text.trim();
}

/*
 * The note about the request that `ending`, the error of the turn, says again. A note without a mark can be the one of
 * a sub-agent, so it counts only right after the answer in the words of that error, which a host writes together.
 */
function requestOf(ending: NoteItem, items: readonly ChatThreadItem[]): NoteItem | undefined {
    const end = items.indexOf(ending);
    const answer = items.findLastIndex((item) => repeats(item, ending));
    const marked = items.findLastIndex((item, index) => index < end && isOwnError(item) && item.limit !== undefined);
    const index = marked === -1 ? answer + 1 : marked;
    const request = items[index];

    if ((marked === -1 && answer === -1) || index >= end || !isOwnError(request) || refusalOf(request) === undefined) {
        return undefined;
    }

    // A host that marks a refusal leaves the mark off an error that is about something else.
    if (request.limit !== undefined && ending.limit === undefined) {
        return undefined;
    }

    // After work of the chat the error can be about a later request than the one of the note.
    const wentOn = items.slice(index + 1, end).some((item) => {
        if (parentOf(item) !== null || item.kind === 'subagent' || repeats(item, ending)) {
            return false;
        }

        return item.kind !== 'note' || (marked !== -1 && isOwnError(item));
    });

    return wentOn ? undefined : request;
}

/* The error a limit ended the turn with, and the request it says again, or null for a turn that ended on anything else. */
function endingOf(turn: ChatThreadTurn | undefined, items: readonly ChatThreadItem[]): { note: NoteItem; request: NoteItem | undefined } | null {
    if (turn?.state !== 'error' || turn.limit === undefined) {
        return null;
    }

    const note = items.findLast(isOwnError);

    if (note === undefined || note.signIn !== undefined) {
        return null;
    }

    const request = requestOf(note, items);

    if (request !== undefined) {
        return { note, request };
    }

    // An older host named a limit on every error of a turn while a window of the plan was spent.
    const last = items.findLast((item): item is NoteItem => isOwnError(item) && item !== note && item.text.startsWith(REQUEST_FAILED));

    return refusalOf(note) === undefined || (last !== undefined && refusalOf(last) === undefined) ? null : { note, request };
}

/*
 * The items of a turn that only say a limit refused a request, each with the failure it stands for, or null for one
 * that repeats another: the turn's own refusal comes as an answer, a note about the request and the error of the turn.
 */
export function limitFailuresOf(turn: ChatThreadTurn | undefined, items: readonly ChatThreadItem[]): Map<string, LimitRow | null> {
    const found = new Map<string, LimitRow | null>();
    const ending = endingOf(turn, items);
    // The first note of the two keeps its place and its id, so the row stays the same one once the turn ends.
    const last = ending === null ? undefined : (ending.request ?? ending.note);
    const repeated = ending === null ? [] : items.filter((item) => item !== last && (item === ending.note || repeats(item, ending.note)));

    // The error itself, when the limit its turn names is not what it is about.
    const otherEnd =
        ending === null && turn?.state === 'error' ? items.findLast((item) => isOwnError(item) && !item.text.startsWith(REQUEST_FAILED)) : undefined;

    for (const item of repeated) {
        found.set(item.id, null);
    }

    for (const item of items) {
        if (item.kind !== 'note' || item.level !== 'error' || item.signIn !== undefined || found.has(item.id)) {
            continue;
        }

        const refusal = refusalOf(item);

        if (refusal === undefined || item === otherEnd) {
            continue;
        }

        const stopped = item === last;

        const failure: LimitFailure = {
            id: item.id,
            at: item.createdAt,
            text: stopped ? ending!.note.text : item.text,
            itemIds: stopped ? [item.id, ...repeated.map(({ id }) => id)] : [item.id],
            ...(item.parentToolUseId === undefined ? {} : { toolUseId: item.parentToolUseId }),
            ...(stopped ? { turn } : {})
        };

        const id = limitRowId(failure);

        found.set(item.id, {
            kind: 'limit',
            id,
            limit: stopped ? turn!.limit!.kind : refusal,
            failures: [failure],
            expanded: false,
            toggleIds: [id],
            // Without a mark it can be the request of a sub-agent, and the end of the turn says nothing about that one.
            ...(turn?.state === 'done' && item.limit !== undefined && item.parentToolUseId === undefined ? { recovered: true } : {})
        });
    }

    return found;
}

function limitRowId(first: LimitFailure): string {
    return `limit-${first.id}`;
}

/* Two runs as one. A spent plan also refuses requests in the words of a busy model, so it names the whole run. */
export function joinLimits(first: LimitRow, second: LimitRow): LimitRow {
    const kinds = [first.limit, second.limit];
    const { recovered: _recovered, ...rest } = first;

    return {
        ...rest,
        limit: kinds.includes('usage') ? 'usage' : (first.limit ?? second.limit),
        failures: [...first.failures, ...second.failures],
        ...(first.recovered === true && second.recovered === true ? { recovered: true } : {})
    };
}

/* Whether a turn did nothing before the limit stopped it, so the line about the limit is all there is to say of it. */
export function onlyHitLimit(turn: ChatThreadTurn, work: readonly ChatThreadItem[], limited: ReadonlyMap<string, LimitRow | null>): boolean {
    return (
        work.some((item) => limited.get(item.id)?.failures.some((failure) => failure.turn?.id === turn.id)) &&
        work.every((item) => limited.has(item.id) || (item.kind === 'note' && item.level === 'info' && item.said !== true && item.message === undefined))
    );
}

/*
 * Whether the rows right above a turn already gathered why the agent went on: the refused request of the sub-agent that
 * failed, or the overload the host tries again after. Any other reason is on no line, so the turn keeps its header.
 */
export function wokenByRefusal(
    turn: ChatThreadTurn,
    turnItems: readonly ChatThreadItem[],
    above: readonly TimelineRow[],
    items: readonly ChatThreadItem[]
): boolean {
    const failures: LimitFailure[] = [];

    for (let i = above.length - 1; i >= 0; i--) {
        const row = above[i]!;

        if (row.kind !== 'limit') {
            break;
        }

        failures.unshift(...row.failures);
    }

    if (turn.taskFailed === true && turn.taskToolUseId !== undefined) {
        // The line says that the agent failed only as long as its item does.
        const agents = agentsOf(items);

        return failures.some((failure) => failure.toolUseId === turn.taskToolUseId && agentFailed(withAgent(failure, agents)));
    }

    const before = failures.findLast((failure) => failure.turn !== undefined)?.turn;

    return before?.limit?.kind === 'overload' && turnItems.some((item) => item.kind === 'note' && item.level === 'info' && item.text === TRIED_AGAIN);
}

/* What to draw of a turn that did nothing before the limit stopped it, without the notice that it is a retry, for a turn whose header or line says so. */
export function withoutRetryNotices(
    work: readonly ChatThreadItem[],
    limited: ReadonlyMap<string, LimitRow | null>
): { work: ChatThreadItem[]; limited: ReadonlyMap<string, LimitRow | null> } {
    const notices = work.filter((item) => item.kind === 'note' && item.level === 'info' && RETRY_NOTICES.has(item.text)).map(({ id }) => id);

    if (notices.length === 0) {
        return { work: [...work], limited };
    }

    const kept = (failure: LimitFailure): LimitFailure => (failure.turn === undefined ? failure : { ...failure, itemIds: [...failure.itemIds, ...notices] });

    return {
        work: work.filter((item) => !notices.includes(item.id)),
        limited: new Map([...limited].map(([id, row]) => [id, row === null ? null : { ...row, failures: row.failures.map(kept) }]))
    };
}

function asNotes(row: LimitRow): TimelineRow[] {
    return row.failures.map((failure) => ({ kind: 'note', id: failure.id, level: 'error', text: failure.text }));
}

function agentsOf(items: readonly ChatThreadItem[]): ReadonlyMap<string, ChatSubagentItem> {
    return new Map(items.flatMap((item) => (item.kind === 'subagent' ? [[item.toolUseId, item as ChatSubagentItem] as const] : [])));
}

/* What the thread knows of the sub-agent of a failure, for the line that names it. */
function withAgent(failure: LimitFailure, agents: ReadonlyMap<string, ChatSubagentItem>): LimitFailure {
    const agent = agents.get(failure.toolUseId ?? failure.turn?.taskToolUseId ?? '');

    if (agent === undefined) {
        return failure;
    }

    return {
        ...failure,
        agent: { name: agent.description, startedAt: agent.startedAt, status: agent.status, ...(agent.stopped === true ? { stopped: true } : {}) }
    };
}

/*
 * The runs of refused requests of a thread, each on one line, also where a run goes on over several turns. A run no
 * item names the limit of stays the notes it came as.
 */
export function gatherLimits(rows: TimelineRow[], items: readonly ChatThreadItem[], expandedGroups: ReadonlySet<string>): TimelineRow[] {
    if (!rows.some((row) => row.kind === 'limit')) {
        return rows;
    }

    const joined: TimelineRow[] = [];

    for (const row of rows) {
        const previous = joined.at(-1);

        if (row.kind === 'limit' && previous?.kind === 'limit') {
            joined[joined.length - 1] = joinLimits(previous, row);
        } else {
            joined.push(row);
        }
    }

    const agents = agentsOf(items);

    return joined.flatMap((row): TimelineRow[] => {
        if (row.kind !== 'limit') {
            return [row];
        }

        if (row.limit === null) {
            return asNotes(row);
        }

        // Two rows a person could open can become one, once an answer between them turns out to repeat the error.
        const opened = row.failures.map(limitRowId).filter((id) => expandedGroups.has(id));
        const failures = row.failures.map((failure) => withAgent(failure, agents));

        return [{ ...row, failures, expanded: opened.length > 0, toggleIds: opened.length > 0 ? opened : [row.id] }];
    });
}

/*
 * The items and turns that draw no row of their own because a `limit` row says it, by id, each with the id of that
 * row. A turn whose header the thread still draws is not in it.
 */
export function limitRowsOf(rows: readonly TimelineRow[]): ReadonlyMap<string, string> {
    const headed = new Set(
        rows.flatMap((row) => (row.kind === 'turn-start' || row.kind === 'turn-fold' ? [row.turn.id] : row.kind === 'working' ? [row.turnId] : []))
    );
    const found = new Map<string, string>();

    for (const row of rows) {
        if (row.kind !== 'limit') {
            continue;
        }

        for (const { itemIds, turn } of row.failures) {
            for (const id of itemIds) {
                found.set(id, row.id);
            }

            if (turn !== undefined && !headed.has(turn.id)) {
                found.set(turn.id, row.id);
            }
        }
    }

    return found;
}

/*
 * Whether the sub-agent of a request still shows that it failed over it. One somebody stopped did not fail, as the
 * counter of a turn has it too, and one that was started again since says nothing about this request.
 */
export function agentFailed({ at, agent }: LimitFailure): boolean {
    return agent?.status === 'failed' && agent.stopped !== true && agent.startedAt <= at;
}

/*
 * How many sub-agents failed in a run, or null when it cannot be told so. A refused request does not fail its agent: one
 * that still runs or finished after it counts as a request, and so does one the thread does not hold.
 */
export function agentsRefused(failures: readonly LimitFailure[]): number | null {
    const others = failures.filter((failure) => failure.turn === undefined);

    if (others.length === 0 || others.some((failure) => !agentFailed(failure))) {
        return null;
    }

    return new Set(others.map((failure) => failure.toolUseId)).size;
}
