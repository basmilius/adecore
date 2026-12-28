import { sqlLiteral } from '../sql.ts';
import { columnSql } from './column.ts';
import { columnList, quote, sqliteSchemaPrefix, tableName, type Dialect } from './dialect.ts';
import { isAutoIndex, type ForeignKeyDraft, type IndexDraft, type TableDraft } from './draft.ts';
import { indexConditionOf, indexTargetOf, type KeyClauses, type TableOptions } from './parse.ts';

const INDENT = '    ';

export function foreignKeySql(dialect: Dialect, schema: string, foreignKey: ForeignKeyDraft): string {
    const sqlite = dialect.engine === 'sqlite';

    // SQLite cannot name another schema in a reference, and MySQL needs one only for another database.
    const target =
        sqlite || foreignKey.referencedSchema === '' || foreignKey.referencedSchema === schema
            ? quote(dialect, foreignKey.referencedTable)
            : `${quote(dialect, foreignKey.referencedSchema)}.${quote(dialect, foreignKey.referencedTable)}`;

    const parts = [
        ...(foreignKey.name === '' ? [] : [`CONSTRAINT ${quote(dialect, foreignKey.name)}`]),
        `FOREIGN KEY (${columnList(dialect, foreignKey.columns)})`,
        `REFERENCES ${target} (${columnList(dialect, foreignKey.referencedColumns)})`
    ];

    if (foreignKey.onUpdate !== null) {
        parts.push(`ON UPDATE ${foreignKey.onUpdate}`);
    }

    if (foreignKey.onDelete !== null) {
        parts.push(`ON DELETE ${foreignKey.onDelete}`);
    }

    if (foreignKey.timing !== undefined) {
        parts.push(foreignKey.timing);
    }

    return parts.join(' ');
}

/* `ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 ...`: the options that say something, and with `against` only those that differ from it. */
export function mysqlOptionsSql(options: TableOptions, against?: TableOptions): string[] {
    // Only a comment can be emptied; an engine, a character set or a collation has no empty value to ask for.
    const changed = (field: 'engine' | 'charset' | 'collation' | 'comment'): boolean =>
        options[field] !== against?.[field] && (options[field] !== '' || (field === 'comment' && against !== undefined));

    return [
        ...(changed('engine') ? [`ENGINE=${options.engine}`] : []),
        ...(changed('charset') ? [`DEFAULT CHARSET=${options.charset}`] : []),
        ...(changed('collation') ? [`COLLATE=${options.collation}`] : []),
        ...(changed('comment') ? [`COMMENT=${sqlLiteral('mysql', options.comment)}`] : [])
    ];
}

function sqliteOptionsSql(options: TableOptions): string[] {
    return [...(options.strict ? ['STRICT'] : []), ...(options.withoutRowid ? ['WITHOUT ROWID'] : [])];
}

export function inlineIndexSql(dialect: Dialect, index: IndexDraft): string {
    return [
        index.unique ? 'UNIQUE INDEX' : 'INDEX',
        ...(index.name === '' ? [] : [quote(dialect, index.name)]),
        `(${columnList(dialect, index.columns)})`
    ].join(' ');
}

function createIndexHead(dialect: Dialect, schema: string, index: Pick<IndexDraft, 'name' | 'unique'>): string {
    return `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${dialect.engine === 'sqlite' ? sqliteSchemaPrefix(dialect, schema) : ''}${quote(dialect, index.name)}`;
}

export function createIndexSql(dialect: Dialect, schema: string, table: string, index: Pick<IndexDraft, 'name' | 'columns' | 'unique' | 'sql'>): string {
    const target = `ON ${tableName(dialect, dialect.engine === 'sqlite' ? '' : schema, table)} (${columnList(dialect, index.columns)})`;
    const condition = index.sql === undefined ? '' : indexConditionOf(index.sql);

    return `${createIndexHead(dialect, schema, index)} ${condition === '' ? target : `${target} ${condition}`}`;
}

