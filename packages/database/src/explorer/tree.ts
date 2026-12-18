import type { ExplorerSelection } from '../actions.ts';
import type { Connection, TableRef } from '../client/types.ts';
import type {
    CheckInfo,
    ColumnInfo,
    Engine,
    ForeignKeyInfo,
    IndexInfo,
    SchemaInfo,
    TableInfo,
    TableKind,
    TableStructure,
    TriggerInfo
} from '../protocol/index.ts';
import { qualifiedName } from '../sql.ts';
import type { ExplorerFolder, ExplorerItem } from './folders.ts';

export type Load<T> =
    | { readonly status: 'idle' }
    | { readonly status: 'loading' }
    | { readonly status: 'error'; readonly message: string }
    | { readonly status: 'ready'; readonly value: T };

export const IDLE: Load<never> = { status: 'idle' };

export interface LoadTarget {
    readonly connectionId: string;
    readonly schema?: string;
    /* Only with `schema`. */
    readonly table?: string;
}

const SEPARATOR = '\u0000';

export function connectionKey(connectionId: string): string {
    return `c:${connectionId}`;
}

export function schemaKey(connectionId: string, schema: string): string {
    return `s:${connectionId}${SEPARATOR}${schema}`;
}

export function folderKey(connectionId: string, schema: string, group: TableKind): string {
    return `f:${connectionId}${SEPARATOR}${schema}${SEPARATOR}${group}`;
}

export function tableKey(ref: TableRef): string {
    return `t:${ref.connectionId}${SEPARATOR}${ref.schema}${SEPARATOR}${ref.table}`;
}

const PARTS = ['columns', 'keys', 'foreignKeys', 'indexes', 'checks', 'triggers'] as const;

export type TablePart = (typeof PARTS)[number];

export function partKey(ref: TableRef, part: TablePart): string {
    return `p:${ref.connectionId}${SEPARATOR}${ref.schema}${SEPARATOR}${ref.table}${SEPARATOR}${part}`;
}

/* A folder of a schema, and the columns of a table, are open until the person closes them; everything else is closed until they open it. */
export function startsOpen(key: string): boolean {
    return key.startsWith('f:') || (key.startsWith('p:') && key.endsWith(`${SEPARATOR}columns`));
}

export function connectionOfKey(key: string): string {
    const rest = key.slice(2);
    const end = rest.indexOf(SEPARATOR);

    return end === -1 ? rest : rest.slice(0, end);
}

export function columnKey(ref: TableRef, column: string): string {
    return `${tableKey(ref)}${SEPARATOR}${column}`;
}

export function appFolderKey(connectionId: string, folder: string): string {
    return `x:${connectionId}${SEPARATOR}${folder}`;
}

function appItemKey(connectionId: string, folder: string, item: string): string {
    return `${appFolderKey(connectionId, folder)}${SEPARATOR}${item}`;
}

function entryKey(ref: TableRef, part: TablePart, index: number): string {
    return `${partKey(ref, part)}${SEPARATOR}${index}`;
}

export function loadKey(target: LoadTarget): string {
    if (target.schema === undefined) {
        return connectionKey(target.connectionId);
    }

    return target.table === undefined
        ? schemaKey(target.connectionId, target.schema)
        : tableKey({ connectionId: target.connectionId, schema: target.schema, table: target.table });
}

export const GROUPS: readonly TableKind[] = ['table', 'view'];

interface RowBase {
    readonly key: string;
    /* 1 for a connection. */
    readonly level: number;
    readonly parent: string | null;
    readonly posInSet: number;
    readonly setSize: number;
    /* A row that says it is loading is no stop for the arrow keys. */
    readonly focusable: boolean;
}

interface ConnectionRow extends RowBase {
    readonly kind: 'connection';
    readonly connection: Connection;
    readonly expanded: boolean;
    /* What the server reported once the person opened the connection; `null` before that. */
    readonly version: string | null;
    /* Only when the system schemas are hidden and there are some: how many show out of how many exist. */
    readonly schemaCount: { readonly shown: number; readonly total: number } | null;
}

