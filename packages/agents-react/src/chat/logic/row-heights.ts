/* Enough for the chats of a large canvas, each with the rows nearest its end, where it opens. */
const MAX_THREADS = 100;
const MAX_ROWS = 200;

interface ThreadHeights {
    width: number;
    heights: ReadonlyMap<string, number>;
}

const threads = new Map<string, ThreadHeights>();

/* Keeps how tall the rows of a thread were at this width, for when it is drawn again. `ids` are its rows from first to last. */
export function rememberRowHeights(key: string, width: number, ids: readonly string[], heightOf: (id: string) => number | undefined): void {
    const heights = new Map<string, number>();

    for (let i = ids.length - 1; i >= 0 && heights.size < MAX_ROWS; i -= 1) {
        const height = heightOf(ids[i]!);

        // A row of a hidden thread has no height, which says nothing of the row.
        if (height !== undefined && height > 0) {
            heights.set(ids[i]!, height);
        }
    }

    if (heights.size === 0) {
        return;
    }

    threads.delete(key);
    threads.set(key, { width, heights });

    if (threads.size > MAX_THREADS) {
        threads.delete(threads.keys().next().value!);
    }
}

/*
 * What the rows of a thread were when it was last drawn at this width. Only ever a guess: the text, its size or the
 * language may have changed since, so a row is still measured before anyone sees it.
 */
export function knownRowHeights(key: string, width: number): ReadonlyMap<string, number> | null {
    const thread = threads.get(key);

    return thread?.width === width ? thread.heights : null;
}
