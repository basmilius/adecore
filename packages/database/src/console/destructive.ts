import type { Engine } from '../protocol/index.ts';
import { splitStatements } from '../sql-split.ts';
import { verbOf, wordsOf } from './statement-words.ts';

export type DestructiveKind = 'drop' | 'truncate' | 'delete' | 'update' | 'alterDrop';

/* A statement that takes data or structure away with no way back, and why it counts. */
export interface DestructiveStatement {
    readonly sql: string;
    readonly kind: DestructiveKind;
}

function kindOf(sql: string, engine: Engine): DestructiveKind | null {
    const words = wordsOf(sql, engine);
    const verb = verbOf(words);

    if (verb === 'DROP') {
        return 'drop';
    }

    if (verb === 'TRUNCATE') {
        return 'truncate';
    }

    if (verb === 'ALTER') {
        return words.some(({ word }) => word === 'DROP') ? 'alterDrop' : null;
    }

    if (verb !== 'DELETE' && verb !== 'UPDATE') {
        return null;
    }

    const filtered = words.some(({ word, depth }) => word === 'WHERE' && depth === 0);

    return filtered ? null : verb === 'DELETE' ? 'delete' : 'update';
}

/* The statements of a script that drop, truncate, or delete or update without a `WHERE`. */
export function findDestructive(sql: string, engine: Engine): DestructiveStatement[] {
    return splitStatements(sql, engine).flatMap((statement) => {
        const kind = kindOf(statement.text, engine);

        return kind === null ? [] : [{ sql: statement.text, kind }];
    });
}
