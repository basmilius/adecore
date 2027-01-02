'use no memo';
/*
 * Wraps `@tanstack/react-virtual`'s mutable virtualizer handle behind a fresh render snapshot so
 * `Timeline` itself compiles cleanly under the React Compiler, and stabilizes `getItemKey` while
 * row identities are unchanged so `measurementsCache` is not invalidated on content-only updates.
 */
import { defaultRangeExtractor, useVirtualizer, type VirtualItem, type Virtualizer } from '@tanstack/react-virtual';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { TimelineRow } from '../../host/timeline-row';
import { knownRowHeights, rememberRowHeights } from '../logic/row-heights';

const ESTIMATED_ROW_PX = 56;
const OVERSCAN = 8;

export interface TimelineVirtualizerOptions {
    /* Names the thread across mounts. */
    threadKey: string;
    rows: readonly TimelineRow[];
    count: number;
    scrollRef: RefObject<HTMLDivElement | null>;
    initialLayout: boolean;
    followRef: RefObject<boolean>;
    frameWidth: number;
    frameHeight: number;
    coveredHeight: number;
}

export interface TimelineVirtualizerSnapshot {
    virtualizer: Virtualizer<HTMLDivElement, Element>;
    totalSize: number;
    virtualRows: ReturnType<Virtualizer<HTMLDivElement, Element>['getVirtualItems']>;
    measurements: Virtualizer<HTMLDivElement, Element>['measurementsCache'];
    scrollTop: number;
    viewport: number;
    measureElement: Virtualizer<HTMLDivElement, Element>['measureElement'];
}

/*
 * Keeps one `getItemKey` function reference as long as the ordered list of row ids is unchanged,
 * returning a new function whenever any id is added, removed, reordered or replaced so the
 * virtualizer invalidates and rebuilds its measurement cache. A new `guess` of the heights does so too, since the
 * virtualizer reads its estimates only then.
 */
function createRowKeyGetter(): (rows: readonly TimelineRow[], guess: ReadonlyMap<string, number> | null) => (index: number) => string {
    let currentRows: readonly TimelineRow[] = [];
    let currentIds: string[] = [];
    let currentGuess: ReadonlyMap<string, number> | null = null;
    let getter = (index: number): string => currentRows[index]!.id;

    return (rows, guess) => {
        if (rows === currentRows && guess === currentGuess) {
            return getter;
        }

        const idsChanged = currentIds.length !== rows.length || rows.some((row, index) => row.id !== currentIds[index]);
        const guessChanged = guess !== currentGuess;
        currentRows = rows;
        currentGuess = guess;

        if (idsChanged || guessChanged) {
            currentIds = rows.map((row) => row.id);
            getter = (index: number) => currentRows[index]!.id;
        }

        return getter;
    };
}

/*
 * What a row is taken to be until it is measured. The heights of the last time this thread was drawn are looked up
 * once per thread and kept, since another guess for a row above the reader would move what they read.
 */
function createHeightGuess(): (threadKey: string, width: number) => ReadonlyMap<string, number> | null {
    let guessedFor: string | null = null;
    let heights: ReadonlyMap<string, number> | null = null;

    return (threadKey, width) => {
        if (threadKey !== guessedFor && width > 0) {
            guessedFor = threadKey;
            heights = knownRowHeights(threadKey, width);
        }

        return threadKey === guessedFor ? heights : null;
    };
}

/* The rows that fill the frame at the end of a thread, before the browser says where that end is. */
function rowsAtEnd(count: number, frameHeight: number, estimateSize: (index: number) => number, known: boolean): number[] {
    let first = count;
    let filled = 0;

    while (first > 0 && filled < frameHeight) {
        first -= 1;
        filled += estimateSize(first);
    }

    // The plain estimate is low, so it already takes in some of the rows above the view. Known heights do not.
    first = Math.max(0, first - (known ? OVERSCAN : OVERSCAN / 2));

    return Array.from({ length: count - first }, (_, index) => first + index);
}

