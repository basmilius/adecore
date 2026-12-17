import { quote, sqliteSchemaPrefix, tableName, type Dialect } from './dialect.ts';

export function dropTableSql(dialect: Dialect, schema: string, table: string): string {
    return `DROP TABLE ${tableName(dialect, schema, table)}`;
}

export function dropViewSql(dialect: Dialect, schema: string, view: string): string {
    return `DROP VIEW ${tableName(dialect, schema, view)}`;
}

/* SQLite has no `TRUNCATE`; deleting every row is what it does instead. */
export function truncateTableSql(dialect: Dialect, schema: string, table: string): string {
    return dialect.engine === 'sqlite' ? `DELETE FROM ${tableName(dialect, schema, table)}` : `TRUNCATE TABLE ${tableName(dialect, schema, table)}`;
}

export function renameTableSql(dialect: Dialect, schema: string, from: string, to: string): string {
    return dialect.engine === 'sqlite'
        ? `ALTER TABLE ${tableName(dialect, schema, from)} RENAME TO ${quote(dialect, to)}`
        : `RENAME TABLE ${tableName(dialect, schema, from)} TO ${tableName(dialect, schema, to)}`;
}

/* MySQL drops an index from the table it is on; SQLite names it alone, in its schema. */
export function dropIndexSql(dialect: Dialect, schema: string, table: string, index: string): string {
    return dialect.engine === 'sqlite'
        ? `DROP INDEX ${sqliteSchemaPrefix(dialect, schema)}${quote(dialect, index)}`
        : `DROP INDEX ${quote(dialect, index)} ON ${tableName(dialect, schema, table)}`;
}
