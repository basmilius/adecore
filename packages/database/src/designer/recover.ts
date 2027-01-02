import type { DatabaseSession } from '../client/types.ts';
import type { StatementResult } from '../protocol/index.ts';

const REBUILD_START = 'PRAGMA foreign_keys=OFF';

/* Whether a failed script changed the table all the same: what ran before the error stands, except in a transaction it did not get to commit. */
export function leftChanges(statements: readonly string[], results: readonly StatementResult[]): boolean {
    const ran = results.filter((result) => result.kind !== 'error').map((result) => result.sql.trim().toUpperCase());

    return statements.includes('BEGIN') ? ran.includes('COMMIT') : ran.length > 0;
}

/*
 * A failed rebuild leaves SQLite with a transaction it began and foreign keys it switched off.
 * Only a transaction this script began is rolled back, since one the person had open is theirs.
 */
export async function recoverFrom(session: DatabaseSession, statements: readonly string[], failedSql: string, inTransaction: boolean): Promise<void> {
    try {
        if (inTransaction && statements.includes('BEGIN') && failedSql.trim().toUpperCase() !== 'BEGIN') {
            await session.transaction('rollback');
        }

        if (statements[0] === REBUILD_START) {
            await session.execute('PRAGMA foreign_keys=ON');
        }
    } catch {
        // The error of the statement that failed is the one worth showing.
    }
}
