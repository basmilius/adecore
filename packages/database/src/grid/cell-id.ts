/* The id of a cell, which the grid's `aria-activedescendant` points at. */
export function cellIdOf(gridId: string, row: number, column: number): string {
    return `${gridId}-${row}-${column}`;
}
