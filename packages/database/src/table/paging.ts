export const PAGE_SIZES = [100, 500, 1000] as const;
export const DEFAULT_PAGE_SIZE = 500;

export interface PageBounds {
    /* One-based number of the first and last row on the page; both 0 on an empty page, also on one past the last row. */
    readonly from: number;
    readonly to: number;
    /* The number of rows in the table when known, else the least it can be (`exact` is then false). */
    readonly total: number;
    readonly exact: boolean;
    readonly hasPrevious: boolean;
    readonly hasNext: boolean;
}

/*
 * Where a page sits. Without a count, a page that `hasMore` says only that one row exists past it, so
 * the total is that many and the footer writes it as `501+`. An empty page further on says only that the
 * table ends before it, such as after the rows of the last page were deleted.
 */
export function pageBounds(offset: number, rowCount: number, hasMore: boolean, counted: number | null): PageBounds {
    if (rowCount === 0 && offset > 0) {
        return { from: 0, to: 0, total: counted ?? 0, exact: counted !== null, hasPrevious: true, hasNext: false };
    }

    const exact = counted !== null || !hasMore;
    const total = counted ?? (hasMore ? offset + rowCount + 1 : offset + rowCount);

    return {
        from: rowCount === 0 ? 0 : offset + 1,
        to: offset + rowCount,
        total,
        exact,
        hasPrevious: offset > 0,
        hasNext: counted === null ? hasMore : offset + rowCount < counted
    };
}

export function lastPageOffset(total: number, pageSize: number): number {
    return total <= 0 ? 0 : Math.floor((total - 1) / pageSize) * pageSize;
}