interface SchemaRow extends RowBase {
    readonly kind: 'schema';
    readonly connection: Connection;
    readonly schema: string;
    readonly expanded: boolean;
}

/* The "Tables" or the "Views" of a schema; it exists only when the schema has some. */
interface FolderRow extends RowBase {
    readonly kind: 'folder';
    readonly connection: Connection;
    readonly schema: string;
    readonly group: TableKind;
    readonly expanded: boolean;
    /* The tables loaded, or those that match the filter. */
    readonly count: number;
}

export interface TableRow extends RowBase {
    readonly kind: 'table';
    readonly ref: TableRef;
    readonly table: TableInfo;
    readonly expanded: boolean;
}

export interface ColumnRow extends RowBase {
    readonly kind: 'column';
    /* The table the column belongs to, which is what opening it opens. */
    readonly ref: TableRef;
    readonly column: ColumnInfo;
    readonly primaryKey: boolean;
    readonly foreignKey: boolean;
}

/* One of the folders a table opens into, which exists only when it holds something. */
interface PartRow extends RowBase {
    readonly kind: 'part';
    readonly ref: TableRef;
    readonly part: TablePart;
    readonly expanded: boolean;
    readonly count: number;
}

type TableEntry =
    | { readonly type: 'key'; readonly name: string | null; readonly columns: readonly string[]; readonly primary: boolean }
    | { readonly type: 'foreignKey'; readonly foreignKey: ForeignKeyInfo }
    | { readonly type: 'index'; readonly index: IndexInfo }
    | { readonly type: 'check'; readonly check: CheckInfo }
    | { readonly type: 'trigger'; readonly trigger: TriggerInfo };

export interface EntryRow extends RowBase {
    readonly kind: 'entry';
    readonly ref: TableRef;
    readonly entry: TableEntry;
}

interface LoadingRow extends RowBase {
    readonly kind: 'loading';
}

export interface ErrorRow extends RowBase {
    readonly kind: 'error';
    readonly message: string;
    readonly retry: LoadTarget;
}

interface AppFolderRow extends RowBase {
    readonly kind: 'appFolder';
    readonly connection: Connection;
    readonly folder: ExplorerFolder;
    readonly expanded: boolean;
    /* Its items, or those that match the filter. */
    readonly count: number;
}

interface AppItemRow extends RowBase {
    readonly kind: 'appItem';
    readonly connection: Connection;
    readonly item: ExplorerItem;
}

/* A connection without schemas, a schema without tables or a table without columns. */
interface EmptyRow extends RowBase {
    readonly kind: 'empty';
    readonly of: 'schemas' | 'tables' | 'columns';
}

export type TreeRow =
    | ConnectionRow
    | SchemaRow
    | FolderRow
    | TableRow
    | PartRow
    | ColumnRow
    | EntryRow
    | AppFolderRow
    | AppItemRow
    | LoadingRow
    | ErrorRow
    | EmptyRow;

export type ExpandableRow = ConnectionRow | SchemaRow | FolderRow | TableRow | PartRow | AppFolderRow;

export function isExpandable(row: TreeRow): row is ExpandableRow {
    return (
        row.kind === 'connection' || row.kind === 'schema' || row.kind === 'folder' || row.kind === 'table' || row.kind === 'part' || row.kind === 'appFolder'
    );
}

export function tableOf(row: TreeRow): TableRef | null {
    return row.kind === 'table' || row.kind === 'column' || row.kind === 'entry' ? row.ref : null;
}

/* The table activating a row opens: its own, or for a foreign key the table it references. */
export function openedTableOf(row: TreeRow): TableRef | null {
    return row.kind === 'entry' && row.entry.type === 'foreignKey'
        ? { connectionId: row.ref.connectionId, schema: row.entry.foreignKey.referencedSchema, table: row.entry.foreignKey.referencedTable }
        : tableOf(row);
}

/* Whether a list of tables holds `name` as a table or a view; `undefined` while the list has not loaded or lacks it. */
export function tableKindIn(tables: Load<readonly TableInfo[]>, name: string): TableKind | undefined {
    return tables.status === 'ready' ? tables.value.find((table) => table.name === name)?.kind : undefined;
}

