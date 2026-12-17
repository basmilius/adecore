import { isModHeld, type KeyLike } from './shortcut.ts';

/* The rows picked in a list, by key, in the list's order. */
export interface ListSelection {
    readonly keys: readonly string[];

    /* Where a ⇧-click range starts: the row clicked last without ⇧. */
    readonly anchor: string | null;

    /* The keys the last ⇧-click added, which the next ⇧-click from the same anchor replaces. */
    readonly range: readonly string[];
}

/* A plain click picks only the row, ⌘ (Ctrl off the Mac) adds or drops it, ⇧ extends from the anchor. */
export type SelectionGesture = 'only' | 'toggle' | 'extend';

export const NO_LIST_SELECTION: ListSelection = { keys: [], anchor: null, range: [] };

export function selectionGestureOf(event: Pick<KeyLike, 'metaKey' | 'ctrlKey' | 'shiftKey'>, apple: boolean): SelectionGesture {
    if (event.shiftKey) {
        return 'extend';
    }

    return isModHeld(event, apple) ? 'toggle' : 'only';
}

/* The keys of `order` that are in `keys`, so a selection always reads top to bottom and drops rows that left the list. */
function inOrder(order: readonly string[], keys: Iterable<string>): string[] {
    const set = new Set(keys);

    return order.filter((key) => set.has(key));
}

function extendFrom(order: readonly string[], selection: ListSelection, anchor: string, key: string): ListSelection {
    const from = order.indexOf(anchor);
    const to = order.indexOf(key);
    const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    const kept = selection.anchor === anchor ? selection.keys.filter((entry) => !selection.range.includes(entry) || entry === anchor) : selection.keys;

    return { keys: inOrder(order, [...kept, ...range]), anchor, range };
}

/* The selection after a click on `key`, the way a list on the Mac answers it. */
export function selectInList(order: readonly string[], selection: ListSelection, key: string, gesture: SelectionGesture): ListSelection {
    const only: ListSelection = { keys: [key], anchor: key, range: [] };

    if (gesture === 'only' || !order.includes(key)) {
        return only;
    }

    if (gesture === 'toggle') {
        const keys = selection.keys.includes(key) ? selection.keys.filter((entry) => entry !== key) : [...selection.keys, key];

        return { keys: inOrder(order, keys), anchor: key, range: [] };
    }

    const { anchor } = selection;

    if (anchor === null || !order.includes(anchor)) {
        return only;
    }

    return extendFrom(order, selection, anchor, key);
}

/* Every row, with the anchor kept where it was. */
export function selectAllInList(order: readonly string[], selection: ListSelection): ListSelection {
    return {
        keys: [...order],
        anchor: selection.anchor ?? order[0] ?? null,
        range: []
    };
}

/*
 * The selection after ⇧↑ (`step` -1) or ⇧↓ (1) from the row with the focus, and the row the focus moves to. The range
 * grows away from the anchor and shrinks back toward it; without an anchor in the list it starts at the focus.
 */
export function extendInList(
    order: readonly string[],
    selection: ListSelection,
    focus: string,
    step: -1 | 1
): { readonly selection: ListSelection; readonly focus: string } {
    const at = order.indexOf(focus);
    const next = order[at + step];

    if (at < 0 || next === undefined) {
        return { selection, focus };
    }

    const anchor = selection.anchor !== null && order.includes(selection.anchor) ? selection.anchor : focus;

    return { selection: extendFrom(order, selection, anchor, next), focus: next };
}
