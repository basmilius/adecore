import { valueOfCell, type Cell, type EditValue, type RowChange, type RowKey, type RowsResult, type TableStructure, type Value } from '../protocol/index.ts';

interface InsertedRow {
    /* Unique among the inserted rows; the grid keys the row by it. */
    readonly id: number;
    readonly values: Readonly<Record<string, EditValue>>;
}

/*
 * What a person changed on one page of a table and has not submitted yet. Rows are named by their
 * index in the page as loaded, so a pending set belongs to that page and is dropped with it.
 */
export interface PendingChanges {
    readonly edits: Readonly<Record<number, Readonly<Record<string, EditValue>>>>;
    /* The whole value an edit of a preview started from, by `originalKey`. An edit without one was made without reading the cell. */
    readonly originals: Readonly<Record<string, Value>>;
    readonly inserts: readonly InsertedRow[];
    readonly deletes: ReadonlySet<number>;
}

export const emptyPending: PendingChanges = { edits: {}, originals: {}, inserts: [], deletes: new Set() };

export function originalKey(row: number, column: string): string {
    return `${row}:${column}`;
}

/* How many row changes a submit sends: an edited row that is also deleted counts once, as the delete. */
export function pendingCount(pending: PendingChanges): number {
    return Object.keys(pending.edits).filter((row) => !pending.deletes.has(Number(row))).length + pending.inserts.length + pending.deletes.size;
}

/* A boolean goes to the server as `true` or `false` and comes back from most of them as 1 or 0. */
function plainValue(value: EditValue): EditValue {
    return typeof value === 'boolean' ? Number(value) : value;
}

export function valuesEqual(left: EditValue | undefined, right: EditValue | undefined): boolean {
    if (left === undefined || right === undefined) {
        return false;
    }

    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
        return plainValue(left) === plainValue(right);
    }

    return left.kind === right.kind && (left.kind !== 'binary' || (right.kind === 'binary' && left.hex === right.hex));
}

/*
 * Sets a cell of a loaded row; setting it back to what the row held removes the edit. `read` is the whole
 * value the editor showed for a preview. The first edit of a cell decides it, since later ones start from that edit.
 */
export function setEdit(pending: PendingChanges, row: number, column: string, value: EditValue, original: Cell, read?: Value): PendingChanges {
    const { [row]: current = {}, ...others } = pending.edits;
    const { [column]: replaced, ...kept } = current;
    const { [originalKey(row, column)]: former, ...originals } = pending.originals;
    const started = replaced === undefined ? read : former;
    const whole = valueOfCell(original);

    if (valuesEqual(value, whole === undefined ? started : whole)) {
        return { ...pending, edits: Object.keys(kept).length === 0 ? others : { ...others, [row]: kept }, originals };
    }

    return {
        ...pending,
        edits: { ...others, [row]: { ...kept, [column]: value } },
        originals: started === undefined ? originals : { ...originals, [originalKey(row, column)]: started }
    };
}

export function addInsertWith(pending: PendingChanges, values: Readonly<Record<string, EditValue>>): PendingChanges {
    return {
        ...pending,
        inserts: [...pending.inserts, { id: pending.inserts.reduce((highest, row) => Math.max(highest, row.id), 0) + 1, values }]
    };
}

export function setInsertValue(pending: PendingChanges, id: number, column: string, value: EditValue): PendingChanges {
    return {
        ...pending,
        inserts: pending.inserts.map((row) => (row.id === id ? { ...row, values: { ...row.values, [column]: value } } : row))
    };
}

export function removeInsert(pending: PendingChanges, id: number): PendingChanges {
    return { ...pending, inserts: pending.inserts.filter((row) => row.id !== id) };
}

export function markDeleted(pending: PendingChanges, rows: readonly number[]): PendingChanges {
    return {
        ...pending,
        deletes: new Set([...pending.deletes, ...rows])
    };
}

