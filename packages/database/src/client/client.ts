import type { DatabaseMethod, DatabaseParams, DatabaseRequest, DatabaseResponse, DatabaseResult } from '../protocol/index.ts';
import {
    DatabaseRequestError,
    type Connection,
    type DatabaseClient,
    type DatabaseSession,
    type DatabaseTransport,
    type RequestOptions,
    type RowsChange,
    type SchemaChange
} from './types.ts';

interface Announcer<T> {
    notify(change: T): void;
    listen(listener: (change: T) => void): () => void;
}

function createAnnouncer<T>(failed: string): Announcer<T> {
    const listeners = new Set<(change: T) => void>();

    return {
        notify(change) {
            for (const listener of [...listeners]) {
                try {
                    listener(change);
                } catch (error) {
                    // One failing listener must neither hide the result of the statement nor keep the others from hearing it.
                    console.error(failed, error);
                }
            }
        },
        listen(listener) {
            listeners.add(listener);

            return () => {
                listeners.delete(listener);
            };
        }
    };
}

export interface DatabaseClientOptions {
    /* Makes the id of a request. `crypto.randomUUID()` when left out. */
    readonly createId?: () => string;
}

type Opened = DatabaseResult<'open'>;

/* The first protocol whose host has the helper itself check `needsTransaction`; one before it refuses the parameter. */
const GUARDED_SINCE = 6;

interface SendOptions {
    readonly signal?: AbortSignal | undefined;
    /* An abort sends the cancel and waits for the answer, which can still carry what ran. */
    readonly settles?: boolean;
    /* Told of every answer, also one that arrives after an abort already rejected the request. */
    readonly onAnswer?: (response: DatabaseResponse) => void;
}

function cancelledError(): DatabaseRequestError {
    return new DatabaseRequestError('cancelled', 'The request was cancelled.');
}

function isUnknownSession(error: unknown): boolean {
    return error instanceof DatabaseRequestError && error.code === 'unknown-session';
}

/* Whether a transaction is open after this answer; `undefined` for one that does not say. */
function transactionAfter(response: DatabaseResponse): boolean | undefined {
    if (!response.ok) {
        return response.error.inTransaction;
    }

    const { inTransaction, active } = (response.result ?? {}) as { readonly inTransaction?: boolean; readonly active?: boolean };

    return inTransaction ?? active;
}

const LEADING_COMMENTS = /^(?:\s+|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/;
const SCHEMA_STATEMENT = /^(?:create|alter|drop|rename|truncate)\b/i;

function changesSchema(sql: string): boolean {
    return SCHEMA_STATEMENT.test(sql.replace(LEADING_COMMENTS, ''));
}

/* Structural equality for the JSON a config is made of; a key set to `undefined` counts as absent. */
function isEqual(left: unknown, right: unknown): boolean {
    if (left === right) {
        return true;
    }

    if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
        return false;
    }

    const leftKeys = Object.keys(left).filter((key) => (left as Record<string, unknown>)[key] !== undefined);
    const rightKeys = Object.keys(right).filter((key) => (right as Record<string, unknown>)[key] !== undefined);

    return (
        leftKeys.length === rightKeys.length &&
        leftKeys.every((key) => isEqual((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]))
    );
}

/*
 * Rejects with `cancelled` as soon as the signal aborts, without waiting for the promise. It takes as
 * many turns without a signal as with one, so requests that wait for the same open are sent in order.
 */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (signal?.aborted) {
        promise.catch(() => {});

        return Promise.reject(cancelledError());
    }

    return new Promise<T>((resolve, reject) => {
        const onAbort = (): void => reject(cancelledError());

        signal?.addEventListener('abort', onAbort, { once: true });
        promise.then(resolve, reject).finally(() => signal?.removeEventListener('abort', onAbort));
    });
}

