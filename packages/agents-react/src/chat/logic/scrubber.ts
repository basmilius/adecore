import type { ChatBookmark } from '@adecore/agent-contracts';
import type { ChatThreadItem } from '../../chat-sink';
import { type TimelineRow } from '../../host/timeline-row';
import { DEFAULT_READING_WIDTH, readingMeasure } from '../reading-width';
import { limitFailuresOf } from './limit-run';
import { parentOf } from './parent-call';
import { agentTurnLabel, chunksByTurn, startOf } from './timeline';
import { todosOf } from './todos';

// The strip of ticks at the left edge of a chat view, as numbers; the component only draws what comes out of here.

/* A message the person sent, a turn the machine opened with the results of tasks, or any other message with a bookmark on it. */
export type TickKind = 'person' | 'wake' | 'bookmark';

export interface ScrubberTick {
    id: string;
    /* The row of the timeline the tick jumps to; `EARLIER_ROW` for a message before the part of the thread this client holds. */
    rowIndex: number;
    kind: TickKind;
    text: string;
    createdAt: number;
    /* The turn the message opened, which is the turn a fork from the card goes on after. */
    turnId: string | null;
    bookmark: ChatBookmark | null;
}

/* With fewer messages than this the thread is short enough to scroll through, and the strip is noise. */
export const SCRUBBER_MIN_TICKS = 3;

export const TICK_HEIGHT_PX = 2;

const PITCH_PX = 8;
const MIN_PITCH_PX = 4;

/* The scroller's padding around the thread's content column (`px-4`). */
const THREAD_PADDING_PX = 16;

export const STRIP_WIDTH_PX = 24;
/* The strip's distance from the view's left edge, and the air it keeps between itself and the thread's text. */
export const STRIP_INSET_PX = 8;
export const STRIP_CLEARANCE_PX = STRIP_INSET_PX + STRIP_WIDTH_PX + STRIP_INSET_PX;

const WIDTH_HOVERED_PX = 16;
const WIDTH_NEAR_PERSON_PX = 12;
const WIDTH_NEAR_WAKE_PX = 8;
const WIDTH_PERSON_PX = 8;
const WIDTH_WAKE_PX = 5;

/* Below every row, so a tick before the rows this client holds sorts first and its stretch reaches the first row of the thread. */
export const EARLIER_ROW = -1;

const TURN_START = 'start-';

/*
 * The tick of an item of the thread, the same before and after its page loads, or null for one without; its id is
 * the one of the row the thread draws, except for a turn that opened under its message or on the header of its work (`rowOfTick`).
 */
function tickOfItem(item: ChatThreadItem, rowIndex: number, bookmark: ChatBookmark | null): ScrubberTick | null {
    if (item.kind === 'user') {
        // A message of only attachments still has a place in the thread; its names stand in for the text.
        const text = item.text !== '' ? item.text : (item.attachments ?? []).map((attachment) => attachment.name).join(', ');

        return { id: item.id, rowIndex, kind: 'person', text, createdAt: item.createdAt, turnId: item.turnId, bookmark };
    }

    // The other turns nobody asked for (a sub-agent that finished, the CLI going on) are no place to return to.
    if (item.kind === 'turn' && ((item.taskIds?.length ?? 0) > 0 || (item.messageFrom?.length ?? 0) > 0)) {
        return {
            id: `${TURN_START}${item.id}`,
            rowIndex,
            kind: 'wake',
            text: agentTurnLabel(item),
            createdAt: item.createdAt,
            turnId: item.id,
            bookmark: null
        };
    }

    if (item.kind === 'assistant' && bookmark !== null) {
        return { id: item.id, rowIndex, kind: 'bookmark', text: item.text, createdAt: item.createdAt, turnId: item.turnId, bookmark };
    }

    return null;
}

/*
 * `marks` is what `bookmarkRows` answers: the bookmark drawn at a row, by row id. `earlier` is the
 * outline of the thread before `rows`, and `bookmarks` the chat's, which mark the ticks of that part.
 */