function withoutOriginals(pending: PendingChanges, row: number, columns: readonly string[]): PendingChanges['originals'] {
    const dropped = new Set(columns.map((column) => originalKey(row, column)));

    return Object.fromEntries(Object.entries(pending.originals).filter(([key]) => !dropped.has(key)));
}

export function revertRow(pending: PendingChanges, row: number): PendingChanges {
    const { [row]: dropped = {}, ...edits } = pending.edits;
    const deletes = new Set(pending.deletes);
    deletes.delete(row);

    return { ...pending, edits, originals: withoutOriginals(pending, row, Object.keys(dropped)), deletes };
}

/* Drops the edits of these columns of one row and keeps its others. */
export function dropEdits(pending: PendingChanges, row: number, columns: readonly string[]): PendingChanges {
    const { [row]: current = {}, ...others } = pending.edits;
    const kept = Object.entries(current).filter(([column]) => !columns.includes(column));

    return {
        ...pending,
        edits: kept.length === 0 ? others : { ...others, [row]: Object.fromEntries(kept) },
        originals: withoutOriginals(pending, row, columns)
    };
}

export interface RowSelectionRefs {
    readonly loaded: readonly number[];
    readonly inserted: readonly number[];
}

export function revertRows(pending: PendingChanges, rows: RowSelectionRefs): PendingChanges {
    const reverted = rows.loaded.reduce(revertRow, pending);

    return { ...reverted, inserts: reverted.inserts.filter((row) => !rows.inserted.includes(row.id)) };
}

export function hasRowChanges(pending: PendingChanges, rows: RowSelectionRefs): boolean {
    return (
        rows.loaded.some((row) => pending.edits[row] !== undefined || pending.deletes.has(row)) || pending.inserts.some((row) => rows.inserted.includes(row.id))
    );
}

type LoadedRows = Pick<RowsResult, 'columns' | 'rows'>;

/*
 * The key that picks out one loaded row, from its own values in the columns of the structure's row
 * key. `null` when the table has no row key, or a key cell is only a preview, in which case the row
 * cannot be told apart safely and stays read only.
 */
export function rowKeyOf(structure: TableStructure, loaded: LoadedRows, row: number): RowKey | null {
    const cells = loaded.rows[row];

    if (structure.rowKey === null || cells === undefined) {
        return null;
    }

    const key: Record<string, Value> = {};

    for (const name of structure.rowKey) {
        const index = loaded.columns.findIndex((column) => column.name === name);
        const value = index < 0 ? undefined : valueOfCell(cells[index] as Cell);

        if (value === undefined) {
            return null;
        }

        key[name] = value;
    }

    return key;
}

/* Updates, then deletes, then inserts, all computed against the page as loaded. Throws for a change on a row without a usable key, which the grid never lets a person make. */
export function toRowChanges(structure: TableStructure, loaded: LoadedRows, pending: PendingChanges): RowChange[] {
    const keyOf = (row: number): RowKey => {
        const key = rowKeyOf(structure, loaded, row);

        if (key === null) {
            throw new Error(`Row ${row + 1} of ${structure.name} has no usable key.`);
        }

        return key;
    };

    const updates = Object.keys(pending.edits)
        .map(Number)
        .filter((row) => !pending.deletes.has(row))
        .sort((left, right) => left - right)
        .map((row): RowChange => ({ kind: 'update', key: keyOf(row), values: pending.edits[row]! }));

    const deletes = [...pending.deletes].sort((left, right) => left - right).map((row): RowChange => ({ kind: 'delete', key: keyOf(row) }));
    const inserts = pending.inserts.map((row): RowChange => ({ kind: 'insert', values: row.values }));

    return [...updates, ...deletes, ...inserts];
}

export function valueText(value: Value): string {
    if (value === null) {
        return 'NULL';
    }

    if (typeof value === 'object') {
        return `0x${value.hex}`;
    }

    return typeof value === 'string' ? `'${value}'` : String(value);
}

export function describeKey(key: RowKey): string {
    return Object.entries(key)
        .map(([column, value]) => `${column} = ${valueText(value)}`)
        .join(', ');
}