/* What picking a row selects: its connection, its schema, or its table (a column stands for its table). Status rows select nothing. */
export function selectionOf(row: TreeRow): ExplorerSelection | null {
    switch (row.kind) {
        case 'connection':
            return { connectionId: row.connection.id };
        case 'schema':
        case 'folder':
            return { connectionId: row.connection.id, schema: row.schema };
        case 'table':
        case 'part':
        case 'column':
        case 'entry':
            return { connectionId: row.ref.connectionId, schema: row.ref.schema, table: row.ref.table };
        default:
            return null;
    }
}

/* The key of the row a selection points at: its table, else its schema, else its connection. */
export function selectionKey(selection: ExplorerSelection): string {
    return loadKey(selection);
}

export function hasMenu(row: TreeRow): boolean {
    return (
        row.kind === 'connection' ||
        row.kind === 'schema' ||
        row.kind === 'folder' ||
        row.kind === 'table' ||
        row.kind === 'column' ||
        (row.kind === 'appItem' && row.item.menu !== undefined)
    );
}

/* Only the rows a selection can point at are drawn selected; a folder or a column leaves that to the row above it. */
export function isSelectable(row: TreeRow): boolean {
    return row.kind === 'connection' || row.kind === 'schema' || row.kind === 'table';
}

/* The statement behind New console here on a table: every row, as the engine quotes it. */
export function selectAllSql(engine: Engine, ref: TableRef): string {
    return `SELECT * FROM ${qualifiedName({ engine, schema: ref.schema, table: ref.table })}`;
}

export interface TreeInput {
    readonly connections: readonly Connection[];
    /* Connections, schemas and tables the person opened. Folders are open unless they are in `collapsed`. */
    readonly expanded: ReadonlySet<string>;
    readonly collapsed: ReadonlySet<string>;
    readonly filter: string;
    readonly showSystemSchemas: boolean;
    schemas(connectionId: string): Load<readonly SchemaInfo[]>;
    tables(connectionId: string, schema: string): Load<readonly TableInfo[]>;
    structures(connectionId: string, schema: string, table: string): Load<TableStructure>;
    versions(connectionId: string): string | null;
    folders?(connectionId: string): readonly ExplorerFolder[];
}

function visibleSchemas(schemas: readonly SchemaInfo[], showSystemSchemas: boolean): readonly SchemaInfo[] {
    return showSystemSchemas ? schemas : schemas.filter((schema) => !schema.system);
}

/* One schema is no level worth a row, so its folders hang straight under the connection. */
function soleSchema(visible: readonly SchemaInfo[]): string | null {
    return visible.length === 1 ? visible[0]!.name : null;
}

interface Place {
    readonly posInSet: number;
    readonly setSize: number;
}

/* A row before its place among its siblings is known, with the rows under it. */
interface Draft {
    readonly make: (place: Place) => TreeRow;
    readonly below: readonly TreeRow[];
}

function settle(drafts: readonly Draft[]): TreeRow[] {
    return drafts.flatMap((draft, i) => [draft.make({ posInSet: i + 1, setSize: drafts.length }), ...draft.below]);
}

type StatusRow = { kind: 'loading' } | { kind: 'empty'; of: EmptyRow['of'] } | { kind: 'error'; message: string; retry: LoadTarget };

function statusDraft(row: StatusRow, level: number, parent: string, focusable: boolean): Draft {
    return {
        make: (place) => ({ ...row, key: `${row.kind}:${parent}`, level, parent, focusable, ...place }),
        below: []
    };
}

function pendingDraft(load: Exclude<Load<unknown>, { status: 'ready' }>, retry: LoadTarget, level: number, parent: string): Draft {
    return statusDraft(load.status === 'error' ? { kind: 'error', message: load.message, retry } : { kind: 'loading' }, level, parent, load.status === 'error');
}

function matches(name: string, query: string): boolean {
    return name.toLowerCase().includes(query);
}