export function ticksOf(
    rows: readonly TimelineRow[],
    marks: ReadonlyMap<string, ChatBookmark> = new Map(),
    earlier: readonly ChatThreadItem[] = [],
    bookmarks: readonly ChatBookmark[] = []
): ScrubberTick[] {
    const byItem = new Map(bookmarks.map((bookmark) => [bookmark.itemId, bookmark]));
    const before = earlier.flatMap((item) => tickOfItem(item, EARLIER_ROW, byItem.get(item.id) ?? null) ?? []);

    const held = rows.flatMap((row, rowIndex): ScrubberTick[] => {
        const bookmark = marks.get(row.id) ?? null;
        const item = row.kind === 'user' || row.kind === 'assistant' ? row.item : row.kind === 'turn-start' ? row.turn : startOf(row)?.turn;
        const tick = item === undefined ? null : tickOfItem(item, rowIndex, bookmark);

        // A header that took in the line of its start also holds the replies its fold hides, so it keeps their mark.
        if (tick !== null) {
            return [{ ...tick, bookmark: tick.bookmark ?? bookmark }];
        }

        // A message another node sent stands in for the turn it opened, whose own line it hides.
        if (row.kind === 'message') {
            return [{ id: row.id, rowIndex, kind: 'wake', text: row.message.text, createdAt: row.createdAt, turnId: null, bookmark }];
        }

        if (bookmark === null) {
            return [];
        }

        // The fold of a turn a marked reply is hidden in; the card reads the start the bookmark kept.
        const turnId = row.kind === 'turn-fold' ? row.turn.id : null;

        return [{ id: row.id, rowIndex, kind: 'bookmark', text: bookmark.excerpt, createdAt: bookmark.createdAt, turnId, bookmark }];
    });

    return before.length === 0 ? held : [...before, ...held];
}

/* Whether `row` draws the item `id` among others: a call in a card, or a call or a thought in a folded group. */
function drawsWithin(row: TimelineRow, id: string): boolean {
    switch (row.kind) {
        case 'work-card':
            return row.items.some((item) => item.id === id);
        case 'work-group':
            return row.thought?.id === id || row.tools.some((tool) => tool.id === id);
        case 'work-live':
            return row.thought?.id === id;
        case 'limit':
            return row.failures.some((failure) => failure.id === id);
        default:
            return false;
    }
}

/* The row of the to-do list that `item` updated, or -1. The timeline draws one list per chunk of the thread. */
function rowOfTodos(rows: readonly TimelineRow[], item: ChatThreadItem, items: Readonly<Record<string, ChatThreadItem>>, order: readonly string[]): number {
    if (item.kind !== 'tool' || parentOf(item) !== null || todosOf(item) === null) {
        return -1;
    }

    const thread = order.flatMap((id) => items[id] ?? []);
    const chunk = chunksByTurn(thread).find((candidate) => candidate.items.includes(item));

    return rows.findIndex((row) => row.kind === 'todos' && chunk?.items.some(({ id }) => id === row.id) === true);
}

/* The row that says a limit stopped the turn of `item`, for an answer or a note that only says so too, or -1. */
function rowOfRefusal(rows: readonly TimelineRow[], item: ChatThreadItem, items: Readonly<Record<string, ChatThreadItem>>, order: readonly string[]): number {
    const turn = item.turnId === null ? undefined : items[item.turnId];

    if (turn?.kind !== 'turn') {
        return -1;
    }

    const turnItems = order.flatMap((id) => (items[id]?.turnId === turn.id ? items[id] : []));

    return limitFailuresOf(turn, turnItems).has(item.id)
        ? rows.findIndex((row) => row.kind === 'limit' && row.failures.some((failure) => failure.turn?.id === turn.id))
        : -1;
}

/*
 * The row a jump to the item or tick `id` lands on, or -1 while the thread holds none. An item another row
 * draws lands on that row. A turn that opened under the messages that woke it has no line of its own, so its tick
 * lands on the first of those messages.
 */
