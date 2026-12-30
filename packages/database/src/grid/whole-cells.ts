import { formatNumber } from '@adecore/ui/format';
import type { TFunction } from 'i18next';
import type { DatabaseNotice } from '../actions.ts';
import type { Value } from '../protocol/index.ts';
import { isPreview, shownOfEdit, type Shown } from './display.ts';

/* Bytes of whole values one copy fetches at most, a byte of a binary value counting as the two hex digits it arrives in. Past it the copy would hold the clipboard and the session for too long. */
export const WHOLE_COPY_LIMIT = 16 * 1024 * 1024;

/* The helper runs the requests of a session one after another, so more at once would only wait in its queue. */
const PARALLEL_LOADS = 4;

export interface WholeCells {
    readonly rows: readonly (readonly Shown[])[];
    readonly previews: number;
    /* Whether the previews stayed because the whole values are larger than `WHOLE_COPY_LIMIT`, rather than because they could not be loaded. */
    readonly tooLarge: boolean;
}

interface Wanted {
    readonly row: number;
    readonly column: number;
}

/* The least a whole value takes, from its preview. A text counts in characters there, and it may have grown since the page was read. */
function expectedSize(cell: Shown): number {
    if (cell === null || typeof cell !== 'object' || cell.kind === 'default') {
        return 0;
    }

    return cell.kind === 'longText' ? cell.length : cell.length * 2;
}

function arrivedSize(value: Value): number {
    if (typeof value === 'string') {
        return new TextEncoder().encode(value).length;
    }

    return value !== null && typeof value === 'object' ? value.hex.length : 0;
}

/* What a copy tells about the values it holds cut off, or `null` when it holds them all whole. */
export function previewsNotice({ previews, tooLarge }: WholeCells, t: TFunction<'database'>): DatabaseNotice | null {
    if (previews === 0) {
        return null;
    }

    return {
        tone: 'error',
        title: t('grid.copyPreviews.title', { count: previews, formatted: formatNumber(previews) }),
        description: t(tooLarge ? 'grid.copyPreviews.tooLarge' : 'grid.copyPreviews.unavailable')
    };
}

/*
 * A block of cells with every preview replaced by the whole value `load` fetches for it, by its row and
 * column in the block. A cell `load` resolves `undefined` for, or rejects for, stays a preview. Once more than
 * `WHOLE_COPY_LIMIT` arrived, the loading stops and every one stays a preview.
 */
export async function loadWholeCells(
    rows: readonly (readonly Shown[])[],
    load: ((row: number, column: number) => Promise<Value | undefined>) | undefined
): Promise<WholeCells> {
    const wanted: Wanted[] = [];
    let expected = 0;

    rows.forEach((cells, row) =>
        cells.forEach((cell, column) => {
            if (isPreview(cell)) {
                wanted.push({ row, column });
                expected += expectedSize(cell);
            }
        })
    );

    if (wanted.length === 0) {
        return { rows, previews: 0, tooLarge: false };
    }

    if (load === undefined || expected > WHOLE_COPY_LIMIT) {
        return { rows, previews: wanted.length, tooLarge: load !== undefined };
    }

    const filled = rows.map((cells) => [...cells]);
    let arrived = 0;
    let previews = 0;
    let next = 0;

    const work = async (): Promise<void> => {
        while (next < wanted.length && arrived <= WHOLE_COPY_LIMIT) {
            const { row, column } = wanted[next]!;
            next += 1;
            const value = await load(row, column).catch(() => undefined);

            if (value === undefined) {
                previews += 1;
            } else {
                arrived += arrivedSize(value);
                filled[row]![column] = shownOfEdit(value);
            }
        }
    };

    await Promise.all(Array.from({ length: Math.min(PARALLEL_LOADS, wanted.length) }, work));

    return arrived > WHOLE_COPY_LIMIT ? { rows, previews: wanted.length, tooLarge: true } : { rows: filled, previews, tooLarge: false };
}
