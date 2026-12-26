import type { Engine, StatementResult } from '../protocol/index.ts';
import { firstKeyword } from '../sql-split.ts';
import { verbOf, wordsOf } from './statement-words.ts';

const PAGE_KEYWORDS: ReadonlySet<string> = new Set(['SELECT', 'WITH']);

/* What the helper takes for an export (`EXPORT_KEYWORDS` in `helper/src/sql.rs`). */
const EXPORT_KEYWORDS: ReadonlySet<string> = new Set(['SELECT', 'WITH', 'SHOW', 'PRAGMA', 'EXPLAIN', 'DESCRIBE', 'DESC', 'VALUES', 'TABLE']);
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

/* Whether the statement can run again for an export without writing twice. */
export function isExportable(sql: string, engine: Engine): boolean {
    return reads(sql, engine, EXPORT_KEYWORDS);
}
