import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { DatabaseAction } from '../actions.ts';
import type { Connection, SchemaChange } from '../client/types.ts';
import type { StatementResult, TableStructure } from '../protocol/index.ts';
import type { Mounted, RecordedTransport } from '../testing/dom/harness.tsx';
import { MOD, byText, clientOver, click, done, find, findAll, mount, perform, press, recordTransport, type, waitFor } from '../testing/dom/harness.tsx';
import { SHOP_PATH, shopDatabase } from '../testing/dom/shop.ts';
import { fakeDatabaseTransport } from '../testing/index.ts';
import { TableDesigner } from './TableDesigner.tsx';

const connection: Connection = { id: 'one', name: 'Shop', config: { engine: 'sqlite', path: SHOP_PATH } };

function preview(): string {
    return (find('section[aria-label=SQL]').textContent ?? '').replace(/\s+/g, ' ');
}

function applyButton(label: string): HTMLButtonElement {
    return byText('button', label) as HTMLButtonElement;
}

function nameFields(): HTMLInputElement[] {
    return findAll('input[aria-label=Name]') as HTMLInputElement[];
}

function refused(sql: string, message: string): StatementResult {
    return { kind: 'error', sql, error: { code: 'query-failed', message }, elapsedMs: 0 };
}

/* A table with one column, and a foreign key per `schema.table` it references. */
function tableOf(schema: string, name: string, column: string, references: readonly string[] = []): TableStructure {
    return {
        schema,
        name,
        kind: 'table',
        columns: [
            { name: column, type: 'INTEGER', kind: 'integer', nullable: false, defaultValue: null, autoIncrement: false, generated: false, comment: null }
        ],
        primaryKey: [column],
        rowKey: [column],
        indexes: [],
        foreignKeys: references.map((reference) => {
            const [referencedSchema, referencedTable] = reference.split('.') as [string, string];

            return {
                name: `fk_${referencedTable}`,
                columns: [column],
                referencedSchema,
                referencedTable,
                referencedColumns: ['id'],
                onUpdate: null,
                onDelete: null
            };
        }),
        ddl: null
    };
}

function referencedPicks(): string[] {
    return findAll('[role=group][aria-label="Referenced columns"]').map((group) => group.textContent ?? '');
}

