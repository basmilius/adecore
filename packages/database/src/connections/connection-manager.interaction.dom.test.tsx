import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { useState } from 'react';
import type { Connection } from '../client/types.ts';
import type { Mounted } from '../testing/dom/harness.tsx';
import { byLabel, byText, clientOver, click, find, findAll, mount, perform, settle, waitFor } from '../testing/dom/harness.tsx';
import { SHOP_PATH, shopDatabase } from '../testing/dom/shop.ts';
import { fakeDatabaseTransport } from '../testing/index.ts';
import { ConnectionManager } from './ConnectionManager.tsx';

const shop: Connection = { id: 'shop', name: 'Shop', config: { engine: 'sqlite', path: SHOP_PATH } };
const gone: Connection = { id: 'gone', name: 'Gone', config: { engine: 'mysql', host: 'nowhere.test', user: 'root', tls: 'prefer' } };

function Controlled() {
    const [value, setValue] = useState<readonly Connection[]>([shop, gone]);

    return <ConnectionManager value={value} onValueChange={setValue} />;
}

function notices(): HTMLElement[] {
    return findAll('[role=status]');
}

function row(name: string): HTMLElement {
    return byText('nav button', new RegExp(`^${name}`));
}

describe('the answer of Test connection in a ConnectionManager', () => {
    let mounted: Mounted;
    let client: ReturnType<typeof clientOver>;

    beforeEach(async () => {
        client = clientOver(fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } }));
        mounted = await mount(<Controlled />, { client });
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('shows at the top of the detail, above the form, and stays in sight while it scrolls', async () => {
        await click(byText('button', 'Test connection'));
        await waitFor(() => expect(notices()).toHaveLength(1));
        const notice = notices()[0]!;
        expect(notice.textContent).toContain('Connected to SQLite');
        expect(notice.className).toContain('sticky top-0');
        expect(notice.parentElement!.firstElementChild).toBe(notice);
    });

    test('goes with its close button', async () => {
        await click(byText('button', 'Test connection'));
        await waitFor(() => expect(notices()).toHaveLength(1));
        await click(byLabel('Dismiss'));
        expect(notices()).toEqual([]);
    });

    test('says what went wrong for a connection that fails', async () => {
        await click(row('Gone'));
        await click(byText('button', 'Test connection'));
        await waitFor(() => expect(notices()).toHaveLength(1));
        expect(notices()[0]!.textContent).not.toContain('Connected');
        expect(notices()[0]!.querySelector('[aria-label=Dismiss]')).not.toBeNull();
    });

    test('is gone once another connection is picked, and does not come back with the first', async () => {
        await click(byText('button', 'Test connection'));
        await waitFor(() => expect(notices()).toHaveLength(1));
        await click(row('Gone'));
        expect(notices()).toEqual([]);
        await click(row('Shop'));
        expect(notices()).toEqual([]);
    });

    test('is never shown for a config that changed after the test', async () => {
        await click(byText('button', 'Test connection'));
        await waitFor(() => expect(notices()).toHaveLength(1));
        await click(byLabel('Read only'));
        expect(notices()).toEqual([]);
    });

    test('stays when a test of a connection no longer picked answers after it', async () => {
        await mounted.unmount();
        await client.dispose();
        const inner = fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } });
        let answer = (): void => {};

        client = clientOver((request) =>
            request.method === 'test' && request.params.connection.engine === 'mysql'
                ? new Promise((resolve) => (answer = () => resolve(inner(request))))
                : inner(request)
        );

        mounted = await mount(<Controlled />, { client });
        await click(row('Gone'));
        await click(byText('button', 'Test connection'));
        await click(row('Shop'));
        await click(byText('button', 'Test connection'));
        await waitFor(() => expect(notices()).toHaveLength(1));

        answer();
        await settle();
        expect(notices().map((notice) => notice.textContent)).toEqual([expect.stringContaining('Connected to SQLite')]);
    });
});

describe('ConnectionManager', () => {
    const added: Connection = { id: 'added', name: 'Added', config: { engine: 'sqlite', path: '' } };
    let mounted: Mounted;
    let client: ReturnType<typeof clientOver>;

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    test('keeps what the app added while the deleted connection was closing', async () => {
        const inner = fakeDatabaseTransport({ databases: { [SHOP_PATH]: shopDatabase } });
        let opened = (): void => {};

        client = clientOver((request) => (request.method === 'open' ? new Promise((resolve) => (opened = () => resolve(inner(request)))) : inner(request)));

        const handed: string[][] = [];

        const draw = (value: readonly Connection[]) => (
            <ConnectionManager value={value} onValueChange={(next) => handed.push(next.map((connection) => connection.id))} />
        );

        mounted = await mount(draw([shop, gone]), { client });
        const opening = client
            .session(shop)
            .schemas()
            .catch(() => undefined);

        await click(byText('button', /^Delete/));
        await click(byText('[role=dialog] button', 'Delete connection'));
        await mounted.rerender(draw([shop, gone, added]));
        expect(handed).toEqual([]);

        opened();
        await waitFor(() => expect(handed).toEqual([['gone', 'added']]));
        await opening;
    });

    test('starts the form of another connection without the errors of the last', async () => {
        client = clientOver(fakeDatabaseTransport({ databases: {} }));
        const draft: Connection = { id: 'draft', name: 'Draft', config: { engine: 'sqlite', path: '' } };
        mounted = await mount(<ConnectionManager value={[draft, added]} onValueChange={() => {}} />, { client });
        const path = find('input[placeholder="/path/to/database.sqlite"]');

        await perform(() => {
            path.focus();
            path.blur();
        });

        expect(document.body.textContent).toContain('Enter the file path.');
        await click(row('Added'));
        expect(document.body.textContent).not.toContain('Enter the file path.');
    });
});