/*
 * Tells the virtualizer it stands at the end before the browser reports the scroll there, a frame later, so the rows
 * it draws until then are the ones in view. `drawnSize` is the total size in the page, which the rows measured since
 * have moved on from.
 */
export function standAtEnd(virtualizer: Virtualizer<HTMLDivElement, Element>, drawnSize: number): void {
    const element = virtualizer.scrollElement;

    if (element !== null) {
        virtualizer.scrollOffset = Math.max(0, element.scrollHeight - element.clientHeight + virtualizer.getTotalSize() - drawnSize);
    }
}

/*
 * A row that grows out of view above the reader, such as one whose picture loads, moves what they read unless the
 * scroll follows. The library leaves that out while scrolling up, which is when those rows mount.
 */
function shiftsReader(row: VirtualItem, _delta: number, virtualizer: Virtualizer<HTMLDivElement, Element>): boolean {
    const top = virtualizer.scrollOffset ?? 0;

    return virtualizer.itemSizeCache.has(row.key) ? row.end <= top : row.start < top;
}

export function useTimelineVirtualizer({
    threadKey,
    rows,
    count,
    scrollRef,
    initialLayout,
    followRef,
    frameWidth,
    frameHeight,
    coveredHeight
}: TimelineVirtualizerOptions): TimelineVirtualizerSnapshot {
    const [resolveKeyGetter] = useState(createRowKeyGetter);
    const [guessHeights] = useState(createHeightGuess);
    const known = guessHeights(threadKey, frameWidth);
    const getItemKey = resolveKeyGetter(rows, known);
    const estimateSize = (index: number): number => known?.get(rows[index]!.id) ?? ESTIMATED_ROW_PX;

    // No `anchorTo: 'end'`: virtual end anchoring drifts when growth still fits without scrolling, so `Timeline` follows the browser's actual end.
    // oxlint-disable-next-line react/incompatible-library
    const virtualizer = useVirtualizer({
        count,
        getScrollElement: () => scrollRef.current,
        estimateSize,
        getItemKey,
        overscan: OVERSCAN,
        // A thread opens at its end, so its last rows are the ones to measure before it shows.
        rangeExtractor: (range) => {
            const indexes = defaultRangeExtractor(range);

            // Once its last row is measured, a thread that follows its end stands there (`standAtEnd`).
            if (!initialLayout || (followRef.current && virtualizer.itemSizeCache.has(getItemKey(range.count - 1)))) {
                return indexes;
            }

            const end = rowsAtEnd(range.count, frameHeight, estimateSize, known !== null);

            return followRef.current ? end : [...new Set([...indexes, ...end])].sort((left, right) => left - right);
        },
        measureElement: (element, entry) => Math.round(entry?.borderBoxSize?.[0]?.blockSize ?? (element as HTMLElement).offsetHeight),
        scrollPaddingEnd: coveredHeight
    });

    // Until the thread shows, the end is where it stands, and `Timeline` goes there once every row is measured.
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (row, delta, instance) =>
        !(initialLayout && followRef.current) && shiftsReader(row, delta, instance);

    const drawn = useRef({ rows, frameWidth });

    useLayoutEffect(() => {
        drawn.current = { rows, frameWidth };
    });

    useLayoutEffect(
        () => () => {
            const { rows: last, frameWidth: width } = drawn.current;

            rememberRowHeights(
                threadKey,
                width,
                last.map((row) => row.id),
                (id) => virtualizer.itemSizeCache.get(id)
            );
        },
        [threadKey, virtualizer]
    );

    return {
        virtualizer,
        totalSize: virtualizer.getTotalSize(),
        virtualRows: virtualizer.getVirtualItems(),
        measurements: virtualizer.measurementsCache,
        scrollTop: virtualizer.scrollOffset ?? 0,
        viewport: virtualizer.scrollRect?.height ?? 0,
        measureElement: virtualizer.measureElement
    };
}
