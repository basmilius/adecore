import type { Dialect } from './dialect.ts';
import type { IndexDraft, TableDraft } from './draft.ts';

/* What stops a draft from becoming SQL. `subject` names the item it is about, empty for the table itself. */
export interface DraftProblem {
    readonly code: 'tableName' | 'noColumns' | 'columnName' | 'columnDuplicate' | 'columnType' | 'indexName' | 'indexColumns' | 'foreignKey';
    readonly subject: string;
}

/* An index on expressions alone has no columns to show. It is fine as the table has it, which `original` tells. */
function isExpressionIndex(original: TableDraft | null, index: IndexDraft): boolean {
    return original?.indexes.some((before) => before.key === index.key && before.columns.length === 0 && before.unique === index.unique) ?? false;
}

/* `original` is the draft of the table as it is, `null` for one that does not exist yet. */
export function validateDraft(dialect: Dialect, draft: TableDraft, original: TableDraft | null = null): DraftProblem[] {
    const problems: DraftProblem[] = [];

    if (draft.name.trim() === '') {
        problems.push({ code: 'tableName', subject: '' });
    }

    if (draft.columns.length === 0) {
        problems.push({ code: 'noColumns', subject: '' });
    }

    const seen = new Set<string>();

    for (const column of draft.columns) {
        const folded = column.name.toLowerCase();

        if (column.name.trim() === '') {
            problems.push({ code: 'columnName', subject: '' });
        } else if (seen.has(folded)) {
            problems.push({ code: 'columnDuplicate', subject: column.name });
        }

        seen.add(folded);

        if (dialect.engine === 'mysql' && column.type.trim() === '' && column.name.trim() !== '') {
            problems.push({ code: 'columnType', subject: column.name });
        }
    }

    for (const index of draft.indexes) {
        if (index.columns.length === 0 && !isExpressionIndex(original, index)) {
            problems.push({ code: 'indexColumns', subject: index.name });
        }

        if (dialect.engine === 'sqlite' && index.name.trim() === '') {
            problems.push({ code: 'indexName', subject: '' });
        }
    }

    for (const foreignKey of draft.foreignKeys) {
        const complete =
            foreignKey.columns.length > 0 && foreignKey.referencedTable !== '' && foreignKey.referencedColumns.length === foreignKey.columns.length;

        if (!complete) {
            problems.push({ code: 'foreignKey', subject: foreignKey.name });
        }
    }

    return problems;
}