function tableEntries(structure: TableStructure): Readonly<Record<Exclude<TablePart, 'columns'>, readonly TableEntry[]>> {
    const primaryIndex = structure.indexes.find((index) => index.primary);

    const primary: TableEntry[] =
        structure.primaryKey.length === 0 ? [] : [{ type: 'key', name: primaryIndex?.name ?? null, columns: structure.primaryKey, primary: true }];

    const unique = structure.indexes
        .filter((index) => index.unique && !index.primary)
        .map((index): TableEntry => ({ type: 'key', name: index.name, columns: index.columns, primary: false }));

    return {
        keys: [...primary, ...unique],
        foreignKeys: structure.foreignKeys.map((foreignKey) => ({ type: 'foreignKey', foreignKey })),
        indexes: structure.indexes.filter((index) => !index.primary).map((index) => ({ type: 'index', index })),
        checks: (structure.checks ?? []).map((check) => ({ type: 'check', check })),
        triggers: (structure.triggers ?? []).map((trigger) => ({ type: 'trigger', trigger }))
    };
}

/*
 * The rows a tree shows, top to bottom. With a filter only the loaded tables that match stay, under
 * their folder, schema and connection, which then count as open whatever the person left them at.
 */
export function flattenTree(input: TreeInput): TreeRow[] {
    const query = input.filter.trim().toLowerCase();
    const filtering = query !== '';

    const columnRows = (ref: TableRef, structure: TableStructure, level: number, parent: string): Draft[] => {
        const primary = new Set(structure.primaryKey);
        const foreign = new Set(structure.foreignKeys.flatMap((foreignKey) => foreignKey.columns));

        return structure.columns.map((column): Draft => ({
            make: (place) => ({
                kind: 'column',
                key: columnKey(ref, column.name),
                level,
                parent,
                focusable: true,
                ref,
                column,
                primaryKey: primary.has(column.name),
                foreignKey: foreign.has(column.name),
                ...place
            }),
            below: []
        }));
    };

    /* The folders a table opens into, each only when it holds something. A view has only its columns, straight under it. */
    const tableChildren = (ref: TableRef, kind: TableKind, level: number, parent: string): Draft[] => {
        const load = input.structures(ref.connectionId, ref.schema, ref.table);

        if (load.status !== 'ready') {
            return [pendingDraft(load, { connectionId: ref.connectionId, schema: ref.schema, table: ref.table }, level, parent)];
        }

        const structure = load.value;

        if (structure.columns.length === 0) {
            return [statusDraft({ kind: 'empty', of: 'columns' }, level, parent, true)];
        }

        if (kind === 'view') {
            return columnRows(ref, structure, level, parent);
        }

        const entries = tableEntries(structure);

        return PARTS.flatMap((part): Draft[] => {
            const count = part === 'columns' ? structure.columns.length : entries[part].length;

            if (count === 0) {
                return [];
            }

            const key = partKey(ref, part);
            const open = startsOpen(key) ? !input.collapsed.has(key) : input.expanded.has(key);

            const below = (): Draft[] =>
                part === 'columns'
                    ? columnRows(ref, structure, level + 1, key)
                    : entries[part].map((entry, index): Draft => ({
                          make: (place) => ({
                              kind: 'entry',
                              key: entryKey(ref, part, index),
                              level: level + 1,
                              parent: key,
                              focusable: true,
                              ref,
                              entry,
                              ...place
                          }),
                          below: []
                      }));

            return [
                {
                    make: (place) => ({ kind: 'part', key, level, parent, focusable: true, ref, part, expanded: open, count, ...place }),
                    below: open ? settle(below()) : []
                }
            ];
        });
    };

    const tableDraft = (ref: TableRef, table: TableInfo, level: number, parent: string): Draft => {
        const key = tableKey(ref);
        const open = input.expanded.has(key);

        return {
            make: (place) => ({ kind: 'table', key, level, parent, focusable: true, ref, table, expanded: open, ...place }),
            below: open ? settle(tableChildren(ref, table.kind, level + 1, key)) : []
        };
    };

    const folderDrafts = (connection: Connection, schema: string, level: number, parent: string): { drafts: Draft[]; tables: number } => {
        const load = input.tables(connection.id, schema);

        if (load.status === 'ready') {
            const shown = filtering ? load.value.filter((table) => matches(table.name, query)) : load.value;

            if (shown.length === 0 && !filtering) {
                return { drafts: [statusDraft({ kind: 'empty', of: 'tables' }, level, parent, true)], tables: 0 };
            }

            const drafts = GROUPS.flatMap((group): Draft[] => {
                const members = shown.filter((table) => table.kind === group);

                if (members.length === 0) {
                    return [];
                }

                const key = folderKey(connection.id, schema, group);
                const open = filtering || !input.collapsed.has(key);
                const tables = members.map((table) => tableDraft({ connectionId: connection.id, schema, table: table.name }, table, level + 1, key));

                return [
                    {
                        make: (place) => ({
                            kind: 'folder',
                            key,
                            level,
                            parent,
                            focusable: true,
                            connection,
                            schema,
                            group,
                            expanded: open,
                            count: members.length,
                            ...place
                        }),
                        below: open ? settle(tables) : []
                    }
                ];
            });

            return { drafts, tables: shown.length };
        }

        if (filtering) {
            return { drafts: [], tables: 0 };
        }

        return { drafts: [pendingDraft(load, { connectionId: connection.id, schema }, level, parent)], tables: 0 };
    };

    const schemaDraft = (connection: Connection, schema: string, parent: string): Draft | null => {
        const key = schemaKey(connection.id, schema);
        const { drafts, tables } = folderDrafts(connection, schema, 3, key);

        if (filtering && tables === 0) {
            return null;
        }

        const open = filtering || input.expanded.has(key);

        return {
            make: (place) => ({ kind: 'schema', key, level: 2, parent, focusable: true, connection, schema, expanded: open, ...place }),
            below: open ? settle(drafts) : []
        };
    };

    const appFolderDrafts = (connection: Connection, level: number, parent: string): Draft[] =>
        (input.folders?.(connection.id) ?? []).flatMap((folder): Draft[] => {
            const items = filtering ? folder.items.filter((item) => matches(item.label, query)) : folder.items;

            if (items.length === 0) {
                return [];
            }

            const key = appFolderKey(connection.id, folder.id);
            const open = filtering || input.expanded.has(key);

            const rows = items.map((item): Draft => ({
                make: (place) => ({
                    kind: 'appItem',
                    key: appItemKey(connection.id, folder.id, item.id),
                    level: level + 1,
                    parent: key,
                    focusable: true,
                    connection,
                    item,
                    ...place
                }),
                below: []
            }));

            return [
                {
                    make: (place) => ({
                        kind: 'appFolder',
                        key,
                        level,
                        parent,
                        focusable: true,
                        connection,
                        folder,
                        expanded: open,
                        count: items.length,
                        ...place
                    }),
                    below: open ? settle(rows) : []
                }
            ];
        });

    const connectionDraft = (connection: Connection): Draft | null => {
        const key = connectionKey(connection.id);
        const load = input.schemas(connection.id);
        const appFolders = appFolderDrafts(connection, 2, key);
        const open = filtering ? load.status === 'ready' || appFolders.length > 0 : input.expanded.has(key);
        let children: Draft[] = [];
        let schemaCount: ConnectionRow['schemaCount'] = null;

        if (load.status === 'ready') {
            const visible = visibleSchemas(load.value, input.showSystemSchemas);
            const sole = soleSchema(visible);

            if (visible.length < load.value.length) {
                schemaCount = { shown: visible.length, total: load.value.length };
            }

            if (sole !== null) {
                children = open ? folderDrafts(connection, sole, 2, key).drafts : [];
            } else if (visible.length === 0) {
                children = open && !filtering ? [statusDraft({ kind: 'empty', of: 'schemas' }, 2, key, true)] : [];
            } else {
                children = visible.flatMap((entry) => schemaDraft(connection, entry.name, key) ?? []);
            }
        } else if (open && !filtering) {
            children = [pendingDraft(load, { connectionId: connection.id }, 2, key)];
        }

        // Behind a status row too, since what the app keeps of a connection does not wait on its server.
        children = [...children, ...(open ? appFolders : [])];

        if (filtering && children.length === 0) {
            return null;
        }

        const version = input.versions(connection.id);

        return {
            make: (place) => ({ kind: 'connection', key, level: 1, parent: null, focusable: true, connection, expanded: open, version, schemaCount, ...place }),
            below: open ? settle(children) : []
        };
    };

    return settle(input.connections.flatMap((connection) => connectionDraft(connection) ?? []));
}

