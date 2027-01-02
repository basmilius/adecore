import type {
    ConnectionConfig,
    DatabaseErrorCode,
    DockerContainer,
    ExportSource,
    FileFormat,
    DatabaseRequest,
    DatabaseResponse,
    DatabaseResult,
    RowChange,
    RowKey,
    RowsResult,
    SchemaInfo,
    ServerInfo,
    TableInfo,
    TableStructure,
    Value
} from '../protocol/index.ts';

/* How the page reaches the host: the app carries the request over its own channel and hands back what the host answered. */
export type DatabaseTransport = (request: DatabaseRequest) => Promise<DatabaseResponse>;

/* A connection a person saved, as the manager lists it and the app stores it. */
export interface Connection {
    /* Stable across edits, so the client keeps one session per connection. */
    readonly id: string;
    readonly name: string;
    readonly config: ConnectionConfig;
}

/* A table or a view in a connection. */
export interface TableRef {
    readonly connectionId: string;
    readonly schema: string;
    readonly table: string;
}

export interface RequestOptions {
    /* Aborting sends a `cancel` for the request, which then rejects with code `cancelled`. */
    readonly signal?: AbortSignal;
}

export interface RowsQuery {
    readonly where?: string;
    readonly orderBy?: string;
    readonly offset: number;
    readonly limit: number;
    readonly cellLimit?: number;
    readonly maxBytes?: number;
}

export interface ExecuteOptions extends RequestOptions {
    /* Runs nothing and fails with `no-transaction` unless the session still holds the transaction that was begun in it. */
    readonly needsTransaction?: boolean;
    readonly schema?: string;
    readonly limit?: number;
    readonly cellLimit?: number;
    readonly maxBytes?: number;
}

/*
 * One open connection. It opens on its first request, and opens again when the host lost it (a helper
 * that exited, or a connection the server closed); a read is then sent once more, a write or an
 * `execute` fails with `unknown-session`, since nobody can tell whether it ran.
 */
export interface DatabaseSession {
    readonly connection: Connection;
    /* Whether a transaction is open on the server, as its last answer said. False once the server lost the session, which took the transaction along. */
    readonly inTransaction: boolean;
    server(options?: RequestOptions): Promise<ServerInfo>;
    schemas(options?: RequestOptions): Promise<readonly SchemaInfo[]>;
    tables(schema: string, options?: RequestOptions): Promise<readonly TableInfo[]>;
    structure(schema: string, table: string, options?: RequestOptions): Promise<TableStructure>;
    rows(schema: string, table: string, query: RowsQuery, options?: RequestOptions): Promise<RowsResult>;
    count(schema: string, table: string, where?: string, options?: RequestOptions): Promise<number>;
    cell(schema: string, table: string, key: RowKey, column: string, options?: RequestOptions): Promise<Value>;
    apply(schema: string, table: string, changes: readonly RowChange[], options?: RequestOptions): Promise<number>;
    /*
     * Aborting an `execute` the helper began waits for its answer: the results of what ran, ending with an
     * `error` of code `cancelled`, and whether a transaction is open. It rejects with `cancelled` when
     * nothing ran, or when the cancel could not be sent.
     */
    execute(sql: string, options?: ExecuteOptions): Promise<ExecuteResult>;
    page(sql: string, query: PageQuery, options?: RequestOptions): Promise<RowsResult>;
    /* Resolves whether a transaction is open after the action. */
    transaction(action: 'begin' | 'commit' | 'rollback', options?: RequestOptions): Promise<boolean>;
    export(request: ExportRequest, options?: RequestOptions): Promise<ExportResult>;
    import(schema: string, table: string, request: ImportRequest, options?: RequestOptions): Promise<number>;
    close(): Promise<void>;
}

export type ExecuteResult = DatabaseResult<'execute'>;

export interface PageQuery {
    readonly schema?: string;
    readonly offset: number;
    readonly limit: number;
    readonly cellLimit?: number;
    readonly maxBytes?: number;
}

export interface ExportRequest {
    readonly source: ExportSource;
    readonly format: FileFormat;
    readonly path: string;
    readonly header?: boolean;
    readonly tableName?: string;
}

export type ExportResult = DatabaseResult<'export'>;

export interface ImportRequest {
    readonly path: string;
    readonly format: 'csv' | 'tsv';
    readonly header: boolean;
    readonly columns: readonly (string | null)[];
}

/* Who changed a database outside the views, as a table names them to the person who has it open. */
export interface ChangeAuthor {
    /* Tells two authors with the same name apart, and keeps one author together under a new name. Without it the name decides. */
    readonly id?: string;
    readonly name: string;

    /* Shows what they did, such as the conversation it came from; the name is a button then. */
    open?(): void;
}

/* What changed in the shape of a database, so a tree or a structure view that shows it loads it again. */
export interface SchemaChange {
    readonly connectionId: string;
    /* `undefined` when the statement did not say which schema, which reloads every schema of the connection. */
    readonly schema?: string;
    /* The one table that changed; an open view of another table leaves it alone. */
    readonly table?: string;
    readonly by?: ChangeAuthor;
}

/* Rows that were added, changed or removed outside the views. What is left out is unknown, and every open table it may be about says so. */
export interface RowsChange {
    readonly connectionId: string;
    readonly schema?: string;
    readonly table?: string;
    readonly by?: ChangeAuthor;
}

export interface DatabaseClient {
    test(config: ConnectionConfig, options?: RequestOptions): Promise<ServerInfo>;
    discover(kind: 'docker', options?: RequestOptions & { readonly context?: string }): Promise<readonly DockerContainer[]>;
    sample(
        path: string,
        format: 'csv' | 'tsv',
        header: boolean,
        options?: RequestOptions
    ): Promise<{ readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }>;
    /*
     * Tells every listener the shape of a database changed. The client calls it itself after an `execute`
     * that ran `CREATE`, `ALTER`, `DROP`, `RENAME` or `TRUNCATE`; a view that changes the shape another way calls it too.
     */
    notifySchemaChange(change: SchemaChange): void;
    /* Returns the function that stops listening. */
    onSchemaChange(listener: (change: SchemaChange) => void): () => void;
    /*
     * Tells every listener that rows changed. The client never calls it itself: only the app knows what
     * ran outside the views. An open table offers to load again and keeps what a person has not submitted.
     */
    notifyRowsChange(change: RowsChange): void;
    /* Returns the function that stops listening. */
    onRowsChange(listener: (change: RowsChange) => void): () => void;
    /*
     * The session of this connection on a channel, the same object on every call. Each channel is its own
     * session on the host, so a transaction on one does not reach the others. A connection whose config
     * changed gets a new one, and the old one closes.
     */
    session(connection: Connection, channel?: string): DatabaseSession;
    disconnect(connectionId: string): Promise<void>;
    dispose(): Promise<void>;
}

export class DatabaseRequestError extends Error {
    readonly code: DatabaseErrorCode;
    readonly sqlState: string | undefined;
    readonly change: number | undefined;

    constructor(code: DatabaseErrorCode, message: string, sqlState?: string, change?: number) {
        super(message);
        this.name = 'DatabaseRequestError';
        this.code = code;
        this.sqlState = sqlState;
        this.change = change;
    }
}

/* Whether a request failed because it was canceled, which is no failure to show. */
export function isCancelled(error: unknown): boolean {
    return error instanceof DatabaseRequestError && error.code === 'cancelled';
}
