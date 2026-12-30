import type { ChatSubagentItem } from '@adecore/agent-contracts';
import type { ChatThreadItem, ChatThreadTurn } from '../../chat-sink';
import type { LimitFailure, TimelineRow } from '../../host/timeline-row';

export type LimitRow = Extract<TimelineRow, { kind: 'limit' }>;

type NoteItem = Extract<ChatThreadItem, { kind: 'note' }>;

// How a host from before `ChatNoteItem.limit` wrote a refused request, by the kind of limit it surely was.
const UNMARKED_REFUSALS = new Map<string, LimitRow['limit']>([
    ['The request failed: rate limit', null],
    ['The request failed: overloaded', 'overload']
]);

function refusalOf(note: NoteItem): LimitRow['limit'] | undefined {
    return note.limit === undefined ? UNMARKED_REFUSALS.get(note.text) : note.limit.kind;
}

/*
 * The items of a turn that only say a limit refused a request, each with the failure it stands for. The turn's own
 * refusal comes as an answer, a note about the request and the error of the turn, so all but the last map to null.
 */
export function limitFailuresOf(turn: ChatThreadTurn | undefined, items: readonly ChatThreadItem[]): Map<string, LimitRow | null> {
    const found = new Map<string, LimitRow | null>();
    const stoppedOn = turn?.state === 'error' ? turn.limit?.kind : undefined;

    const ending =
        stoppedOn === undefined
            ? undefined
            : items.findLast((item): item is NoteItem => item.kind === 'note' && item.level === 'error' && item.parentToolUseId === undefined);

    let lastOwn: string | null = null;

    for (const item of items) {
        if (item.kind === 'assistant' && ending !== undefined && (item.parentToolUseId ?? null) === null && item.text.trim() === ending.text.trim()) {
            found.set(item.id, null);

            continue;
        }

        if (item.kind !== 'note' || item.level !== 'error') {
            continue;
        }

        const own = item.parentToolUseId === undefined;
        const refusal = refusalOf(item);
        const ends = own && ending !== undefined && item.text === ending.text;

        if (refusal === undefined && !ends) {
            continue;
        }

        const ofTurn = own && stoppedOn !== undefined;

        const failure: LimitFailure = {
            id: item.id,
            at: item.createdAt,
            text: item.text,
            ...(item.parentToolUseId === undefined ? {} : { toolUseId: item.parentToolUseId }),
            ...(ofTurn ? { turn } : {})
        };

        if (ofTurn && lastOwn !== null) {
            found.set(lastOwn, null);
        }

        if (ofTurn) {
            lastOwn = item.id;
        }

        found.set(item.id, {
            kind: 'limit',
            id: limitRowId(failure),
            limit: ofTurn ? stoppedOn : (refusal ?? null),
            failures: [failure],
            expanded: false,
            ...(own && turn?.state === 'done' ? { recovered: true } : {})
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
        turn.state === 'error' &&
        turn.limit !== undefined &&
        limited.size > 0 &&
        // The line a host writes over a turn it took up again says no more than the turn itself.
        work.every((item) => limited.has(item.id) || (item.kind === 'note' && item.level === 'info' && item.said !== true && item.message === undefined))
    );
}

function asNotes(row: LimitRow): TimelineRow[] {
    return row.failures.map((failure) => ({ kind: 'note', id: failure.id, level: 'error', text: failure.text }));
}

/* What the thread knows of the sub-agent of a failure, for the line that names it. */
function withAgent(failure: LimitFailure, agents: ReadonlyMap<string, ChatSubagentItem>): LimitFailure {
    const agent = agents.get(failure.toolUseId ?? failure.turn?.taskToolUseId ?? '');

    return agent === undefined ? failure : { ...failure, agent: { name: agent.description, startedAt: agent.startedAt } };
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

    const agents = new Map(items.flatMap((item) => (item.kind === 'subagent' ? [[item.toolUseId, item as ChatSubagentItem] as const] : [])));

    return joined.flatMap((row): TimelineRow[] => {
        if (row.kind !== 'limit') {
            return [row];
        }

        if (row.limit === null) {
            return asNotes(row);
        }

        return [{ ...row, failures: row.failures.map((failure) => withAgent(failure, agents)), expanded: expandedGroups.has(row.id) }];
    });
}

/* Whose requests failed in a run: how many sub-agents when every one that is not the chat's own names its agent, else null. */
export function agentsRefused(failures: readonly LimitFailure[]): number | null {
    const others = failures.filter((failure) => failure.turn === undefined);
    const named = new Set(others.flatMap((failure) => (failure.toolUseId === undefined ? [] : [failure.toolUseId])));

    return others.length === 0 || others.some((failure) => failure.toolUseId === undefined) ? null : named.size;
}