/* An index whose columns the person left alone, made as it was: an expression, an order or a collation is only in its own statement. */
export function recreateIndexSql(dialect: Dialect, schema: string, table: string, index: IndexDraft): string {
    return index.sql === undefined ? createIndexSql(dialect, schema, table, index) : `${createIndexHead(dialect, schema, index)} ${indexTargetOf(index.sql)}`;
}

/* A key of an SQLite table with what it said beyond its columns, or two values that differ only in case would no longer be the same. */
function keySql(dialect: Dialect, word: 'PRIMARY KEY' | 'UNIQUE', columns: readonly string[], clauses?: KeyClauses): string {
    const terms = columns.map((name) => `${quote(dialect, name)} ${clauses?.terms.get(name.toLowerCase()) ?? ''}`.trimEnd());

    return `${word} (${terms.join(', ')}) ${clauses?.conflict ?? ''}`.trimEnd();
}

/* The key a column of an SQLite table has to declare itself: one with `AUTOINCREMENT`, or a descending one that is not the rowid. */
function columnKeyOf(draft: TableDraft): { readonly column: string; readonly sql: string } | null {
    const { primaryKey, primaryKeyClauses: clauses } = draft;
    const column = draft.columns.find(({ name }) => name === primaryKey[0]);

    // A WITHOUT ROWID table has no rowid to count or to be.
    if (column === undefined || primaryKey.length !== 1 || draft.options.withoutRowid) {
        return null;
    }

    const conflict = clauses?.conflict ? ` ${clauses.conflict}` : '';

    if (column.autoIncrement) {
        return { column: column.name, sql: `PRIMARY KEY${conflict} AUTOINCREMENT` };
    }

    return clauses?.descending === column.name.toLowerCase() ? { column: column.name, sql: `PRIMARY KEY DESC${conflict}` } : null;
}

interface CreateParts {
    readonly table: string;
    /* SQLite creates its indexes after the table, where MySQL declares them inside it. */
    readonly indexes: readonly IndexDraft[];
}

/* The `CREATE TABLE` of a draft under a name of the caller's choosing, which a rebuild uses for the table it fills before the swap. */
export function createTableParts(dialect: Dialect, schema: string, draft: TableDraft, name: string): CreateParts {
    const sqlite = dialect.engine === 'sqlite';

    const columnKey = sqlite ? columnKeyOf(draft) : null;
    const lines = draft.columns.map((column) => columnSql(dialect, column, { primaryKey: column.name === columnKey?.column ? columnKey.sql : undefined }));

    if (draft.primaryKey.length > 0 && columnKey === null) {
        lines.push(keySql(dialect, 'PRIMARY KEY', draft.primaryKey, draft.primaryKeyClauses));
    }

    const separate: IndexDraft[] = [];

    for (const index of draft.indexes) {
        if (!sqlite) {
            lines.push(inlineIndexSql(dialect, index));
        } else if (isAutoIndex(index.name) && index.unique) {
            lines.push(keySql(dialect, 'UNIQUE', index.columns, index.clauses));
        } else if (!isAutoIndex(index.name)) {
            separate.push(index);
        }
    }

    for (const foreignKey of draft.foreignKeys) {
        lines.push(foreignKeySql(dialect, schema, foreignKey));
    }

    lines.push(...draft.checks);

    const options = sqlite ? sqliteOptionsSql(draft.options).join(', ') : mysqlOptionsSql(draft.options).join(' ');
    const head = `CREATE TABLE ${tableName(dialect, schema, name)} (\n${lines.map((line) => INDENT + line).join(',\n')}\n)`;

    return { table: options === '' ? head : `${head} ${options}`, indexes: separate };
}

export function createTableSql(dialect: Dialect, schema: string, draft: TableDraft): string[] {
    const { table, indexes } = createTableParts(dialect, schema, draft, draft.name);

    return [table, ...indexes.map((index) => createIndexSql(dialect, schema, draft.name, index))];
}
