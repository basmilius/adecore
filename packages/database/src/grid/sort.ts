import type { ColumnSort, SortDirection } from '../sql.ts';

export type GridSort = ColumnSort;

export function sortOnly(column: string, direction: SortDirection): GridSort[] {
    return [{ column, direction }];
}

export function sortStateOf(sorts: readonly GridSort[], column: string): { direction: SortDirection; position: number } | null {
    const index = sorts.findIndex((sort) => sort.column === column);

    return index < 0 ? null : { direction: sorts[index]!.direction, position: index + 1 };
}