export function createDatabaseClient(transport: DatabaseTransport, options: DatabaseClientOptions = {}): DatabaseClient {
    const createId = options.createId ?? (() => crypto.randomUUID());
    const live = new Map<string, Map<string, ReturnType<typeof createSession>>>();
    // Every session that opened on the helper and has not closed, also one a newer session replaced on its channel.
    const held = new Set<ReturnType<typeof createSession>>();
    const schemaChanges = createAnnouncer<SchemaChange>('A schema change listener failed.');
    const rowsChanges = createAnnouncer<RowsChange>('A rows change listener failed.');

    const channelsOf = (connectionId: string): Map<string, ReturnType<typeof createSession>> => {
        let channels = live.get(connectionId);

        if (channels === undefined) {
            channels = new Map();
            live.set(connectionId, channels);
        }

        return channels;
    };

    const send = async <M extends DatabaseMethod>(
        method: M,
        params: DatabaseParams<M>,
        { signal, settles = false, onAnswer }: SendOptions = {}
    ): Promise<DatabaseResult<M>> => {
        if (signal?.aborted) {
            throw cancelledError();
        }

        const id = createId();
        const request = { id, method, params } as DatabaseRequest;

        return new Promise<DatabaseResult<M>>((resolve, reject) => {
            const onAbort = (): void => {
                const cancel: DatabaseRequest = { id: createId(), method: 'cancel', params: { request: id } };
                const canceling = new Promise<DatabaseResponse>((done) => done(transport(cancel))).then(
                    (response) => response.ok,
                    () => false
                );

                // Without a cancel that arrived, nothing tells the request to stop, so its answer may never come.
                void canceling.then((arrived) => {
                    if (!arrived) {
                        reject(cancelledError());
                    }
                });

                if (!settles) {
                    reject(cancelledError());
                }
            };

            signal?.addEventListener('abort', onAbort, { once: true });

            new Promise<DatabaseResponse>((done) => done(transport(request)))
                .then(
                    (response) => {
                        onAnswer?.(response);

                        if (response.ok) {
                            resolve(response.result as DatabaseResult<M>);
                        } else {
                            const { code, message, sqlState, change } = response.error;
                            reject(new DatabaseRequestError(code, message, sqlState, change));
                        }
                    },
                    (error: unknown) => reject(new DatabaseRequestError('helper-unavailable', error instanceof Error ? error.message : String(error)))
                )
                .finally(() => signal?.removeEventListener('abort', onAbort));
        });
    };

    const createSession = (initial: Connection, channel: string) => {
        let connection = initial;
        let opened: Opened | null = null;
        let opening: Promise<Opened> | null = null;
        let generation = 0;
        /* The session on the server that holds an open transaction. Compared by the object, since a transport may hand out an id again. */
        let transacting: Opened | null = null;

        /* A session that was closed and is used again is the one of its channel again, so the client makes no second one beside it. */
        const track = (): void => {
            const channels = channelsOf(connection.id);

            if (!channels.has(channel)) {
                channels.set(channel, created);
            }
        };

        const open = (): Promise<Opened> => {
            if (opened !== null) {
                return Promise.resolve(opened);
            }

            track();
            held.add(created);

            const started = generation;

            const settleOpening = (result: Opened | null): void => {
                if (generation === started) {
                    opened = result;
                    opening = null;
                }
            };

            opening ??= send('open', { connection: connection.config }).then(
                (result) => {
                    settleOpening(result);

                    return result;
                },
                (error: unknown) => {
                    settleOpening(null);

                    throw error;
                }
            );

            return opening;
        };

        /* A late answer of a session that is gone says nothing of the one opened since. */
        const note = (answered: Opened, response: DatabaseResponse): void => {
            if (answered !== opened) {
                return;
            }

            // A helper that exited took its sessions along.
            if (!response.ok && (response.error.code === 'unknown-session' || response.error.code === 'helper-exited')) {
                opened = null;

                return;
            }

            const active = transactionAfter(response);

            if (active !== undefined) {
                transacting = active ? answered : null;
            }
        };

        /* Reads are safe to send twice, so they open again and retry once; a write is not, so it only drops the session. */
        const request = async <M extends DatabaseMethod>(
            method: M,
            build: (session: string, current: Opened) => DatabaseParams<M>,
            requestOptions: RequestOptions | undefined,
            retryableRead: boolean,
            settles = false
        ): Promise<DatabaseResult<M>> => {
            const signal = requestOptions?.signal;
            const started = generation;

            for (let attempt = 0; ; attempt++) {
                if (signal?.aborted) {
                    throw cancelledError();
                }

                const current = await raceAbort(open(), signal);

                if (generation !== started) {
                    throw cancelledError();
                }

                const params = build(current.session, current);

                try {
                    const result = await send(method, params, { signal, settles, onAnswer: (response) => note(current, response) });

                    // A read from a closed channel is stale. A completed write still tells the caller what ran.
                    if (retryableRead && generation !== started) {
                        throw cancelledError();
                    }

                    return result;
                } catch (error) {
                    if (generation !== started || !isUnknownSession(error) || !retryableRead || attempt > 0) {
                        throw error;
                    }
                }
            }
        };

        const close = async (): Promise<void> => {
            const channels = live.get(connection.id);

            if (channels?.get(channel) === created) {
                channels.delete(channel);

                if (channels.size === 0) {
                    live.delete(connection.id);
                }
            }

            held.delete(created);
            // Detach before waiting. A caller may already be opening this channel again when the old reply lands.
            generation++;
            const pending = opening;
            const ready = opened;
            opening = null;
            opened = null;
            const current = ready ?? (pending === null ? null : await pending.catch(() => null));

            if (current !== null) {
                await send('close', { session: current.session }).catch(() => {});
            }
        };

        const session: DatabaseSession = {
            get connection() {
                return connection;
            },
            get inTransaction() {
                return opened !== null && transacting === opened;
            },
            async server(requestOptions) {
                if (requestOptions?.signal?.aborted) {
                    throw cancelledError();
                }

                const started = generation;
                const current = await raceAbort(open(), requestOptions?.signal);

                if (generation !== started) {
                    throw cancelledError();
                }

                return current.server;
            },
            async schemas(requestOptions) {
                return (await request('schemas', (id) => ({ session: id }), requestOptions, true)).schemas;
            },
            async tables(schema, requestOptions) {
                return (await request('tables', (id) => ({ session: id, schema }), requestOptions, true)).tables;
            },
            structure(schema, table, requestOptions) {
                return request('structure', (id) => ({ session: id, schema, table }), requestOptions, true);
            },
            rows(schema, table, query, requestOptions) {
                return request('rows', (id) => ({ session: id, schema, table, ...query }), requestOptions, true);
            },
            async count(schema, table, where, requestOptions) {
                const params = (id: string) => (where === undefined ? { session: id, schema, table } : { session: id, schema, table, where });

                return (await request('count', params, requestOptions, true)).count;
            },
            async cell(schema, table, key, column, requestOptions) {
                return (await request('cell', (id) => ({ session: id, schema, table, key, column }), requestOptions, true)).value;
            },
            async apply(schema, table, changes, requestOptions) {
                return (await request('apply', (id) => ({ session: id, schema, table, changes }), requestOptions, false)).affected;
            },
            async execute(sql, executeOptions) {
                const { signal: _signal, needsTransaction, ...rest } = executeOptions ?? {};

                const paramsOf = (id: string, current: Opened): DatabaseParams<'execute'> => {
                    const params = { session: id, sql, ...rest };

                    if (!needsTransaction) {
                        return params;
                    }

                    // The helper knows best, since what was sent before this may still end the transaction.
                    if ((current.protocol ?? 0) >= GUARDED_SINCE) {
                        return { ...params, needsTransaction };
                    }

                    if (transacting !== current) {
                        throw new DatabaseRequestError('no-transaction', 'No transaction is open in the session, so nothing ran.');
                    }

                    return params;
                };

                const result = await request('execute', paramsOf, executeOptions, false, true);

                if (result.results.some((item) => item.kind !== 'error' && changesSchema(item.sql))) {
                    schemaChanges.notify({ connectionId: connection.id, ...(rest.schema === undefined ? {} : { schema: rest.schema }) });
                }

                return result;
            },
            page(sql, query, requestOptions) {
                return request('page', (id) => ({ session: id, sql, ...query }), requestOptions, true);
            },
            async transaction(action, requestOptions) {
                // An abort waits for the answer, since a commit that made it to the server ended the transaction.
                return (await request('transaction', (id) => ({ session: id, action }), requestOptions, false, true)).active;
            },
            export(exportRequest, requestOptions) {
                return request('export', (id) => ({ session: id, ...exportRequest }), requestOptions, false);
            },
            async import(schema, table, importRequest, requestOptions) {
                return (await request('import', (id) => ({ session: id, schema, table, ...importRequest }), requestOptions, false)).rows;
            },
            close
        };

        const created = {
            session,
            close,
            update(next: Connection): void {
                connection = next;
            }
        };

        return created;
    };

    return {
        test(config, requestOptions) {
            return send('test', { connection: config }, { signal: requestOptions?.signal }).then((result) => result.server);
        },
        async discover(kind, discoverOptions) {
            const params = discoverOptions?.context === undefined ? { kind } : { kind, context: discoverOptions.context };

            return (await send('discover', params, { signal: discoverOptions?.signal })).containers;
        },
        sample(path, format, header, requestOptions) {
            return send('sample', { path, format, header }, { signal: requestOptions?.signal });
        },
        notifySchemaChange: schemaChanges.notify,
        onSchemaChange: schemaChanges.listen,
        notifyRowsChange: rowsChanges.notify,
        onRowsChange: rowsChanges.listen,
        session(connection, channel = '') {
            const existing = live.get(connection.id)?.get(channel);

            if (existing !== undefined && isEqual(existing.session.connection.config, connection.config)) {
                existing.update(connection);

                return existing.session;
            }

            void existing?.close();

            const created = createSession(connection, channel);
            channelsOf(connection.id).set(channel, created);

            return created.session;
        },
        async disconnect(connectionId) {
            live.delete(connectionId);
            await Promise.all([...held].filter((entry) => entry.session.connection.id === connectionId).map((entry) => entry.close()));
        },
        async dispose() {
            live.clear();
            await Promise.all([...held].map((entry) => entry.close()));
        }
    };
}