export function rowOfTick(
    rows: readonly TimelineRow[],
    id: string,
    items: Readonly<Record<string, ChatThreadItem>> = {},
    order: readonly string[] = []
): number {
    const own = rows.findIndex((row) => row.id === id);

    if (own !== -1) {
        return own;
    }

    if (!id.startsWith(TURN_START)) {
        const item = items[id];
        const within = rows.findIndex((row) => drawsWithin(row, id));

        if (within !== -1 || item === undefined) {
            return within;
        }

        const todos = rowOfTodos(rows, item, items, order);

        return todos === -1 ? rowOfRefusal(rows, item, items, order) : todos;
    }

    const turnId = id.slice(TURN_START.length);
    const header = rows.findIndex((row) => startOf(row)?.turn.id === turnId);

    if (header !== -1) {
        return header;
    }

    const opened = order.indexOf(turnId);

    const message = order.slice(0, Math.max(0, opened)).findLast((itemId) => {
        const item = items[itemId];

        return item?.kind === 'note' && item.message !== undefined;
    });

    let index = rows.findIndex((row) => row.id === message);

    while (rows[index - 1]?.kind === 'message') {
        index--;
    }

    return index;
}

/* One drawn tick: a message, or a run of messages merged once the height has fewer pixels than they need. */
interface TickSlot {
    first: number;
    last: number;
    kind: TickKind;
    /* Whether a message under it has a bookmark, which draws it in the accent. */
    marked: boolean;
    /* Whether a find hit falls under it, which puts a mark of the find's own color beside it. */
    found: boolean;
    y: number;
}

interface ScrubberLayout {
    top: number;
    pitch: number;
    slots: TickSlot[];
}

/* `marked` and `found` say per message whether it has a bookmark and whether a find hit falls under it; absent, none has. */
export function layoutTicks(kinds: readonly TickKind[], height: number, marked: readonly boolean[] = [], found: readonly boolean[] = []): ScrubberLayout {
    const count = kinds.length;
    const room = Math.max(0, Math.floor(height));
    const slotCount = Math.min(count, Math.floor(room / MIN_PITCH_PX));

    if (slotCount === 0) {
        return { top: 0, pitch: MIN_PITCH_PX, slots: [] };
    }

    const pitch = Math.min(PITCH_PX, Math.floor(room / slotCount));
    const top = Math.floor((room - slotCount * pitch) / 2);
    const inset = Math.floor((pitch - TICK_HEIGHT_PX) / 2);
    const slots: TickSlot[] = [];

    for (let i = 0; i < slotCount; i++) {
        const first = Math.floor((i * count) / slotCount);
        const last = Math.floor(((i + 1) * count) / slotCount) - 1;
        // A merged tick is the person's as soon as one message in it is, since those are what the strip is for.
        const run = kinds.slice(first, last + 1);
        const kind = run.includes('person') ? 'person' : run.includes('bookmark') ? 'bookmark' : 'wake';

        slots.push({
            first,
            last,
            kind,
            marked: marked.slice(first, last + 1).includes(true),
            found: found.slice(first, last + 1).includes(true),
            y: top + i * pitch + inset
        });
    }

    return { top, pitch, slots };
}

/*
 * The tick whose stretch of the thread a row falls in: a tick stands for its row and every row up to
 * the next tick's, and a row above the first tick counts under the first. Null without ticks.
 */
export function tickOfRow(ticks: readonly ScrubberTick[], rowIndex: number): number | null {
    if (ticks.length === 0) {
        return null;
    }

    return Math.max(
        0,
        lastIndexAtOrBelow(ticks.length, (index) => ticks[index]!.rowIndex, rowIndex)
    );
}

export function ticksWithHits(ticks: readonly ScrubberTick[], hitRows: readonly number[]): boolean[] {
    const found = ticks.map(() => false);

    for (const row of hitRows) {
        const tick = tickOfRow(ticks, row);

        if (tick !== null) {
            found[tick] = true;
        }
    }

    return found;
}

/* The message under a height in the strip; inside a merged tick the height picks among its messages. */
export function messageAt(layout: ScrubberLayout, y: number): number | null {
    const { slots, top, pitch } = layout;

    if (slots.length === 0) {
        return null;
    }

    const offset = y - top;
    const index = Math.min(slots.length - 1, Math.max(0, Math.floor(offset / pitch)));
    const slot = slots[index]!;
    const fraction = Math.min(1, Math.max(0, (offset - index * pitch) / pitch));

    return slot.first + Math.min(slot.last - slot.first, Math.floor(fraction * (slot.last - slot.first + 1)));
}

export function slotOf(layout: ScrubberLayout, message: number): number | null {
    const { slots } = layout;
    let low = 0;
    let high = slots.length - 1;

    while (low <= high) {
        const middle = (low + high) >> 1;
        const slot = slots[middle]!;

        if (message < slot.first) {
            high = middle - 1;
        } else if (message > slot.last) {
            low = middle + 1;
        } else {
            return middle;
        }
    }

    return null;
}

