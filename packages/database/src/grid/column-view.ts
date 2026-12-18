/* Which columns of a grid are hidden and which are pinned, by their index in the columns the grid was given. */
export interface ColumnView {
    readonly hidden: ReadonlySet<number>;
    /* In the order they were pinned, which is the order they sit in. */
    readonly pinned: readonly number[];
}

export const NO_COLUMN_VIEW: ColumnView = { hidden: new Set(), pinned: [] };

function shownPins(count: number, view: ColumnView): number[] {
    return view.pinned.filter((index) => index < count && !view.hidden.has(index));
}

export function displayOrder(count: number, view: ColumnView): number[] {
    const pinned = shownPins(count, view);
    const rest: number[] = [];

    for (let i = 0; i < count; i++) {
        if (!view.hidden.has(i) && !pinned.includes(i)) {
            rest.push(i);
        }
    }

    return [...pinned, ...rest];
}

export function hideColumn(view: ColumnView, index: number): ColumnView {
    return {
        hidden: new Set([...view.hidden, index]),
        pinned: view.pinned.filter((pinned) => pinned !== index)
    };
}

export function showAllColumns(view: ColumnView): ColumnView {
    return { ...view, hidden: new Set() };
}

export function togglePin(view: ColumnView, index: number): ColumnView {
    return {
        ...view,
        pinned: view.pinned.includes(index) ? view.pinned.filter((pinned) => pinned !== index) : [...view.pinned, index]
    };
}

export function pinnedCount(count: number, view: ColumnView): number {
    return shownPins(count, view).length;
}