export function neededLoads(input: Omit<TreeInput, 'filter'>): LoadTarget[] {
    const needed: LoadTarget[] = [];

    for (const connection of input.connections) {
        if (!input.expanded.has(connectionKey(connection.id))) {
            continue;
        }

        const load = input.schemas(connection.id);

        if (load.status === 'idle') {
            needed.push({ connectionId: connection.id });

            continue;
        }

        if (load.status !== 'ready') {
            continue;
        }

        const visible = visibleSchemas(load.value, input.showSystemSchemas);
        const sole = soleSchema(visible);
        const wanted = sole !== null ? [sole] : visible.map((schema) => schema.name).filter((name) => input.expanded.has(schemaKey(connection.id, name)));

        for (const schema of wanted) {
            const tables = input.tables(connection.id, schema);

            if (tables.status === 'idle') {
                needed.push({ connectionId: connection.id, schema });

                continue;
            }

            if (tables.status !== 'ready') {
                continue;
            }

            for (const table of tables.value) {
                if (
                    input.expanded.has(tableKey({ connectionId: connection.id, schema, table: table.name })) &&
                    input.structures(connection.id, schema, table.name).status === 'idle'
                ) {
                    needed.push({ connectionId: connection.id, schema, table: table.name });
                }
            }
        }
    }

    return needed;
}