/*
 * At rest every tick of a kind is as long as the next, so length never competes with the brightness
 * that says what is on screen. Only a pointer on the strip magnifies, the way a dock does, one step out.
 */
export function tickWidth(kind: TickKind, distanceFromPointer: number | null): number {
    if (distanceFromPointer === 0) {
        return WIDTH_HOVERED_PX;
    }

    if (distanceFromPointer === 1) {
        return kind === 'wake' ? WIDTH_NEAR_WAKE_PX : WIDTH_NEAR_PERSON_PX;
    }

    return kind === 'wake' ? WIDTH_WAKE_PX : WIDTH_PERSON_PX;
}

/* The last index whose value is at most `limit`, or -1. The values only grow. */
function lastIndexAtOrBelow(length: number, valueAt: (index: number) => number, limit: number): number {
    let low = 0;
    let high = length - 1;
    let found = -1;

    while (low <= high) {
        const middle = (low + high) >> 1;

        if (valueAt(middle) <= limit) {
            found = middle;
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }

    return found;
}

type MessageStarts = Pick<readonly number[], 'length' | 'at'>;

function lastAtOrAbove(starts: MessageStarts, line: number): number {
    return lastIndexAtOrBelow(starts.length, (index) => starts.at(index)!, line);
}

interface ReadingPosition {
    /* Where each message's row starts in the thread, in the virtualizer's measurements. */
    starts: MessageStarts;
    scrollTop: number;
    /* The height of the thread a person can read, without what the composer covers. */
    visibleHeight: number;
}

interface MessageRange {
    first: number;
    last: number;
}

/*
 * The messages on screen. A message counts from its own start to the start of the next one, so the
 * question whose answer fills the screen is in view even after it scrolled out at the top.
 */
export function messagesInView({ starts, scrollTop, visibleHeight }: ReadingPosition): MessageRange | null {
    const bottom = scrollTop + visibleHeight;

    if (starts.length === 0 || visibleHeight <= 0 || starts.at(0)! >= bottom) {
        return null;
    }

    const first = Math.max(0, lastAtOrAbove(starts, scrollTop));
    let last = lastAtOrAbove(starts, bottom);

    // A row that starts on the very last line has not a pixel on screen yet.
    if (starts.at(last)! >= bottom) {
        last--;
    }

    return { first, last: Math.max(first, last) };
}

export function slotInView(slot: TickSlot, range: MessageRange | null): boolean {
    return range !== null && slot.last >= range.first && slot.first <= range.last;
}

/*
 * The message a step back or forward lands on, among the ones `eligible` allows. A jump puts a
 * message's start at the top, so back from there is the one before it, and back from the middle of
 * a long answer is the question it belongs to. A pixel of slack absorbs rounding in the scroller.
 */
export function stepMessage(starts: MessageStarts, eligible: (index: number) => boolean, scrollTop: number, direction: -1 | 1): number | null {
    if (direction === -1) {
        for (let i = lastAtOrAbove(starts, scrollTop - 1.5); i >= 0; i--) {
            if (eligible(i)) {
                return i;
            }
        }

        return null;
    }

    for (let i = lastAtOrAbove(starts, scrollTop + 1) + 1; i < starts.length; i++) {
        if (eligible(i)) {
            return i;
        }
    }

    return null;
}

/*
 * The left padding of the thread in a view that draws the strip at its left edge. A wide view keeps
 * the usual padding, since its centered column already clears the strip; a narrower one pads until
 * the column's text starts clear of it, so nothing is ever drawn under the strip. `measure` is the
 * widest the content column runs (`readingMeasure`).
 */
export function threadPaddingLeft(width: number, strip: boolean, measure = readingMeasure(DEFAULT_READING_WIDTH)): number {
    if (!strip) {
        return THREAD_PADDING_PX;
    }

    // The column's margin is half of what the padding leaves, so the padding counts the clearance twice.
    const padding = 2 * STRIP_CLEARANCE_PX + measure + THREAD_PADDING_PX - Math.floor(width);

    return Math.min(STRIP_CLEARANCE_PX, Math.max(THREAD_PADDING_PX, padding));
}
