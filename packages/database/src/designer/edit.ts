import {
    emptyColumn,
    isSelfReference,
    nextKey,
    type ColumnDraft,
    type ForeignKeyDraft,
    type IndexDraft,
    type TableDraft,
    type TableOptions
} from '../ddl/index.ts';

function replaceAt<T extends { readonly key: string }>(items: readonly T[], key: string, change: (item: T) => T): T[] {
    return items.map((item) => (item.key === key ? change(item) : item));
}

function toggled(names: readonly string[], name: string): string[] {
    return names.includes(name) ? names.filter((candidate) => candidate !== name) : [...names, name];
}

/*
 * What the lists of a draft call a column: its name, or its key while another column has the same
 * name. A name passes through others while it is typed, and must not take over what they are in.
 * The key follows a NUL, which no column name can hold, so it is never read as the name of a column.
 */
export function columnReference(columns: readonly ColumnDraft[], column: ColumnDraft): string {
    return columns.some((other) => other.key !== column.key && other.name === column.name) ? `\0${column.key}` : column.name;
}

/* Replaces the columns and lets every key, index and foreign key follow the ones they name. */
function withColumns(draft: TableDraft, columns: readonly ColumnDraft[]): TableDraft {
    const references = new Map<string, string>();

    for (const before of draft.columns) {
        const after = columns.find((column) => column.key === before.key);

        if (after !== undefined) {
            references.set(columnReference(draft.columns, before), columnReference(columns, after));
        }
    }

    const follow = (names: readonly string[]): string[] => names.map((name) => references.get(name) ?? name);

    return {
        ...draft,
        columns,
        primaryKey: follow(draft.primaryKey),
        indexes: draft.indexes.map((index) => ({ ...index, columns: follow(index.columns) })),
        foreignKeys: draft.foreignKeys.map((foreignKey) => ({
            ...foreignKey,
            columns: follow(foreignKey.columns),
            referencedColumns: isSelfReference(draft, foreignKey) ? follow(foreignKey.referencedColumns) : foreignKey.referencedColumns
        }))
    };
}

export function renameTable(draft: TableDraft, name: string): TableDraft {
    return { ...draft, name };
}

export function addColumn(draft: TableDraft, type: string): TableDraft {
    return withColumns(draft, [...draft.columns, { ...emptyColumn(), type, name: `column_${draft.columns.length + 1}` }]);
}

export function patchColumn(draft: TableDraft, key: string, patch: Partial<ColumnDraft>): TableDraft {
    const before = draft.columns.find((column) => column.key === key);

    if (before === undefined) {
        return draft;
    }

    const inKey = draft.primaryKey.includes(columnReference(draft.columns, before));
    const applied: Partial<ColumnDraft> = inKey && patch.nullable === true ? { ...patch, nullable: false } : patch;

    return withColumns(
        draft,
        replaceAt(draft.columns, key, (column) => ({ ...column, ...applied }))
    );
}

/* What names the column goes with it: an index keeps its other columns, a foreign key on it or to it is dropped. */
export function removeColumn(draft: TableDraft, key: string): TableDraft {
    const gone = draft.columns.find((column) => column.key === key);

    if (gone === undefined) {
        return draft;
    }

    const reference = columnReference(draft.columns, gone);
    const without = (names: readonly string[]): string[] => names.filter((name) => name !== reference);

    const released: TableDraft = {
        ...draft,
        primaryKey: without(draft.primaryKey),
        indexes: draft.indexes
            .filter((index) => !index.columns.includes(reference) || index.columns.length > 1)
            .map((index) => ({ ...index, columns: without(index.columns) })),
        foreignKeys: draft.foreignKeys.filter(
            (foreignKey) => !foreignKey.columns.includes(reference) && !(isSelfReference(draft, foreignKey) && foreignKey.referencedColumns.includes(reference))
        )
    };

    return withColumns(
        released,
        draft.columns.filter((column) => column.key !== key)
    );
}

