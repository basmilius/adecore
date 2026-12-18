import type { ForeignKeyInfo } from '../protocol/index.ts';

/* The target of a foreign key as SQL writes it: `schema.table(column, column)`. */
export function referenceOf(key: ForeignKeyInfo): string {
    return `${key.referencedSchema}.${key.referencedTable}(${key.referencedColumns.join(', ')})`;
}
