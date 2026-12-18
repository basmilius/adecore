import type { CellPosition } from './navigation.ts';

/* A block of cells, both ends included. Columns are positions as drawn, so a block stays rectangular on screen. */
interface CellRect {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
}

export function rectBetween(from: CellPosition, to: CellPosition): CellRect {
    return {
        top: Math.min(from.row, to.row),
        bottom: Math.max(from.row, to.row),
        left: Math.min(from.column, to.column),
        right: Math.max(from.column, to.column)
    };
}

export function rectContains(rect: CellRect | null, row: number, column: number): boolean {
    return rect !== null && row >= rect.top && row <= rect.bottom && column >= rect.left && column <= rect.right;
}

export function fullRect(rows: number, columns: number): CellRect | null {
    return rows === 0 || columns === 0 ? null : { top: 0, bottom: rows - 1, left: 0, right: columns - 1 };
}

export function rectSize(rect: CellRect): { rows: number; columns: number } {
    return { rows: rect.bottom - rect.top + 1, columns: rect.right - rect.left + 1 };
}
