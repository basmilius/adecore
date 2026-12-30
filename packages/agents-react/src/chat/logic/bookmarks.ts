import type { ChatBookmark } from '@adecore/agent-contracts';
import type { ChatThreadItem } from '../../chat-sink';
import type { TimelineRow } from '../../host/timeline-row';
import { limitRowsOf } from './limit-run';

/* What a list calls a bookmark: its name, else the start of the message. */
export function bookmarkLabel(bookmark: ChatBookmark): string {
    return bookmark.name ?? bookmark.excerpt;
}

/* The bookmarks in the order of the thread; one whose message this client does not hold goes last. */
export function bookmarksInThreadOrder(bookmarks: readonly ChatBookmark[], order: readonly string[]): ChatBookmark[] {
    const places = new Map(order.map((id, index) => [id, index]));

    const place = (bookmark: ChatBookmark): number => places.get(bookmark.itemId) ?? order.length;

    return [...bookmarks].sort((left, right) => place(left) - place(right) || left.createdAt - right.createdAt);
}

/*
 * Which row each bookmark is drawn at, by row id: the message's own row, the row or the card that gathered it,
 * or the fold of a settled turn that hides a reply before its last one. A bookmark on a message this client does not hold
 * has no row.
 */
export function bookmarkRows(
    rows: readonly TimelineRow[],
    bookmarks: readonly ChatBookmark[],
    items: Readonly<Record<string, ChatThreadItem>>
): Map<string, ChatBookmark> {
    const rowIds = new Set(rows.map((row) => row.id));
    const gathered = limitRowsOf(rows);
    const cards = new Map<string, string>();
    const folds = new Map<string, string>();

    for (const row of rows) {
        if (row.kind === 'turn-fold') {
            folds.set(row.turn.id, row.id);
        } else if (row.kind === 'work-card') {
            row.between?.forEach((entry) => entry.rows.forEach((inner) => cards.set(inner.id, row.id)));
        }
    }

    const marked = new Map<string, ChatBookmark>();

    for (const bookmark of bookmarks) {
        const turnId = items[bookmark.itemId]?.turnId ?? null;
        const own = rowIds.has(bookmark.itemId) ? bookmark.itemId : (gathered.get(bookmark.itemId) ?? cards.get(bookmark.itemId));
        const rowId = own ?? (turnId === null ? undefined : folds.get(turnId));

        if (rowId !== undefined && !marked.has(rowId)) {
            marked.set(rowId, bookmark);
        }
    }

    return marked;
}
