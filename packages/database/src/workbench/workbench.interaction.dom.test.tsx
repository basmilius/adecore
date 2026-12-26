import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Connection } from '../client/types.ts';
import type { Mounted } from '../testing/dom/harness.tsx';
import { MOD, byLabel, byText, clientOver, click, find, findAll, memoryStorage, mount, press, waitFor } from '../testing/dom/harness.tsx';
import { SHOP_PATH, shopDatabase } from '../testing/dom/shop.ts';
import { fakeDatabaseTransport } from '../testing/index.ts';
import { DatabaseWorkbench } from './DatabaseWorkbench.tsx';
import { emptyState, openDesigner, serializeState, STORAGE_KEY } from './tabs.ts';

const connections: Connection[] = [{ id: 'one', name: 'Shop', config: { engine: 'sqlite', path: SHOP_PATH } }];

describe('closing a designer tab of the workbench', () => {
    let client: ReturnType<typeof clientOver>;
    let mounted: Mounted;

    const open = async (table?: string): Promise<void> => {
        const storage = memoryStorage();
        storage.set(STORAGE_KEY, serializeState(openDesigner(emptyState, 'one', 'main', table)));
        mounted = await mount(<DatabaseWorkbench connections={connections} />, { client, storage });
        await waitFor(() => expect(byText('button', 'Add column')).toBeDefined());
    };

    beforeEach(() => {
        client = clientOver(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('asks first when the design has changes that are not applied', async () => {
        await open('customers');
        await click(byText('button', 'Add column'));
        await click(byLabel('Close tab'));

        expect(find('[role=dialog]').textContent).toContain('Close customers?');
        expect(findAll('[role=tab]').length).toBeGreaterThan(0);

        await click(byText('[role=dialog] button', 'Close tab'));
        await waitFor(() => expect(document.body.textContent).toContain('Nothing open'));
    });

    test('names a new table that has no name yet', async () => {
        await open();
        await click(byText('button', 'Add column'));
        await press(byText('button', 'Add column'), 'w', MOD);

        expect(find('[role=dialog]').textContent).toContain('Close the new table?');
    });

    test('closes a design without changes at once', async () => {
        await open('customers');
        await click(byText('button', 'Add column'));
        await click(byText('button', 'Revert'));
        await click(byLabel('Close tab'));

        expect(findAll('[role=dialog]')).toEqual([]);
        expect(document.body.textContent).toContain('Nothing open');
    });
});
