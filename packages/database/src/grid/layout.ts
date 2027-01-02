/* The measures of the grid, in whole pixels. Row and header heights are steps of the 4px spacing scale. */
export const ROW_HEIGHT = 28;
export const HEADER_HEIGHT = 32;
export const MIN_COLUMN_WIDTH = 64;
export const MAX_COLUMN_WIDTH = 320;

/* How far a drag may widen a column; the estimate stops at `MAX_COLUMN_WIDTH`, a person may go further. */
export const MAX_RESIZED_WIDTH = 1200;

export const MAX_FIT_WIDTH = 640;

/* The window of drawn rows moves in blocks of this many rows, so a scroll within a block draws nothing. */
export const ROW_BLOCK = 16;

const DOUBLE_CLICK_MS = 350;

/* What a viewport is taken to be until it is measured, so a first paint already holds rows. */
export const FALLBACK_VIEWPORT_HEIGHT = 600;

/* A glyph of the 13px mono face is 7.8px wide; a whole pixel on the safe side. */
const CHARACTER_WIDTH = 8;
const CELL_PADDING = 24;
const KEY_ICON_ROOM = 18;
const GUTTER_MIN_WIDTH = 40;

/* How many rows of a page an estimated width looks at. */
export const SAMPLE_ROWS = 50;

/* The arrow and the position number a sorted header carries after its name. */
const SORT_ROOM = 24;

interface VisibleRange {
    readonly start: number;
    readonly end: number;
}

export function scrollBlock(top: number): number {
    return Math.floor(Math.max(0, top) / (ROW_BLOCK * ROW_HEIGHT));
}

/*
 * The rows to draw while the top of a viewport `height` pixels tall is in `block`: those in view and a
 * viewport more on each side, rounded out to whole blocks. A fast scroll finds its next rows drawn, and
 * the window moves, and the grid draws, once per block instead of once per row.
 */
export function drawnRange(block: number, height: number, count: number): VisibleRange {
    if (count <= 0 || height <= 0) {
        return { start: 0, end: 0 };
    }

    const page = Math.ceil(height / ROW_HEIGHT);
    const top = Math.max(0, block) * ROW_BLOCK;
    const start = Math.max(0, Math.floor((top - page) / ROW_BLOCK) * ROW_BLOCK);
    const end = Math.min(count, Math.ceil((top + ROW_BLOCK + 2 * page) / ROW_BLOCK) * ROW_BLOCK);

    return { start: Math.min(start, end), end };
}

/*
 * Where to scroll so that an item at `start` that is `size` long is in view. `leading` is the part of
 * the viewport a sticky header or gutter covers. Returns `scroll` itself when the item is already visible.
 */
export function scrollToReveal(start: number, size: number, scroll: number, viewport: number, leading: number): number {
    if (start < scroll + leading) {
        return Math.max(0, start - leading);
    }

    if (start + size > scroll + viewport) {
        return Math.max(0, start + size - viewport);
    }

    return scroll;
}

export function columnOffsets(widths: readonly number[]): number[] {
    let offset = 0;

    return widths.map((width) => {
        const left = offset;
        offset += width;

        return left;
    });
}

export function gutterWidth(rowCount: number): number {
    return Math.max(GUTTER_MIN_WIDTH, String(Math.max(rowCount, 1)).length * CHARACTER_WIDTH + CELL_PADDING);
}

export function clampColumnWidth(width: number): number {
    return Math.max(MIN_COLUMN_WIDTH, Math.min(Math.ceil(width), MAX_COLUMN_WIDTH));
}

function bodyWidth(texts: readonly string[]): number {
    return texts.reduce((longest, text) => Math.max(longest, text.length), 0) * CHARACTER_WIDTH;
}

function headerWidth(header: string, keyed: boolean): number {
    return header.length * CHARACTER_WIDTH + (keyed ? KEY_ICON_ROOM : 0) + SORT_ROOM;
}

export function estimateColumnWidth(header: string, samples: readonly string[], keyed: boolean): number {
    return clampColumnWidth(Math.max(bodyWidth(samples.slice(0, SAMPLE_ROWS)), headerWidth(header, keyed)) + CELL_PADDING);
}

export function fitColumnWidth(header: string, texts: readonly string[], keyed: boolean): number {
    return Math.max(MIN_COLUMN_WIDTH, Math.min(Math.ceil(Math.max(bodyWidth(texts), headerWidth(header, keyed)) + CELL_PADDING), MAX_FIT_WIDTH));
}

export function isDoubleClick(previous: number | null, now: number): boolean {
    return previous !== null && now - previous <= DOUBLE_CLICK_MS;
}

/*
 * The estimated widths of a new page, never narrower than they were. A page with longer content widens
 * a column; a page with shorter content leaves it, so a sort does not make columns jump.
 */
export function growWidths(previous: readonly number[], next: readonly number[]): number[] {
    return next.map((width, index) => Math.max(width, previous[index] ?? 0));
}
