'use no memo';
/*
 * Wraps `@tanstack/react-virtual`'s mutable virtualizer handle behind a fresh render snapshot so
 * `Timeline` itself compiles cleanly under the React Compiler, and stabilizes `getItemKey` while
 * row identities are unchanged so `measurementsCache` is not invalidated on content-only updates.
 */
import { defaultRangeExtractor, useVirtualizer, type VirtualItem, type Virtualizer } from '@tanstack/react-virtual';
import { useState, type RefObject } from 'react';
import type { TimelineRow } from '../../host/timeline-row';

export interface TimelineVirtualizerOptions {
    rows: readonly TimelineRow[];
    count: number;
    scrollRef: RefObject<HTMLDivElement | null>;
    initialLayout: boolean;
    frameHeight: number;
    coveredHeight: number;
    estimatedRowPx: number;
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
 * virtualizer invalidates and rebuilds its measurement cache.
 */
function createRowKeyGetter(): (rows: readonly TimelineRow[]) => (index: number) => string {
    let currentRows: readonly TimelineRow[] = [];
    let currentIds: string[] = [];
    let getter = (index: number): string => currentRows[index]!.id;

    return (rows) => {
        if (rows === currentRows) {
            return getter;
        }

        const idsChanged = currentIds.length !== rows.length || rows.some((row, index) => row.id !== currentIds[index]);
        currentRows = rows;

        if (idsChanged) {
            currentIds = rows.map((row) => row.id);
            getter = (index: number) => currentRows[index]!.id;
        }

        return getter;
    };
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
    rows,
    count,
    scrollRef,
    initialLayout,
    frameHeight,
    coveredHeight,
    estimatedRowPx
}: TimelineVirtualizerOptions): TimelineVirtualizerSnapshot {
    const [resolveKeyGetter] = useState(createRowKeyGetter);
    const getItemKey = resolveKeyGetter(rows);

    // No `anchorTo: 'end'`: virtual end anchoring drifts when growth still fits without scrolling, so `Timeline` follows the browser's actual end.
    // oxlint-disable-next-line react/incompatible-library
    const virtualizer = useVirtualizer({
        count,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => estimatedRowPx,
        getItemKey,
        overscan: 8,
        // Include the end before the first pin, so its actual heights are known before revealing it.
        rangeExtractor: (range) => {
            const indexes = defaultRangeExtractor(range);

            if (!initialLayout) {
                return indexes;
            }

            const tail = Math.max(8, Math.ceil(frameHeight / estimatedRowPx));

            return [...new Set([...indexes, ...Array.from({ length: Math.min(tail, range.count) }, (_, index) => range.count - 1 - index)])].sort(
                (left, right) => left - right
            );
        },
        measureElement: (element, entry) => Math.round(entry?.borderBoxSize?.[0]?.blockSize ?? (element as HTMLElement).offsetHeight),
        scrollPaddingEnd: coveredHeight
    });

    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = shiftsReader;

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
