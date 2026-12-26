import { sqlLiteral } from '../sql.ts';
import { columnSql, defaultClause } from './column.ts';
import { createIndexSql, createTableParts, recreateIndexSql } from './create.ts';
import { quote, sqliteSchemaPrefix, tableName, type Dialect } from './dialect.ts';
import type { TableDiff } from './diff.ts';
import { isAutoIndex, isSelfReference, type ColumnDraft, type TableDraft } from './draft.ts';
import { indexConditionOf } from './parse.ts';
import { dropIndexSql } from './statements.ts';

/* Whether `ALTER TABLE .. ADD COLUMN` takes the column; it refuses a key, a stored computed value, or a NOT NULL column with nothing to fill the rows with. */
function addable(dialect: Dialect, column: ColumnDraft): boolean {
    if (column.autoIncrement || (column.generated && column.generatedClause !== null && /\bSTORED\b/i.test(column.generatedClause))) {
        return false;
    }

    const expression = column.defaultValue?.trim() ?? '';

    if (expression === '') {
        return column.nullable;
    }

    // Only a constant may fill existing rows: not an expression, not the clock.
    const clause = defaultClause(dialect, expression);

    return !clause.startsWith('(') && !/^CURRENT_|^LOCALTIME|^NOW/i.test(clause) && (column.nullable || !/^NULL$/i.test(clause));
}

function needsRebuild(dialect: Dialect, original: TableDraft, diff: TableDiff): boolean {
    if (diff.optionsChanged || diff.primaryKeyChanged || diff.droppedForeignKeys.length > 0 || diff.addedForeignKeys.length > 0) {
        return true;
    }

    if (diff.keptColumns.some((kept) => kept.redefined || kept.moved)) {
        return true;
    }

    if (diff.addedColumns.some((added) => added.placed || !addable(dialect, added.column))) {
        return true;
    }

    // The condition of an index names the columns as they were, which only a rebuild still has when it makes the index again.
    if (
        diff.addedIndexes.some((index) => index.sql !== undefined && indexConditionOf(index.sql) !== '') &&
        (diff.droppedColumns.length > 0 || diff.keptColumns.some((kept) => kept.renamed))
    ) {
        return true;
    }

    const autoIndexed = new Set(original.indexes.filter((index) => isAutoIndex(index.name)).flatMap((index) => index.columns));

    if (diff.droppedColumns.some((dropped) => autoIndexed.has(dropped.name))) {
        return true;
    }

    return [...diff.droppedIndexes, ...diff.renamedIndexes.map(({ from }) => from)].some((index) => isAutoIndex(index.name));
}

interface ColumnName {
    readonly from: string;
    readonly to: string;
}

/* SQLite takes two names that differ only in case for one. */
function freeName(taken: readonly string[], name: string): string {
    const folded = new Set(taken.map((candidate) => candidate.toLowerCase()));
    let free = name;

    while (folded.has(free.toLowerCase())) {
        free = `new_${free}`;
    }

    return free;
}

/* Gives every column its new name, in an order in which that name is free. Columns that trade names go through one nobody has. */
function renameColumnsSql(dialect: Dialect, target: string, names: readonly ColumnName[]): string[] {
    const statements: string[] = [];
    let current = names;

    const rename = (from: string, to: string): void => {
        statements.push(`ALTER TABLE ${target} RENAME COLUMN ${quote(dialect, from)} TO ${quote(dialect, to)}`);
        current = current.map((name) => (name.from === from ? { from: to, to: name.to } : name));
    };

    const isFree = ({ from, to }: ColumnName): boolean => !current.some((other) => other.from !== from && other.from.toLowerCase() === to.toLowerCase());

    for (;;) {
        const waiting = current.filter(({ from, to }) => from !== to);
        const [first] = waiting;

        if (first === undefined) {
            return statements;
        }

        const next = waiting.find(isFree);

        if (next === undefined) {
            const taken = current.flatMap(({ from, to }) => [from, to]);
            rename(first.from, freeName(taken, first.to));
        } else {
            rename(next.from, next.to);
        }
    }
}

/*
 * The names the columns go by until the rebuilt table has replaced the old one. A kept column holds
 * on to its old name and is renamed at the end, because only SQLite can carry a rename into a check,
 * a trigger, an index and the foreign keys of other tables. A new column steps aside for it.
 */
function interimNames(draft: TableDraft, diff: TableDiff): readonly ColumnName[] {
    const kept = new Map(diff.keptColumns.map(({ column, original }) => [column, original.name]));
    const taken = [...kept.values()];

    return draft.columns.map((column) => {
        const from = kept.get(column) ?? freeName(taken, column.name);
        taken.push(from);

        return { from, to: column.name };
    });
}

/* The draft with its columns under other names, everywhere it names them. */
function withColumnNames(draft: TableDraft, names: readonly ColumnName[]): TableDraft {
    const interim = new Map(names.map(({ from, to }) => [to, from]));

    const rename = (columns: readonly string[]): string[] => columns.map((name) => interim.get(name) ?? name);

    return {
        ...draft,
        columns: draft.columns.map((column) => ({ ...column, name: interim.get(column.name) ?? column.name })),
        primaryKey: rename(draft.primaryKey),
        indexes: draft.indexes.map((index) => ({ ...index, columns: rename(index.columns) })),
        foreignKeys: draft.foreignKeys.map((foreignKey) => ({
            ...foreignKey,
            columns: rename(foreignKey.columns),
            referencedColumns: isSelfReference(draft, foreignKey) ? rename(foreignKey.referencedColumns) : foreignKey.referencedColumns
        }))
    };
}

