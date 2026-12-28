import { messageOf } from '@adecore/ui';
import { useCallback, useRef, type RefObject } from 'react';
import type { DatabaseSession } from '../client/types.ts';
import type { RowsResult, TableStructure } from '../protocol/index.ts';
import { useLoaded } from './useLoaded.ts';

/*
 * One read of a table. Its rows are told apart by the row key of its structure, so the two are read and
 * replaced together: old rows under a new key would send an edit to another record.
 */
export interface TablePage {
    /* `null` when only the rows could be read, which leaves them read only. */
    readonly structure: TableStructure | null;
    readonly structureError: string | null;
    readonly rows: RowsResult;
    /* What was asked for, which the query on screen may be ahead of. */
    readonly where: string;
    readonly orderBy: string;
    readonly offset: number;
    /* How many changes from outside were known when the read began. Once more are known, the rows may be old. */
    readonly outsideChanges: number;
}

interface PageQuery extends Pick<TablePage, 'where' | 'orderBy' | 'offset'> {
    readonly outsideChanges: RefObject<number>;
    readonly limit: number;
}

interface TablePageState {
    /* The last page that arrived; it stays while the next one loads, and when that one fails. */
    readonly page: TablePage | null;
    /* The page is the answer to what was asked last. Only then do its rows stand for what an edit would change. */
    readonly current: boolean;
    readonly loading: boolean;
    readonly error: string | null;
    reload(): void;
    /* The structure may have changed, so whichever page loads next reads it again. */
    expireStructure(): void;
}

export function useTablePage(
    session: DatabaseSession,
    schema: string,
    table: string,
    { where, orderBy, offset, limit, outsideChanges }: PageQuery
): TablePageState {
    const wanted = useRef(0);
    const known = useRef<{ version: number; structure: TableStructure } | null>(null);

    const load = useLoaded(
        async (signal): Promise<TablePage> => {
            const version = wanted.current;
            const knownChanges = outsideChanges.current;
            const kept = known.current?.version === version ? known.current.structure : null;

            const reading: Promise<Pick<TablePage, 'structure' | 'structureError'>> =
                kept === null
                    ? session.structure(schema, table, { signal }).then(
                          (structure) => ({ structure, structureError: null }),
                          (error: unknown) => {
                              // The first page is worth showing without it; a later one would replace a page that has both.
                              if (known.current !== null) {
                                  throw error;
                              }

                              return { structure: null, structureError: messageOf(error) };
                          }
                      )
                    : Promise.resolve({ structure: kept, structureError: null });

            const [shape, rows] = await Promise.all([
                reading,
                session.rows(schema, table, { where: where || undefined, orderBy: orderBy || undefined, offset, limit }, { signal })
            ]);

            if (shape.structure !== null && !signal.aborted) {
                known.current = { version, structure: shape.structure };
            }

            return { ...shape, rows, where, orderBy, offset, outsideChanges: knownChanges };
        },
        JSON.stringify([where, orderBy, offset, limit])
    );

    return {
        page: load.value,
        current: load.value !== null && !load.loading && load.error === null,
        loading: load.loading,
        error: load.error ?? load.value?.structureError ?? null,
        reload: load.reload,
        expireStructure: useCallback(() => {
            wanted.current++;
        }, [])
    };
}
