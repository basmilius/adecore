import type { ForeignKeyInfo, TableStructure } from '../protocol/index.ts';
import { sameList } from '../same-list.ts';
import type { Dialect } from './dialect.ts';
import {
    columnClausesOf,
    declaresAutoIncrement,
    foreignKeyTimingsOf,
    keysOf,
    NO_CLAUSES,
    NO_OPTIONS,
    optionsOf,
    tableChecksOf,
    type CarriedClauses,
    type ForeignKeyTiming,
    type KeyClauses,
    type KeyDefinition,
    type TableOptions
} from './parse.ts';

/*
 * Every item keeps the name it had in the structure it came from, so a rename is told apart from a
 * drop plus an add. `originalName` is `null` for an item the person added. `key` is stable while
 * the item is edited, which a name is not.
 */
export interface ColumnDraft {
    readonly key: string;
    readonly originalName: string | null;
    readonly name: string;
    /* The type as typed, such as `varchar(255)`; empty for an SQLite column without one. */
    readonly type: string;
    readonly nullable: boolean;
    /* An SQL expression such as `'draft'` or `CURRENT_TIMESTAMP`; `null` is no default. */
    readonly defaultValue: string | null;
    /* On SQLite the word `AUTOINCREMENT`, not that an integer key counts up without it. */
    readonly autoIncrement: boolean;
    /* Empty for no comment. */
    readonly comment: string;
    /* A column the server computes. It is read only here, and its clause travels along unchanged. */
    readonly generated: boolean;
    /* `GENERATED ALWAYS AS (...) STORED` as the table's DDL says it; `null` when the DDL did not show it. */
    readonly generatedClause: string | null;
    readonly carried: CarriedClauses;
}

export interface IndexDraft {
    readonly key: string;
    readonly originalName: string | null;
    readonly name: string;
    /* Without the expressions it is on, which leaves none for an index on expressions alone. */
    readonly columns: readonly string[];
    readonly unique: boolean;
    /* The statement it was made with, where the server keeps one. */
    readonly sql?: string;
    /* For the index behind an SQLite `UNIQUE`, which has no statement of its own. */
    readonly clauses?: KeyClauses;
}

export interface ForeignKeyDraft {
    readonly key: string;
    /* An SQLite foreign key without a name has the empty string; `null` is a key the person added. */
    readonly originalName: string | null;
    readonly name: string;
    readonly columns: readonly string[];
    readonly referencedSchema: string;
    readonly referencedTable: string;
    readonly referencedColumns: readonly string[];
    /* `null` is the engine's default. */
    readonly onUpdate: string | null;
    readonly onDelete: string | null;
    /* Such as `DEFERRABLE INITIALLY DEFERRED`, which only the DDL says. */
    readonly timing?: string;
}

export interface TableDraft {
    /* The schema the table was read from; empty for a table that does not exist yet. */
    readonly schema: string;
    /* `null` for a table that does not exist yet. */
    readonly originalName: string | null;
    readonly name: string;
    readonly columns: readonly ColumnDraft[];
    /* Names of columns of the draft, in key order. Here and in the lists below, a column whose name is taken goes by its `key`. */
    readonly primaryKey: readonly string[];
    readonly primaryKeyClauses?: KeyClauses;
    /* Without the primary key, which has its own field. */
    readonly indexes: readonly IndexDraft[];
    readonly foreignKeys: readonly ForeignKeyDraft[];
    /* The `CHECK` constraints of the table itself, which no field shows. */
    readonly checks: readonly string[];
    /* The statements of its triggers, for an engine that drops them along with a table it rebuilds. */
    readonly triggers: readonly string[];
    readonly options: TableOptions;
}

let counter = 0;

export function nextKey(): string {
    return `new-${++counter}`;
}

export function emptyColumn(name = ''): ColumnDraft {
    return {
        key: nextKey(),
        originalName: null,
        name,
        type: '',
        nullable: true,
        defaultValue: null,
        autoIncrement: false,
        comment: '',
        generated: false,
        generatedClause: null,
        carried: NO_CLAUSES
    };
}

export function emptyDraft(): TableDraft {
    return {
        schema: '',
        originalName: null,
        name: '',
        columns: [],
        primaryKey: [],
        indexes: [],
        foreignKeys: [],
        checks: [],
        triggers: [],
        options: NO_OPTIONS
    };
}