describe('TableDesigner in a DOM', () => {
    let recorded: RecordedTransport;
    let client: ReturnType<typeof clientOver>;
    let actions: DatabaseAction[];
    let changes: SchemaChange[];
    let mounted: Mounted;
    let stopListening: () => void;

    const open = async (table?: string, config: Connection['config'] = connection.config): Promise<void> => {
        mounted = await mount(<TableDesigner connection={{ ...connection, config }} schema="main" table={table} />, { client, actions });
    };

    beforeEach(() => {
        recorded = recordTransport(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));
        recorded.onExecute((sql) => [done(sql, 0)]);
        client = clientOver(recorded.transport);
        actions = [];
        changes = [];
        stopListening = client.onSchemaChange((change) => changes.push(change));
    });

    afterEach(async () => {
        stopListening();
        await mounted.unmount();
        await client.dispose();
    });

    test('starts from the table as it is, with Apply closed and nothing to run', async () => {
        await open('customers');

        expect(nameFields().map((field) => field.value)).toEqual(['id', 'name']);
        expect(preview()).toContain('No changes');
        expect(applyButton('Apply').disabled).toBe(true);
        expect(applyButton('Revert').disabled).toBe(true);
    });

    test('reports no unsaved changes while its table does not load', async () => {
        const reported: boolean[] = [];
        const failing = clientOver(async (request) =>
            request.method === 'structure' ? { id: request.id, ok: false, error: { code: 'query-failed', message: 'Gone' } } : recorded.transport(request)
        );
        mounted = await mount(<TableDesigner connection={connection} schema="main" table="customers" onDirtyChange={(dirty) => reported.push(dirty)} />, {
            client: failing
        });
        await waitFor(() => expect(document.body.textContent).toContain('Gone'));
        expect(reported).not.toContain(true);
        await failing.dispose();
    });

    test('reports no unsaved changes after an apply whose table does not load again', async () => {
        const reported: boolean[] = [];
        mounted = await mount(<TableDesigner connection={connection} schema="main" table="customers" onDirtyChange={(dirty) => reported.push(dirty)} />, {
            client
        });
        await click(byText('button', 'Add column'));
        expect(reported.at(-1)).toBe(true);

        recorded.onExecute((sql) => {
            recorded.respond('structure', () => {
                throw new Error('Gone');
            });

            return [done(sql, 0)];
        });
        await click(applyButton('Apply'));
        await click(byText('[role=dialog] button', 'Apply'));
        expect(reported.at(-1)).toBe(false);
    });

    test('shows the SQL of a new column as soon as it is added, and updates it as the column is edited', async () => {
        await open('customers');
        await click(byText('button', 'Add column'));

        expect(nameFields()).toHaveLength(3);
        expect(preview()).toContain('ALTER TABLE "customers" ADD COLUMN "column_3" INTEGER;');
        expect(applyButton('Apply').disabled).toBe(false);

        await type(nameFields()[2]!, 'nickname');
        await type(find('input[aria-label=Type]', findAll('tbody tr').at(-1)!) as HTMLInputElement, 'TEXT');
        expect(preview()).toContain('ALTER TABLE "customers" ADD COLUMN "nickname" TEXT;');
    });

    test('Revert puts the table back', async () => {
        await open('customers');
        await click(byText('button', 'Add column'));
        await click(byText('button', 'Revert'));

        expect(nameFields()).toHaveLength(2);
        expect(preview()).toContain('No changes');
    });

    test('Apply asks first, then runs the statements, tells the client once and loads the table again', async () => {
        await open('customers');
        await click(byText('button', 'Add column'));
        await type(nameFields()[2]!, 'nickname');
        await click(applyButton('Apply'));

        const dialog = find('[role=dialog]');
        expect(dialog.textContent).toContain('Run 1 statement?');
        expect(dialog.textContent).toContain('ALTER TABLE "customers" ADD COLUMN "nickname" INTEGER;');
        expect(recorded.executed()).toEqual([]);
        expect(changes).toEqual([]);

        const structures = recorded.of('structure').length;
        await click(byText('[role=dialog] button', 'Apply'));

        expect(recorded.executed()).toEqual(['ALTER TABLE "customers" ADD COLUMN "nickname" INTEGER']);
        expect(changes).toEqual([{ connectionId: 'one', schema: 'main' }]);
        await waitFor(() => expect(recorded.of('structure').length).toBeGreaterThan(structures));
        expect(findAll('[role=dialog]')).toEqual([]);
    });

    test('loads the table again when another view changed it and the draft is untouched', async () => {
        await open('customers');
        const structures = recorded.of('structure').length;
        await perform(() => client.notifySchemaChange({ connectionId: 'one', schema: 'main' }));

        await waitFor(() => expect(recorded.of('structure').length).toBeGreaterThan(structures));
        expect(document.body.textContent).not.toContain('The table changed');
    });

    test('keeps an edited draft when another view changed the table, and reloads on request', async () => {
        await open('customers');
        await click(byText('button', 'Add column'));
        const structures = recorded.of('structure').length;
        await perform(() => client.notifySchemaChange({ connectionId: 'one', schema: 'main' }));

        expect(document.body.textContent).toContain('The table changed elsewhere');
        expect(recorded.of('structure')).toHaveLength(structures);
        expect(nameFields()).toHaveLength(3);

        await click(byText('button', 'Reload'));
        await waitFor(() => expect(nameFields()).toHaveLength(2));
        expect(document.body.textContent).not.toContain('The table changed');
    });

    test('runs nothing over a column that another session added since the table was read', async () => {
        await open('customers');
        await click(byText('button', 'Add column'));
        await click(applyButton('Apply'));
        recorded.respond('structure', ({ schema, table }) => tableOf(schema, table, 'added'));
        await click(byText('[role=dialog] button', 'Apply'));

        expect(recorded.executed()).toEqual([]);
        expect(document.body.textContent).toContain('The table changed elsewhere');
        await click(byText('button', 'Reload'));
        await waitFor(() => expect(nameFields().map((field) => field.value)).toEqual(['added']));
    });

    test('starts again when its connection points at another database', async () => {
        const other = '/other.sqlite';
        client = clientOver(
            fakeDatabaseTransport({
                databases: {
                    [SHOP_PATH]: shopDatabase,
                    [other]: { schemas: { main: { customers: { columns: [tableOf('main', 'customers', 'code').columns[0]!], rows: [] } } } }
                }
            })
        );
        await open('customers');
        await click(byText('button', 'Add column'));
        await mounted.rerender(<TableDesigner connection={{ ...connection, config: { engine: 'sqlite', path: other } }} schema="main" table="customers" />);

        await waitFor(() => expect(nameFields().map((field) => field.value)).toEqual(['code']));
        expect(applyButton('Apply').disabled).toBe(true);
    });

    test('ignores a change of another schema', async () => {
        await open('customers');
        const structures = recorded.of('structure').length;
        await perform(() => client.notifySchemaChange({ connectionId: 'one', schema: 'other' }));
        expect(recorded.of('structure')).toHaveLength(structures);
    });

    test('Mod+S asks as Apply does', async () => {
        await open('customers');
        await click(byText('button', 'Add column'));
        await press(nameFields()[0]!, 's', { ...MOD, code: 'KeyS' });

        expect(find('[role=dialog]').textContent).toContain('Run 1 statement?');
    });

    test('Mod+S asks nothing while there is nothing to apply', async () => {
        await open('customers');
        await press(nameFields()[0]!, 's', { ...MOD, code: 'KeyS' });

        expect(findAll('[role=dialog]')).toEqual([]);
    });

    test('keeps the draft and shows the message when the server refuses, without telling the client', async () => {
        recorded.onExecute((sql) => [{ kind: 'error', sql, error: { code: 'query-failed', message: 'duplicate column name: nickname' }, elapsedMs: 0 }]);
        await open('customers');
        await click(byText('button', 'Add column'));
        await type(nameFields()[2]!, 'nickname');
        await click(applyButton('Apply'));
        await click(byText('[role=dialog] button', 'Apply'));

        expect(document.body.textContent).toContain('duplicate column name: nickname');
        expect(changes).toEqual([]);
        expect(nameFields()).toHaveLength(3);
        expect(findAll('[role=dialog]')).toEqual([]);
    });

    test('offers the table as it is now after a script that failed halfway', async () => {
        recorded.onExecute((sql) => [done(sql.split(';')[0]!, 0), refused(sql.split(';')[1]!, 'duplicate column name: column_4')]);
        await open('customers');
        await click(byText('button', 'Add column'));
        await click(byText('button', 'Add column'));
        await click(applyButton('Apply'));
        await click(byText('[role=dialog] button', 'Apply'));

        expect(document.body.textContent).toContain('duplicate column name: column_4');
        expect(document.body.textContent).toContain('Some statements ran');
        expect(nameFields()).toHaveLength(4);

        const structures = recorded.of('structure').length;
        await click(byText('button', 'Reload'));
        expect(recorded.of('structure').length).toBeGreaterThan(structures);
        expect(nameFields()).toHaveLength(2);
        expect(document.body.textContent).not.toContain('duplicate column name');
        expect(document.body.textContent).not.toContain('Some statements ran');
    });

    test('opens a new table that was created before its script failed', async () => {
        recorded.onExecute((sql) => [done(sql.split(';')[0]!, 0), refused('CREATE INDEX', 'index idx already exists')]);
        await open(undefined);
        await type(find('input[placeholder=table_name]') as HTMLInputElement, 'invoices');
        await click(byText('button', 'Add column'));
        await click(applyButton('Create table'));
        await click(byText('[role=dialog] button', 'Create table'));
        expect(document.body.textContent).toContain('index idx already exists');

        recorded.respond('structure', ({ schema, table }) => tableOf(schema, table, 'number'));
        await click(byText('button', 'Reload'));
        expect(actions).toEqual([{ kind: 'edit-table', ref: { connectionId: 'one', schema: 'main', table: 'invoices' } }]);
        expect(nameFields().map((field) => field.value)).toEqual(['number']);
        expect(applyButton('Apply').disabled).toBe(true);
    });

    test('shows the error instead of the old table when the load after an apply fails', async () => {
        await open('customers');
        await click(byText('button', 'Add column'));
        await click(applyButton('Apply'));

        recorded.onExecute((sql) => {
            recorded.respond('structure', () => {
                throw new Error('connection lost');
            });

            return [done(sql, 0)];
        });

        await click(byText('[role=dialog] button', 'Apply'));

        expect(document.body.textContent).toContain('connection lost');
        expect(nameFields()).toEqual([]);

        recorded.respond('structure', null);
        await click(byText('button', 'Try again'));
        expect(nameFields()).toHaveLength(2);
        expect(document.body.textContent).not.toContain('connection lost');
    });

    test('leaves the failure of one table behind when it moves to another', async () => {
        recorded.onExecute((sql) => [refused(sql, 'no such thing')]);
        await open('customers');
        await click(byText('button', 'Add column'));
        await click(applyButton('Apply'));
        await click(byText('[role=dialog] button', 'Apply'));
        expect(document.body.textContent).toContain('no such thing');

        await mounted.rerender(<TableDesigner connection={connection} schema="main" table="orders" />);
        expect(nameFields().map((field) => field.value)).toEqual(['id', 'customer_id', 'total']);
        expect(document.body.textContent).not.toContain('no such thing');
    });

    test('offers the columns of the referenced table in its own schema, and any table name works', async () => {
        recorded.respond('structure', ({ schema, table }) =>
            table === 'orders' ? tableOf(schema, table, 'id', ['auth.users', 'main.users', 'main.constructor']) : tableOf(schema, table, `${schema}_${table}`)
        );

        await open('orders');
        await click(byText('[role=tab]', /Foreign keys/));
        expect(referencedPicks()).toEqual(['auth_users', 'main_users', 'main_constructor']);
    });

    test('asks for the columns of each referenced table once, however the answers come in', async () => {
        const held = new Map(['a', 'b', 'c'].map((name) => [name, Promise.withResolvers<void>()] as const));
        const asked: string[] = [];

        recorded.respond('structure', ({ schema, table }) => tableOf(schema, table, `${table}_id`, table === 'orders' ? ['main.a', 'main.b', 'main.c'] : []));

        client = clientOver(async (request) => {
            if (request.method === 'structure') {
                const { table } = request.params;
                asked.push(table);
                await held.get(table)?.promise;
            }

            return recorded.transport(request);
        });

        await open('orders');

        for (const name of ['a', 'b', 'c']) {
            await perform(() => held.get(name)!.resolve());
        }

        await click(byText('[role=tab]', /Foreign keys/));
        expect(referencedPicks()).toEqual(['a_id', 'b_id', 'c_id']);
        expect(asked).toEqual(['orders', 'a', 'b', 'c']);
    });

    test('a new table needs a name and a column before Create opens, then creates it and opens it for editing', async () => {
        await open(undefined);

        expect(applyButton('Create table').disabled).toBe(true);
        expect(preview()).toContain('The table needs a name.');

        await type(find('input[placeholder=table_name]') as HTMLInputElement, 'invoices');
        await click(byText('button', 'Add column'));
        await type(nameFields()[0]!, 'id');
        expect(preview()).toContain('CREATE TABLE "invoices" (');
        expect(applyButton('Create table').disabled).toBe(false);

        await click(applyButton('Create table'));
        await click(byText('[role=dialog] button', 'Create table'));

        expect(recorded.executed()).toHaveLength(1);
        expect(recorded.executed()[0]).toContain('CREATE TABLE "invoices"');
        expect(changes).toEqual([{ connectionId: 'one', schema: 'main' }]);
        expect(actions).toEqual([{ kind: 'edit-table', ref: { connectionId: 'one', schema: 'main', table: 'invoices' } }]);
    });

    test('warns before a column is dropped', async () => {
        await open('customers');
        await click(findAll('button[aria-label="Remove column"]')[1]!);
        await click(applyButton('Apply'));

        expect(find('[role=dialog]').textContent).toContain('Removes a column and its data.');
    });

    test('cannot be edited on a read only connection', async () => {
        await open('customers', { ...connection.config, readOnly: true });

        expect(document.body.textContent).toContain('Read-only connection.');
        expect(byText('button', 'Add column')).toHaveProperty('disabled', true);
        expect(nameFields().every((field) => field.disabled)).toBe(true);
    });
});
