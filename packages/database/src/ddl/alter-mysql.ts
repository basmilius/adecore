import { columnSpecSql } from './column.ts';
import { foreignKeySql, inlineIndexSql, mysqlOptionsSql } from './create.ts';
import { columnList, quote, tableName, type Dialect } from './dialect.ts';
import type { TableDiff } from './diff.ts';
import type { ColumnDraft, TableDraft } from './draft.ts';

function positionSql(dialect: Dialect, after: string | null): string {
    return after === null ? 'FIRST' : `AFTER ${quote(dialect, after)}`;
}

function withPosition(clause: string, position: string | null): string {
    return position === null ? clause : `${clause} ${position}`;
}

/*
 * One `ALTER TABLE`, or two when it has to be. A position clause names the columns as they are
 * called after a rename, and a foreign key cannot be dropped and added again under the same name
 * in one statement, so both put the drops and renames in a statement of their own, first.
 */
export function mysqlAlterSql(dialect: Dialect, schema: string, original: TableDraft, draft: TableDraft, diff: TableDiff): string[] {
    const early: string[] = [];
    const late: string[] = [];

    const column = (verb: 'CHANGE' | 'MODIFY' | 'ADD', target: ColumnDraft, previous: string | null, position: string | null): string => {
        const spec = columnSpecSql(dialect, target);
        const named = verb === 'CHANGE' ? `${quote(dialect, previous!)} ${quote(dialect, target.name)}` : quote(dialect, target.name);

        return withPosition(`${verb} COLUMN ${named} ${spec}`, position);
    };

    const positioned = diff.keptColumns.some((kept) => kept.moved) || diff.addedColumns.some((added) => added.placed);
    const reusesName = diff.droppedForeignKeys.some((dropped) => dropped.name !== '' && diff.addedForeignKeys.some((added) => added.name === dropped.name));
    const split = (positioned && diff.keptColumns.some((kept) => kept.renamed)) || reusesName;

    for (const foreignKey of diff.droppedForeignKeys) {
        early.push(`DROP FOREIGN KEY ${quote(dialect, foreignKey.name)}`);
    }

    for (const index of diff.droppedIndexes) {
        early.push(`DROP INDEX ${quote(dialect, index.name)}`);
    }

    for (const { from, to } of diff.renamedIndexes) {
        early.push(`RENAME INDEX ${quote(dialect, from.name)} TO ${quote(dialect, to.name)}`);
    }

    if (diff.primaryKeyChanged && original.primaryKey.length > 0) {
        early.push('DROP PRIMARY KEY');
    }

    for (const dropped of diff.droppedColumns) {
        early.push(`DROP COLUMN ${quote(dialect, dropped.name)}`);
    }

    for (const kept of diff.keptColumns) {
        // The first of two statements may drop the key under the column, which the server refuses while the column still counts up.
        const stopsCounting = split && kept.original.autoIncrement && !kept.column.autoIncrement;

        if (kept.renamed || (kept.redefined && !kept.moved) || stopsCounting) {
            early.push(column(kept.renamed ? 'CHANGE' : 'MODIFY', kept.column, kept.original.name, null));
        }
    }

    // The server looks a position up among the columns placed so far, so moves and adds go in the order of the draft.
    for (const target of draft.columns) {
        const moved = diff.keptColumns.find((kept) => kept.moved && kept.column === target);
        const added = diff.addedColumns.find((candidate) => candidate.column === target);

        if (moved !== undefined) {
            late.push(column('MODIFY', target, null, positionSql(dialect, moved.after)));
        } else if (added !== undefined) {
            late.push(column('ADD', target, null, added.placed ? positionSql(dialect, added.after) : null));
        }
    }

    if (diff.primaryKeyChanged && draft.primaryKey.length > 0) {
        late.push(`ADD PRIMARY KEY (${columnList(dialect, draft.primaryKey)})`);
    }

    for (const index of diff.addedIndexes) {
        late.push(`ADD ${inlineIndexSql(dialect, index)}`);
    }

    for (const foreignKey of diff.addedForeignKeys) {
        late.push(`ADD ${foreignKeySql(dialect, schema, foreignKey)}`);
    }

    const options = diff.optionsChanged ? mysqlOptionsSql(draft.options, original.options).join(' ') : '';

    if (options !== '') {
        late.push(options);
    }

    if (diff.renamed) {
        late.push(`RENAME TO ${quote(dialect, draft.name)}`);
    }

    const target = tableName(dialect, schema, original.name);

    const statement = (clauses: readonly string[]): string[] => (clauses.length === 0 ? [] : [`ALTER TABLE ${target}\n    ${clauses.join(',\n    ')}`]);

    return split ? [...statement(early), ...statement(late)] : statement([...early, ...late]);
}
