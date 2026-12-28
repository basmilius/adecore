import { useEffect } from 'react';
import { useDatabaseClient } from './client-context.ts';
import type { RowsChange, SchemaChange } from './client/types.ts';
import { useStableCallback } from './use-stable-callback.ts';

/* An app may name a table as a statement spelled it. Where two names differ in case alone, one change too many does no harm. */
export function isSameName(left: string, right: string): boolean {
    return left.toLowerCase() === right.toLowerCase();
}

/* Calls `onChange` when the shape of this schema changed, or of its connection when the change names no schema. */
export function useSchemaChange(connectionId: string, schema: string, onChange: (change: SchemaChange) => void): void {
    const client = useDatabaseClient();
    const notify = useStableCallback(onChange);

    useEffect(
        () =>
            client.onSchemaChange((change) => {
                if (change.connectionId === connectionId && isSameName(change.schema ?? schema, schema)) {
                    notify(change);
                }
            }),
        [client, connectionId, schema, notify]
    );
}

/* Calls `onChange` when rows of this table changed, or may have, since the change does not say of which table or schema. */
export function useRowsChange(connectionId: string, schema: string, table: string, onChange: (change: RowsChange) => void): void {
    const client = useDatabaseClient();
    const notify = useStableCallback(onChange);

    useEffect(
        () =>
            client.onRowsChange((change) => {
                if (change.connectionId === connectionId && isSameName(change.schema ?? schema, schema) && isSameName(change.table ?? table, table)) {
                    notify(change);
                }
            }),
        [client, connectionId, schema, table, notify]
    );
}
