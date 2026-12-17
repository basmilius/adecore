import { valueOfCell, type Cell, type Value } from '../protocol/index.ts';
import type { Shown } from './display.ts';

/* The whole value of a cell, or `undefined` when it is only a preview (or a pending DEFAULT, which holds no value). */
export function wholeValueOf(cell: Shown): Value | undefined {
    return cell !== null && typeof cell === 'object' && cell.kind === 'default' ? undefined : valueOfCell(cell as Cell);
}

export function previewValueOf(cell: Shown): Value {
    const whole = wholeValueOf(cell);

    if (whole !== undefined) {
        return whole;
    }

    if (cell !== null && typeof cell === 'object') {
        if (cell.kind === 'longText') {
            return cell.preview;
        }

        if (cell.kind === 'binary') {
            return { kind: 'binary', hex: cell.hex };
        }
    }

    return null;
}
