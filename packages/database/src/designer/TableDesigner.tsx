import { Banner, Button, Spinner, messageOf } from '@adecore/ui';
import clsx from 'clsx';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { useDatabaseAction, useDatabaseClient } from '../client-context.ts';
import type { Connection, ExecuteResult } from '../client/types.ts';
import { dialectOf, draftOf, emptyDraft, type Dialect, type TableDraft } from '../ddl/index.ts';
import type { TableStructure } from '../protocol/index.ts';
import { useLoaded } from '../table/useLoaded.ts';
import { useReportDirty } from '../use-report-dirty.ts';
import { useSchemaChange } from '../use-schema-change.ts';
import { DesignerView } from './DesignerView.tsx';
import { planOf, sameStructure } from './plan.ts';
import { leftChanges, recoverFrom } from './recover.ts';
import { useReferenceColumns } from './useReferenceColumns.ts';

export interface TableDesignerProps {
    connection: Connection;
    schema: string;
    /* The table to modify; without one the designer makes a new table. */
    table?: string;
    /* The app's own content at the start of the toolbar, before the name of the table, such as where it is. */
    toolbarStart?: ReactNode;
    /* Told whether the draft holds changes that are not applied. The draft goes when the designer unmounts. */
    onDirtyChange?(dirty: boolean): void;
    className?: string;
    ref?: Ref<HTMLDivElement>;
}

interface Snapshot {
    readonly dialect: Dialect;
    /* `null` for a table that does not exist yet. */
    readonly structure: TableStructure | null;
    readonly tables: readonly string[];
}

interface Editing {
    readonly snapshot: Snapshot | null;
    /* The draft Revert goes back to; the draft is this very object until something is edited. */
    readonly baseline: TableDraft;
    readonly draft: TableDraft;
}

/* Why the draft no longer fits the table, and the table a reload opens. */
interface Stale {
    readonly reason: 'elsewhere' | 'halfway';
    readonly table: string | null;
}

