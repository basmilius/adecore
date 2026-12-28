import type { Engine, StatementResult } from '../protocol/index.ts';
import { firstKeyword } from '../sql-split.ts';
import { verbOf, wordsOf } from './statement-words.ts';

const PAGE_KEYWORDS: ReadonlySet<string> = new Set(['SELECT', 'WITH']);

/* What the helper takes for an export (`EXPORT_KEYWORDS` in `helper/src/sql.rs`). */
const EXPORT_KEYWORDS: ReadonlySet<string> = new Set(['SELECT', 'WITH', 'SHOW', 'PRAGMA', 'EXPLAIN', 'DESCRIBE', 'DESC', 'VALUES', 'TABLE']);

/* The pragmas an export takes with an argument, and the ones it refuses without one (`pragma_reads` in the same file). */
const PRAGMAS_WITH_ARGUMENT: ReadonlySet<string> = new Set([
    'FOREIGN_KEY_CHECK',
    'FOREIGN_KEY_LIST',
    'INDEX_INFO',
    'INDEX_LIST',
    'INDEX_XINFO',
    'INTEGRITY_CHECK',
    'QUICK_CHECK',
    'TABLE_INFO',
    'TABLE_LIST',
    'TABLE_XINFO'
]);
const ACTING_PRAGMAS: ReadonlySet<string> = new Set(['INCREMENTAL_VACUUM', 'OPTIMIZE', 'SHRINK_MEMORY', 'WAL_CHECKPOINT']);
const WRITING_VERBS: ReadonlySet<string> = new Set(['INSERT', 'REPLACE', 'UPDATE', 'DELETE']);

/* How a run ended, for the history: whether every statement worked, and how many rows they read or changed. */
export function outcomeOf(results: readonly StatementResult[]): { readonly ok: boolean; readonly rows: number } {
    return {
        ok: results.every((result) => result.kind !== 'error'),
        rows: results.reduce((sum, result) => sum + (result.kind === 'rows' ? result.rows.length : result.kind === 'done' ? result.affected : 0), 0)
    };
}

/* Whether a statement starts with one of the keywords and only reads, which the one behind a `WITH` need not do. */
function reads(sql: string, engine: Engine, keywords: ReadonlySet<string>): boolean {
    const verb = verbOf(wordsOf(sql, engine));

    return keywords.has(firstKeyword(sql, engine)) && (verb === undefined || !WRITING_VERBS.has(verb));
}

/* Whether the helper can wrap the statement to fetch a page of it: a read that starts with `SELECT` or `WITH`. */
export function isPageable(sql: string, engine: Engine): boolean {
    return reads(sql, engine, PAGE_KEYWORDS);
}

/* Whether a `PRAGMA` only reads. One whose name does not show, such as a quoted one, counts as writing. */
function pragmaReads(sql: string, engine: Engine): boolean {
    const argument = sql.search(/[=(]/);
    const [, ...names] = wordsOf(argument < 0 ? sql : sql.slice(0, argument), engine);
    const name = names.at(-1)?.word;

    return name !== undefined && (argument < 0 ? !ACTING_PRAGMAS.has(name) : PRAGMAS_WITH_ARGUMENT.has(name));
}

/* Whether the statement can run again for an export without writing twice. */
export function isExportable(sql: string, engine: Engine): boolean {
    return reads(sql, engine, EXPORT_KEYWORDS) && (firstKeyword(sql, engine) !== 'PRAGMA' || pragmaReads(sql, engine));
}
