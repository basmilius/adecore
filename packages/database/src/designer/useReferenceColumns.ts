import { useEffect, useRef, useState } from 'react';
import type { Connection, DatabaseClient } from '../client/types.ts';
import { isSelfReference, type ForeignKeyDraft, type TableDraft } from '../ddl/index.ts';

interface Cache {
    readonly connectionId: string;
    readonly columns: ReadonlyMap<string, readonly string[]>;
}

/* The tables asked for since the connection or a shape last changed. An answer to an older round is stale. */
interface Round {
    readonly connectionId: string;
    readonly tables: Set<string>;
}

/*
 * The columns of the other tables the draft's foreign keys point at, loaded as they are picked and
 * again when a shape changes. A table that fails to load has no columns to pick from, which stops
 * the wait.
 */
export function useReferenceColumns(
    client: DatabaseClient,
    connection: Connection,
    schema: string,
    draft: TableDraft
): (foreignKey: ForeignKeyDraft) => readonly string[] | null {
    const connectionId = connection.id;
    const [cache, setCache] = useState<Cache>({ connectionId, columns: new Map() });
    const [version, setVersion] = useState(0);
    const round = useRef<Round>({ connectionId, tables: new Set() });

    const tableKey = (foreignKey: ForeignKeyDraft): string => JSON.stringify([foreignKey.referencedSchema || schema, foreignKey.referencedTable]);

    const wanted = draft.foreignKeys.filter((foreignKey) => foreignKey.referencedTable !== '' && !isSelfReference(draft, foreignKey)).map(tableKey);
    const wantedKey = JSON.stringify([...new Set(wanted)].sort());

    useEffect(
        () =>
            client.onSchemaChange((change) => {
                if (change.connectionId === connectionId) {
                    round.current = { connectionId, tables: new Set() };
                    setVersion((now) => now + 1);
                }
            }),
        [client, connectionId]
    );

    useEffect(() => {
        if (round.current.connectionId !== connectionId) {
            round.current = { connectionId, tables: new Set() };
        }

        const asking = round.current;

        for (const key of JSON.parse(wantedKey) as string[]) {
            if (asking.tables.has(key)) {
                continue;
            }

            asking.tables.add(key);
            const [referencedSchema, referencedTable] = JSON.parse(key) as [string, string];

            client
                .session(connection)
                .structure(referencedSchema, referencedTable)
                .then(
                    (structure) => structure.columns.map((column) => column.name),
                    () => []
                )
                .then((names) => {
                    if (round.current === asking) {
                        setCache((now) => ({ connectionId, columns: new Map(now.connectionId === connectionId ? now.columns : []).set(key, names) }));
                    }
                });
        }
    }, [client, connection, connectionId, wantedKey, version]);

    return (foreignKey) => (cache.connectionId === connectionId ? (cache.columns.get(tableKey(foreignKey)) ?? null) : null);
}