/* Creates a table or modifies one: its columns, indexes, foreign keys and options, with the SQL it will run shown before it runs. */
export function TableDesigner({ connection, schema, table, toolbarStart, onDirtyChange, className, ref }: TableDesignerProps) {
    const { t } = useTranslation('database');
    const client = useDatabaseClient();
    const onAction = useDatabaseAction();
    // With the config, since a connection that points elsewhere has another table by that name.
    const requested = JSON.stringify([connection.id, connection.config, schema, table]);
    const [subject, setSubject] = useState({ requested, current: table ?? null });
    const [editing, setEditing] = useState<Editing>(() => {
        const baseline = emptyDraft();

        return { snapshot: null, baseline, draft: baseline };
    });
    const [confirming, setConfirming] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const [stale, setStale] = useState<Stale | null>(null);
    const applying = useRef(false);

    if (subject.requested !== requested) {
        setSubject({ requested, current: table ?? null });
        setConfirming(false);
        setFailure(null);
        setStale(null);
    }

    const loaded = useLoaded<Snapshot>(
        async (signal) => {
            const session = client.session(connection);

            const [server, structure, tables] = await Promise.all([
                session.server({ signal }),
                subject.current === null ? Promise.resolve(null) : session.structure(schema, subject.current, { signal }),
                session.tables(schema, { signal })
            ]);

            return { dialect: dialectOf(server), structure, tables: tables.filter((info) => info.kind === 'table').map((info) => info.name) };
        },
        JSON.stringify([requested, subject.current])
    );

    const snapshot = loaded.value;

    // The apply of this designer reloads by itself; a change from elsewhere replaces an untouched draft and warns about an edited one.
    useSchemaChange(connection.id, schema, () => {
        if (applying.current) {
            return;
        }

        if (loaded.error !== null || editing.draft === editing.baseline) {
            loaded.reload();
        } else {
            setStale((now) => now ?? { reason: 'elsewhere', table: subject.current });
        }
    });

    if (snapshot !== null && editing.snapshot !== snapshot) {
        const baseline = snapshot.structure === null ? emptyDraft() : draftOf(snapshot.dialect, snapshot.structure);
        setEditing({ snapshot, baseline, draft: baseline });
        setStale(null);
    }

    const draft = editing.draft;

    useReportDirty(draft !== editing.baseline, onDirtyChange);

    const plan = useMemo(() => (snapshot === null ? null : planOf(snapshot.dialect, schema, snapshot.structure, draft)), [snapshot, schema, draft]);
    const referenceColumns = useReferenceColumns(client, connection, schema, draft);

    const readOnlyReason =
        connection.config.readOnly === true ? t('designer.readOnly.connection') : snapshot?.structure?.kind === 'view' ? t('designer.readOnly.view') : null;

    function openTable(name: string): void {
        setSubject({ requested, current: name });
        onAction?.({ kind: 'edit-table', ref: { connectionId: connection.id, schema, table: name } });
    }

    function reloadStale(): void {
        setFailure(null);

        if (stale !== null && stale.table !== null && stale.table !== subject.current) {
            openTable(stale.table);
        } else {
            loaded.reload();
        }
    }

    async function apply(): Promise<void> {
        if (snapshot === null || plan === null) {
            return;
        }

        const session = client.session(connection);
        const statements = plan.statements;
        const wasNew = snapshot.structure === null;

        const settle = (message: string | null): void => {
            setFailure(message);
            setConfirming(false);
        };

        let outcome: ExecuteResult;
        applying.current = true;

        try {
            // The script says the whole table, so it would drop a column that someone added since.
            if (snapshot.structure !== null && !sameStructure(snapshot.structure, await session.structure(schema, snapshot.structure.name))) {
                settle(null);
                setStale({ reason: 'elsewhere', table: subject.current });

                return;
            }

            outcome = await session.execute(statements.join(';\n'), { schema });
        } catch (e) {
            settle(messageOf(e, t('designer.failed')));

            return;
        } finally {
            applying.current = false;
        }

        const failed = outcome.results.find((result) => result.kind === 'error');

        if (failed?.kind === 'error') {
            await recoverFrom(session, statements, failed.sql, outcome.inTransaction);
            settle(failed.error.message);

            if (leftChanges(statements, outcome.results)) {
                // A rename is the last thing a script does, so only a new table goes by another name than it had.
                setStale({ reason: 'halfway', table: wasNew ? draft.name : subject.current });
            }

            return;
        }

        settle(null);
        // Applied, so nothing of it is unsaved any more, also when the table does not load again.
        setEditing((now) => ({ ...now, baseline: draft }));

        // The client has told its listeners already: `execute` does for a statement that creates, alters or drops.
        if (wasNew || draft.name !== draft.originalName) {
            openTable(draft.name);
        } else {
            loaded.reload();
        }
    }

    return (
        <div ref={ref} className={clsx('flex min-h-0 min-w-0 flex-col', className)}>
            {loaded.loading && (
                <div className="grid grow place-items-center py-8 text-text-muted">
                    <Spinner size={20} label={t('designer.loading')} />
                </div>
            )}
            {loaded.error !== null && (
                <div className="p-3">
                    <Banner icon={CircleAlert} tone="error" className="w-full" message={loaded.error}>
                        <Button variant="secondary" size="sm" onClick={loaded.reload}>
                            {t('designer.retry')}
                        </Button>
                    </Banner>
                </div>
            )}
            {stale !== null && loaded.error === null && (
                <div className="shrink-0 px-3 pt-3">
                    <Banner
                        icon={RefreshCw}
                        tone="neutral"
                        className="w-full"
                        message={t(stale.reason === 'halfway' ? 'designer.halfway' : 'designer.changed')}
                    >
                        <Button variant="secondary" size="sm" onClick={reloadStale}>
                            {t('designer.reload')}
                        </Button>
                    </Banner>
                </div>
            )}
            {!loaded.loading && loaded.error === null && snapshot !== null && plan !== null && (
                <DesignerView
                    className="grow"
                    dialect={snapshot.dialect}
                    schema={schema}
                    draft={draft}
                    isNew={snapshot.structure === null}
                    changed={draft !== editing.baseline}
                    tables={snapshot.tables}
                    plan={plan}
                    readOnlyReason={readOnlyReason}
                    failure={failure}
                    confirming={confirming}
                    referenceColumns={referenceColumns}
                    onChange={(next) => setEditing({ ...editing, draft: next })}
                    onRequestApply={() => setConfirming(true)}
                    onConfirm={apply}
                    onCancelConfirm={() => setConfirming(false)}
                    onRevert={() => {
                        setEditing({ ...editing, draft: editing.baseline });
                        setFailure(null);

                        // What was loaded is not what the table is any more.
                        if (stale !== null) {
                            reloadStale();
                        }
                    }}
                    onDismissFailure={() => setFailure(null)}
                    toolbarStart={toolbarStart}
                />
            )}
        </div>
    );
}
