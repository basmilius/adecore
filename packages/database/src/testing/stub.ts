import i18next from 'i18next';
import type { Connection, DatabaseClient, DatabaseSession } from '../client/types.ts';
import { emptyColumn, type ColumnDraft } from '../ddl/index.ts';
import type { ColumnInfo } from '../protocol/index.ts';

/* An i18next with no words of its own: `UIProvider` and `DatabaseProvider` add theirs. */
export async function createI18n() {
    const i18n = i18next.createInstance();
    await i18n.init({ lng: 'en', fallbackLng: 'en', resources: {}, interpolation: { escapeValue: false } });

    return i18n;
}

/* A nullable text column as a server reports it. */
export function columnInfo(name: string, type: string, extra: Partial<ColumnInfo> = {}): ColumnInfo {
    return {
        name,
        type,
        kind: 'text',
        nullable: true,
        defaultValue: null,
        autoIncrement: false,
        generated: false,
        comment: null,
        ...extra
    };
}

/* A column a person added to a draft, which the table does not have yet. */
export function addedColumn(name: string, type: string, rest: Partial<ColumnDraft> = {}): ColumnDraft {
    return { ...emptyColumn(name), type, ...rest };
}

function refuse<T>(): Promise<T> {
    return Promise.reject(new Error('stub'));
}

/* A client for a render test that never reaches the server; whatever a test needs it overrides. Internal, not exported from the testing entry. */
export function stubClient(overrides: Partial<DatabaseClient> = {}): DatabaseClient {
    return {
        test: refuse,
        discover: refuse,
        sample: refuse,
        notifySchemaChange: () => {},
        onSchemaChange: () => () => {},
        notifyRowsChange: () => {},
        onRowsChange: () => () => {},
        session: () => {
            throw new Error('stub');
        },
        disconnect: () => Promise.resolve(),
        dispose: () => Promise.resolve(),
        ...overrides
    };
}

/* A session whose requests never settle, which is what a view shows while it loads. */
export function stubSession(connection: Connection): DatabaseSession {
    const pending = <T>(): Promise<T> => new Promise<T>(() => {});

    return {
        connection,
        inTransaction: false,
        server: pending,
        schemas: pending,
        tables: pending,
        structure: pending,
        rows: pending,
        count: pending,
        cell: pending,
        apply: pending,
        execute: pending,
        page: pending,
        transaction: pending,
        export: pending,
        import: pending,
        close: () => Promise.resolve()
    };
}