/* SQLite keeps the statement of a trigger without the schema it is in. */
function createTriggerSql(dialect: Dialect, schema: string, sql: string): string {
    return sql.replace(/^CREATE TRIGGER /, (head) => head + sqliteSchemaPrefix(dialect, schema));
}

/* Hands the counter of an `AUTOINCREMENT` to the new table, whose copied rows only show the highest id that is still there. */
function sequenceSql(dialect: Dialect, schema: string, original: TableDraft, draft: TableDraft, temporary: string): string[] {
    if (![original, draft].every(({ columns }) => columns.some((column) => column.autoIncrement))) {
        return [];
    }

    const sequence = tableName(dialect, schema, 'sqlite_sequence');
    const to = sqlLiteral('sqlite', temporary);

    return [
        `DELETE FROM ${sequence} WHERE name = ${to}`,
        `INSERT INTO ${sequence} (name, seq) SELECT ${to}, seq FROM ${sequence} WHERE name = ${sqlLiteral('sqlite', original.name)}`
    ];
}

/* The steps of https://www.sqlite.org/lang_altertable.html under "Making Other Kinds Of Table Schema Changes", which keep the rows, the indexes, the triggers and the foreign keys of other tables intact. */
function rebuildSql(dialect: Dialect, schema: string, original: TableDraft, draft: TableDraft, diff: TableDiff): string[] {
    const target = tableName(dialect, schema, original.name);
    const temporary = `new_${original.name}`;
    const names = interimNames(draft, diff);
    const interim = withColumnNames(draft, names);
    const { table, indexes } = createTableParts(dialect, schema, interim, temporary);
    const statements = ['PRAGMA foreign_keys=OFF', 'BEGIN', table];

    const copied = interim.columns.flatMap(({ name, originalName, generated }) => (originalName === null || generated ? [] : [{ name, originalName }]));

    if (copied.length > 0) {
        const into = copied.map(({ name }) => quote(dialect, name)).join(', ');
        const from = copied.map(({ originalName }) => quote(dialect, originalName)).join(', ');
        // Spelled out, or a key that says `ON CONFLICT REPLACE` or `IGNORE` drops the rows that conflict without a word.
        statements.push(`INSERT OR ABORT INTO ${tableName(dialect, schema, temporary)} (${into}) SELECT ${from} FROM ${target}`);
    }

    statements.push(...sequenceSql(dialect, schema, original, interim, temporary));

    const changed = new Set(diff.addedIndexes.map((index) => index.key));

    statements.push(
        `DROP TABLE ${target}`,
        `ALTER TABLE ${tableName(dialect, schema, temporary)} RENAME TO ${quote(dialect, original.name)}`,
        ...indexes.map((index) => (changed.has(index.key) ? createIndexSql : recreateIndexSql)(dialect, schema, original.name, index)),
        ...original.triggers.map((trigger) => createTriggerSql(dialect, schema, trigger)),
        ...renameColumnsSql(dialect, target, names)
    );

    if (diff.renamed) {
        statements.push(`ALTER TABLE ${target} RENAME TO ${quote(dialect, draft.name)}`);
    }

    statements.push('PRAGMA foreign_key_check', 'COMMIT', 'PRAGMA foreign_keys=ON');

    return statements;
}

export function sqliteAlterSql(dialect: Dialect, schema: string, original: TableDraft, draft: TableDraft, diff: TableDiff): string[] {
    if (needsRebuild(dialect, original, diff)) {
        return rebuildSql(dialect, schema, original, draft, diff);
    }

    const target = tableName(dialect, schema, original.name);
    const statements: string[] = [];

    for (const index of [...diff.droppedIndexes, ...diff.renamedIndexes.map(({ from }) => from)]) {
        statements.push(dropIndexSql(dialect, schema, original.name, index.name));
    }

    for (const dropped of diff.droppedColumns) {
        statements.push(`ALTER TABLE ${target} DROP COLUMN ${quote(dialect, dropped.name)}`);
    }

    // Before the columns are renamed, since the statement of an index names them as they were.
    for (const { from, to } of diff.renamedIndexes) {
        statements.push(recreateIndexSql(dialect, schema, original.name, { ...from, name: to.name }));
    }

    const renames = diff.keptColumns.map((kept) => ({ from: kept.original.name, to: kept.column.name }));
    statements.push(...renameColumnsSql(dialect, target, renames));

    for (const added of diff.addedColumns) {
        statements.push(`ALTER TABLE ${target} ADD COLUMN ${columnSql(dialect, added.column)}`);
    }

    for (const index of diff.addedIndexes) {
        statements.push(createIndexSql(dialect, schema, original.name, index));
    }

    if (diff.renamed) {
        statements.push(`ALTER TABLE ${target} RENAME TO ${quote(dialect, draft.name)}`);
    }

    return statements;
}