type TreeAction =
    | { readonly type: 'focus'; readonly key: string }
    | { readonly type: 'expand'; readonly key: string }
    | { readonly type: 'collapse'; readonly key: string }
    /* Enter or Space: opens a table (or the table of a column), toggles a node, retries a failed load. */
    | { readonly type: 'activate'; readonly key: string };

export function navigate(rows: readonly TreeRow[], activeKey: string | null, pressed: string): TreeAction | null {
    const stops = rows.filter((row) => row.focusable);

    if (stops.length === 0) {
        return null;
    }

    const at = stops.findIndex((row) => row.key === activeKey);
    const row = at === -1 ? null : stops[at]!;

    switch (pressed) {
        case 'ArrowDown':
            return { type: 'focus', key: stops[Math.min(at + 1, stops.length - 1)]!.key };
        case 'ArrowUp':
            return { type: 'focus', key: stops[Math.max(at - 1, 0)]!.key };
        case 'Home':
            return { type: 'focus', key: stops[0]!.key };
        case 'End':
            return { type: 'focus', key: stops[stops.length - 1]!.key };
        case 'ArrowRight': {
            if (row === null || !isExpandable(row)) {
                return null;
            }

            if (!row.expanded) {
                return { type: 'expand', key: row.key };
            }

            const child = stops.find((candidate) => candidate.parent === row.key);

            return child === undefined ? null : { type: 'focus', key: child.key };
        }
        case 'ArrowLeft': {
            if (row === null) {
                return null;
            }

            if (isExpandable(row) && row.expanded) {
                return { type: 'collapse', key: row.key };
            }

            return row.parent === null ? null : { type: 'focus', key: row.parent };
        }
        case 'Enter':
        case ' ':
            return row === null ? null : { type: 'activate', key: row.key };
        default:
            return null;
    }
}

/* The row that takes the tab stop: the one with the focus, else the selected table, else the first. */
export function tabStop(rows: readonly TreeRow[], activeKey: string | null, selectedKey: string | null): string | null {
    for (const key of [activeKey, selectedKey]) {
        if (key !== null && rows.some((row) => row.key === key && row.focusable)) {
            return key;
        }
    }

    return rows.find((row) => row.focusable)?.key ?? null;
}