/* SQLite names the index behind a `UNIQUE` or `PRIMARY KEY` constraint itself; such an index cannot be created or dropped by name. */
export function isAutoIndex(name: string): boolean {
    return name.startsWith('sqlite_autoindex_');
}

/* Whether a foreign key points at the draft's own table, whose columns the draft can rename. */
export function isSelfReference(draft: TableDraft, foreignKey: ForeignKeyDraft): boolean {
    return foreignKey.referencedTable === draft.originalName && foreignKey.referencedSchema === draft.schema;
}

function foreignKeyDraftOf(foreignKey: ForeignKeyInfo, at: number): ForeignKeyDraft {
    return {
        key: `foreign-key:${at}`,
        originalName: foreignKey.name ?? '',
        name: foreignKey.name ?? '',
        columns: foreignKey.columns,
        referencedSchema: foreignKey.referencedSchema,
        referencedTable: foreignKey.referencedTable,
        referencedColumns: foreignKey.referencedColumns,
        onUpdate: foreignKey.onUpdate,
        onDelete: foreignKey.onDelete
    };
}

function sameNames(left: readonly string[], right: readonly string[]): boolean {
    return sameList(
        left.map((name) => name.toLowerCase()),
        right.map((name) => name.toLowerCase())
    );
}

/* Takes the entry of a foreign key out of the list, since two keys may differ in nothing but when they are checked. */
function takeTiming(timings: ForeignKeyTiming[], foreignKey: ForeignKeyInfo): string | undefined {
    const find = (referencedColumns: readonly string[]): number =>
        timings.findIndex(
            (timing) =>
                sameNames(timing.columns, foreignKey.columns) &&
                sameNames([timing.referencedTable], [foreignKey.referencedTable]) &&
                sameNames(timing.referencedColumns, referencedColumns)
        );

    const named = find(foreignKey.referencedColumns);
    // Only then one that names no columns, or it would go to another key between the same tables.
    const at = named < 0 ? find([]) : named;

    return at < 0 ? undefined : timings.splice(at, 1)[0]!.clause;
}

/* Takes the key an index is behind out of the list, since two may hold the same columns in another collation. */
function takeKey(keys: KeyDefinition[], columns: readonly string[]): KeyDefinition | undefined {
    const at = keys.findIndex((key) => !key.primary && sameNames(key.columns, columns));

    return at < 0 ? undefined : keys.splice(at, 1)[0];
}

export function draftOf({ engine }: Dialect, structure: TableStructure): TableDraft {
    const { ddl } = structure;
    const clauses = columnClausesOf(ddl, engine);
    const timings = foreignKeyTimingsOf(ddl, engine);
    const keys = engine === 'sqlite' ? keysOf(ddl) : [];
    const countsUp = engine === 'mysql' || ddl === null || declaresAutoIncrement(ddl);

    return {
        schema: structure.schema,
        originalName: structure.name,
        name: structure.name,
        columns: structure.columns.map((column) => ({
            key: `column:${column.name}`,
            originalName: column.name,
            name: column.name,
            type: column.type,
            nullable: column.nullable,
            defaultValue: column.defaultValue,
            autoIncrement: column.autoIncrement && countsUp,
            comment: column.comment ?? '',
            generated: column.generated,
            generatedClause: column.generated ? (clauses.get(column.name)?.generated ?? null) : null,
            carried: clauses.get(column.name)?.carried ?? NO_CLAUSES
        })),
        primaryKey: structure.primaryKey,
        primaryKeyClauses: keys.find((key) => key.primary),
        indexes: structure.indexes
            .filter((index) => !index.primary)
            .map((index) => ({
                key: `index:${index.name}`,
                originalName: index.name,
                name: index.name,
                columns: index.columns,
                unique: index.unique,
                sql: index.sql,
                clauses: isAutoIndex(index.name) ? takeKey(keys, index.columns) : undefined
            })),
        foreignKeys: structure.foreignKeys.map((foreignKey, at) => ({
            ...foreignKeyDraftOf(foreignKey, at),
            timing: takeTiming(timings, foreignKey)
        })),
        checks: tableChecksOf(ddl, engine),
        triggers: (structure.triggers ?? []).flatMap((trigger) => trigger.sql ?? []),
        options: optionsOf(structure, engine)
    };
}
