import { DatabaseRequestError, type DatabaseSession, type RequestOptions } from '../client/types.ts';
import { valueOfCell, type RowKey, type RowsResult, type TableStructure, type Value } from '../protocol/index.ts';
import { originalKey, rowKeyOf, valuesEqual, type PendingChanges } from './pending.ts';

/* A row a person edited in cells that no longer hold on the server what the page showed. */
export interface EditConflict {
    readonly row: number;
    readonly key: RowKey;
    /* What the server holds now, by column. */
    readonly theirs: Readonly<Record<string, Value>>;
}

/* Whether a person already chose about this row while the server held these values, so a value that changed once more is asked about again. */
export function isSettled(conflict: EditConflict, settled: readonly EditConflict[]): boolean {
    return settled.some(
        (chosen) =>
            chosen.row === conflict.row &&
            Object.entries(conflict.theirs).every(([column, value]) => {
                const seen = chosen.theirs[column];

                return seen !== undefined && valuesEqual(seen, value);
            })
    );
}

interface EditedPage {
    readonly schema: string;
    readonly table: string;
    readonly structure: TableStructure;
    readonly loaded: RowsResult;
    readonly pending: PendingChanges;
}

/*
 * An update only names the row by its key, so the server takes it over whatever somebody else put in
 * the cell since. This reads the edited cells again and says which hold another value now. A cell the
 * page only has a preview of goes by the whole value its edit started from, and without one it counts
 * as changed: two long texts can share their start and their length. A row that is gone is left to the
 * submit, which refuses it.
 */
export async function findEditConflicts(
    session: DatabaseSession,
    { schema, table, structure, loaded, pending }: EditedPage,
    options?: RequestOptions
): Promise<EditConflict[]> {
    const checked = Object.entries(pending.edits)
        .filter(([row]) => !pending.deletes.has(Number(row)))
        .map(async ([position, edits]): Promise<EditConflict | null> => {
            const row = Number(position);
            const key = rowKeyOf(structure, loaded, row);

            if (key === null) {
                return null;
            }

            const changed = await Promise.all(
                Object.entries(edits).map(async ([column, mine]): Promise<[string, Value] | null> => {
                    const index = loaded.columns.findIndex((entry) => entry.name === column);
                    const held = valueOfCell(loaded.rows[row]?.[index] ?? null);
                    const shown = held === undefined ? pending.originals[originalKey(row, column)] : held;
                    const theirs = await session.cell(schema, table, key, column, options);

                    return valuesEqual(theirs, shown) || valuesEqual(theirs, mine) ? null : [column, theirs];
                })
            ).catch((error: unknown): ([string, Value] | null)[] => {
                if (error instanceof DatabaseRequestError && error.code === 'conflict') {
                    return [];
                }

                throw error;
            });

            const theirs = changed.filter((entry): entry is [string, Value] => entry !== null);

            return theirs.length === 0 ? null : { row, key, theirs: Object.fromEntries(theirs) };
        });

    return (await Promise.all(checked)).filter((conflict) => conflict !== null);
}