export function moveColumn(draft: TableDraft, key: string, offset: -1 | 1): TableDraft {
    const from = draft.columns.findIndex((column) => column.key === key);
    const to = from + offset;

    if (from < 0 || to < 0 || to >= draft.columns.length) {
        return draft;
    }

    const columns = [...draft.columns];
    [columns[from], columns[to]] = [columns[to]!, columns[from]!];

    return { ...draft, columns };
}

/* A column in the primary key cannot be null, so putting it there says so. */
export function togglePrimaryKey(draft: TableDraft, key: string): TableDraft {
    const column = draft.columns.find((candidate) => candidate.key === key);

    if (column === undefined) {
        return draft;
    }

    const reference = columnReference(draft.columns, column);
    const joining = !draft.primaryKey.includes(reference);
    const toggledKey = { ...draft, primaryKey: toggled(draft.primaryKey, reference) };

    return joining ? patchColumn(toggledKey, key, { nullable: false }) : toggledKey;
}

export function addIndex(draft: TableDraft): TableDraft {
    return {
        ...draft,
        indexes: [
            ...draft.indexes,
            { key: nextKey(), originalName: null, name: `idx_${draft.name || 'table'}_${draft.indexes.length + 1}`, columns: [], unique: false }
        ]
    };
}

export function patchIndex(draft: TableDraft, key: string, patch: Partial<IndexDraft>): TableDraft {
    return {
        ...draft,
        indexes: replaceAt(draft.indexes, key, (index) => ({ ...index, ...patch }))
    };
}

export function toggleIndexColumn(draft: TableDraft, key: string, column: string): TableDraft {
    return {
        ...draft,
        indexes: replaceAt(draft.indexes, key, (index) => ({ ...index, columns: toggled(index.columns, column) }))
    };
}

export function removeIndex(draft: TableDraft, key: string): TableDraft {
    return { ...draft, indexes: draft.indexes.filter((index) => index.key !== key) };
}

export function addForeignKey(draft: TableDraft, schema: string): TableDraft {
    return {
        ...draft,
        foreignKeys: [
            ...draft.foreignKeys,
            {
                key: nextKey(),
                originalName: null,
                name: `fk_${draft.name || 'table'}_${draft.foreignKeys.length + 1}`,
                columns: [],
                referencedSchema: schema,
                referencedTable: '',
                referencedColumns: [],
                onUpdate: null,
                onDelete: null
            }
        ]
    };
}

export function patchForeignKey(draft: TableDraft, key: string, patch: Partial<ForeignKeyDraft>): TableDraft {
    return {
        ...draft,
        foreignKeys: replaceAt(draft.foreignKeys, key, (foreignKey) => ({ ...foreignKey, ...patch }))
    };
}

/* Another table has other columns, so the old pick is forgotten. */
export function setReferencedTable(draft: TableDraft, key: string, schema: string, table: string): TableDraft {
    return patchForeignKey(draft, key, { referencedSchema: schema, referencedTable: table, referencedColumns: [] });
}

export function toggleForeignKeyColumn(draft: TableDraft, key: string, side: 'columns' | 'referencedColumns', column: string): TableDraft {
    return {
        ...draft,
        foreignKeys: replaceAt(draft.foreignKeys, key, (foreignKey) => ({ ...foreignKey, [side]: toggled(foreignKey[side], column) }))
    };
}

export function removeForeignKey(draft: TableDraft, key: string): TableDraft {
    return {
        ...draft,
        foreignKeys: draft.foreignKeys.filter((foreignKey) => foreignKey.key !== key)
    };
}

/* A collation belongs to a character set, so choosing another set empties it. */
export function patchOptions(draft: TableDraft, patch: Partial<TableOptions>): TableDraft {
    const charsetChanged = patch.charset !== undefined && patch.charset !== draft.options.charset;

    return { ...draft, options: { ...draft.options, ...(charsetChanged ? { collation: '' } : {}), ...patch } };
}
