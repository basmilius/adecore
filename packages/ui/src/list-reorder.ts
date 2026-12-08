import { useId, useRef, useState, type KeyboardEvent } from 'react';
import type { PointerDragHandlers } from './pointer-drag.ts';
import { usePointerPress } from './pointer-press.ts';

export interface ListReorderOptions {
    /** How many rows the list has, so Alt+ArrowDown stops at the last. */
    count: number;

    /** `to` is the index the row ends up at, counted after it left `from`. */
    onReorder(from: number, to: number): void;

    /** Rows drag by a handle inside them, which takes `handleProps`, rather than anywhere. */
    handle?: boolean;
}

export interface ListReorderRowProps extends Partial<PointerDragHandlers> {
    'data-reorder-list': string;
    'data-reorder-row': number;

    /** Where the theme draws the line a dragged row lands on. */
    'data-reorder-line'?: 'before' | 'after';

    onKeyDown(event: KeyboardEvent<HTMLElement>): void;
}

export interface ListReorder {
    rowProps(index: number): ListReorderRowProps;

    /** For the handle inside a row, with `handle` set. */
    handleProps(index: number): PointerDragHandlers;

    /** The index of the row being dragged. */
    dragging: number | null;
}

export interface ReorderSlot {
    readonly index: number;
    readonly side: 'before' | 'after';
}

export interface ReorderBox {
    readonly index: number;
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly right: number;
}

/*
 * The row a drop at `x`, `y` goes before or after: the nearest row beside the pointer, so a gap between
 * rows or a nested list between them keeps the line. Further than a row's height from every row is none.
 */
export function reorderSlotAt(boxes: readonly ReorderBox[], x: number, y: number): ReorderSlot | null {
    let nearest: { box: ReorderBox; distance: number } | null = null;

    for (const box of boxes) {
        if (x < box.left || x > box.right) {
            continue;
        }

        const distance = y < box.top ? box.top - y : y > box.bottom ? y - box.bottom : 0;

        if (nearest === null || distance < nearest.distance) {
            nearest = { box, distance };
        }
    }

    if (nearest === null || nearest.distance > nearest.box.bottom - nearest.box.top) {
        return null;
    }

    const { box } = nearest;

    return { index: box.index, side: y < (box.top + box.bottom) / 2 ? 'before' : 'after' };
}

/* Where the row from `from` ends up for a drop on `slot`, counted after it left `from`. */
export function reorderLanding(from: number, slot: ReorderSlot): number {
    const target = slot.side === 'after' ? slot.index + 1 : slot.index;

    return from < target ? target - 1 : target;
}

/** `list` with the item at `from` moved to `to`. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
    const next = [...list];
    const [item] = next.splice(from, 1);

    if (item === undefined) {
        return next;
    }

    next.splice(to, 0, item);

    return next;
}

const sameSlot = (one: ReorderSlot | null, other: ReorderSlot | null): boolean =>
    one === null || other === null ? one === other : one.index === other.index && one.side === other.side;

const boxesOf = (document: Document, list: string): ReorderBox[] =>
    [...document.querySelectorAll<HTMLElement>(`[data-reorder-list="${CSS.escape(list)}"]`)].map((row) => {
        const { top, bottom, left, right } = row.getBoundingClientRect();

        return { index: Number(row.dataset.reorderRow), top, bottom, left, right };
    });

/** Rows of one list that a person drags into another order, or moves with Alt+ArrowUp and Alt+ArrowDown. */
export function useListReorder(options: ListReorderOptions): ListReorder {
    // Rows of another list carry another id, so a row never lands there.
    const list = useId();
    const [dragging, setDragging] = useState<number | null>(null);
    const [slot, setSlot] = useState<ReorderSlot | null>(null);
    const landing = useRef<{ from: number; slot: ReorderSlot | null } | null>(null);

    const handlersOf = usePointerPress<number>({
        start: (index) => {
            landing.current = { from: index, slot: null };
            setDragging(index);

            return true;
        },
        move: (event) => {
            const held = landing.current;

            if (held === null) {
                return;
            }

            const found = reorderSlotAt(boxesOf(event.currentTarget.ownerDocument, list), event.clientX, event.clientY);
            const next = found === null || reorderLanding(held.from, found) === held.from ? null : found;

            if (!sameSlot(next, held.slot)) {
                held.slot = next;
                setSlot(next);
            }
        },
        end: (drop) => {
            const held = landing.current;

            landing.current = null;
            setDragging(null);
            setSlot(null);

            if (drop && held !== null && held.slot !== null) {
                options.onReorder(held.from, reorderLanding(held.from, held.slot));
            }
        }
    });

    const onKeyDown = (event: KeyboardEvent<HTMLElement>, index: number): void => {
        if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) {
            return;
        }

        event.preventDefault();

        const to = event.key === 'ArrowUp' ? index - 1 : index + 1;

        if (to >= 0 && to < options.count) {
            options.onReorder(index, to);
        }
    };

    return {
        rowProps: (index) => ({
            'data-reorder-list': list,
            'data-reorder-row': index,
            'data-reorder-line': slot?.index === index ? slot.side : undefined,
            onKeyDown: (event) => onKeyDown(event, index),
            ...(options.handle === true ? {} : handlersOf(index))
        }),
        handleProps: handlersOf,
        dragging
    };
}
