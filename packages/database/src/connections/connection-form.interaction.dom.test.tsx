import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { useState } from 'react';
import type { Connection } from '../client/types.ts';
import type { DockerContainer } from '../protocol/index.ts';
import type { Mounted } from '../testing/dom/harness.tsx';
import { byText, clientOver, click, find, findAll, mount, recordTransport, waitFor } from '../testing/dom/harness.tsx';
import { fakeDatabaseTransport } from '../testing/index.ts';
import { ConnectionForm, type ConnectionFormProps } from './ConnectionForm.tsx';

const containers: DockerContainer[] = [
    {
        id: 'a1',
        name: 'shop-db-1',
        image: 'mysql:8.4',
        engine: 'mysql',
        ports: [{ container: 3306, host: 33306 }],
        project: 'shop',
        service: 'db',
        suggested: { user: 'app', password: 'secret', database: 'shop' }
    },
    {
        id: 'b2',
        name: 'blog-mariadb',
        image: 'mariadb:11',
        engine: 'mysql',
        ports: [{ container: 3306, host: null }],
        project: null,
        service: null,
        suggested: { user: 'blog' }
    }
];

const initial: Connection = { id: 'one', name: 'Shop', config: { engine: 'mysql', host: 'db.test', user: '', tls: 'prefer' } };

function Controlled({ start, onValue, onBrowse }: { start: Connection; onValue(value: Connection): void; onBrowse?: ConnectionFormProps['onBrowse'] }) {
    const [value, setValue] = useState(start);

    return (
        <ConnectionForm
            value={value}
            onValueChange={(next) => {
                setValue(next);
                onValue(next);
            }}
            onBrowse={onBrowse}
        />
    );
}

describe('ConnectionForm in a DOM', () => {
    let values: Connection[];
    let mounted: Mounted;
    let client: ReturnType<typeof clientOver>;
    let discoveries: number;

    const open = async (start: Connection = initial): Promise<void> => {
        const recorded = recordTransport(fakeDatabaseTransport({ databases: {}, containers }));
        client = clientOver(recorded.transport);
        mounted = await mount(<Controlled start={start} onValue={(value) => values.push(value)} />, { client });
        discoveries = recorded.of('discover').length;
    };

    beforeEach(() => {
        values = [];
    });

    afterEach(async () => {
        await mounted.unmount();
        await client.dispose();
    });

    const latest = (): Connection => values.at(-1)!;

    test('lists the discovered containers in Docker mode and fills the empty fields from the one picked', async () => {
        await open();
        expect(discoveries).toBe(0);

        await click(byText('[role=radio]', 'Docker'));
        expect(latest().config).toMatchObject({ engine: 'mysql', tunnel: { kind: 'docker', container: '' } });
        await waitFor(() => expect(document.body.textContent).not.toContain('Looking for containers'));

        await click(find('button[aria-label=Container]'));
        const options = findAll('[role=option]');
        expect(options.map((option) => option.textContent)).toEqual([expect.stringContaining('shop-db-1'), expect.stringContaining('blog-mariadb')]);
        expect(options[0]!.textContent).toContain('mysql:8.4');
        expect(options[0]!.textContent).toContain('Published on port 33306');
        expect(options[1]!.textContent).toContain('Not published');

        await click(options[0]!);

        expect(latest().config).toMatchObject({
            engine: 'mysql',
            user: 'app',
            password: 'secret',
            database: 'shop',
            tunnel: { kind: 'docker', container: 'shop-db-1', port: 3306 }
        });
    });

    test('tells the dialog whether it picks a database file or an SSH key', async () => {
        const asked: string[] = [];
        const recorded = recordTransport(fakeDatabaseTransport({ databases: {} }));
        client = clientOver(recorded.transport);

        const onBrowse = (purpose: 'database' | 'identity'): Promise<string | null> => {
            asked.push(purpose);

            return Promise.resolve(purpose === 'database' ? '/data/shop.sqlite' : '/keys/id_ed25519');
        };

        const sqlite: Connection = { id: 'one', name: 'Shop', config: { engine: 'sqlite', path: '' } };
        mounted = await mount(<Controlled start={sqlite} onValue={(value) => values.push(value)} onBrowse={onBrowse} />, { client });

        await click(byText('button', 'Browse'));
        expect(asked).toEqual(['database']);
        await waitFor(() => expect(latest().config).toMatchObject({ path: '/data/shop.sqlite' }));
        await mounted.unmount();

        const viaSsh: Connection = {
            id: 'two',
            name: 'Remote',
            config: { engine: 'mysql', host: '127.0.0.1', user: 'root', tunnel: { kind: 'ssh', host: 'bastion', user: 'deploy' } }
        };

        mounted = await mount(<Controlled start={viaSsh} onValue={(value) => values.push(value)} onBrowse={onBrowse} />, { client });
        await click(byText('button', 'Browse'));
        expect(asked).toEqual(['database', 'identity']);
        await waitFor(() => expect(latest().config).toMatchObject({ tunnel: { identityFile: '/keys/id_ed25519' } }));
    });

    test('keeps what is already filled in when a container is picked', async () => {
        await open({ ...initial, config: { engine: 'mysql', host: 'db.test', user: 'me', password: 'mine', tls: 'prefer' } });
        await click(byText('[role=radio]', 'Docker'));
        await click(find('button[aria-label=Container]'));
        await click(findAll('[role=option]')[0]!);

        expect(latest().config).toMatchObject({ user: 'me', password: 'mine', database: 'shop' });
    });

    test('says so when no container looks like a database', async () => {
        const recorded = recordTransport(fakeDatabaseTransport({ databases: {} }));
        client = clientOver(recorded.transport);
        mounted = await mount(<Controlled start={initial} onValue={(value) => values.push(value)} />, { client });
        await click(byText('[role=radio]', 'Docker'));

        await waitFor(() => expect(document.body.textContent).toContain('No running database containers.'));
    });

    test('asks for the containers of the Docker context the connection names', async () => {
        const recorded = recordTransport(fakeDatabaseTransport({ databases: {}, containers }));
        client = clientOver(recorded.transport);
        const start: Connection = {
            ...initial,
            config: { engine: 'mysql', host: '', user: '', tunnel: { kind: 'docker', container: 'db', context: 'remote' } }
        };
        mounted = await mount(<Controlled start={start} onValue={(value) => values.push(value)} />, { client });
        expect(recorded.of('discover').map((request) => request.params)).toEqual([{ kind: 'docker', context: 'remote' }]);
    });

    test('calls a container that is not listed not running only once Docker answered', async () => {
        const recorded = recordTransport(fakeDatabaseTransport({ databases: {}, containers }));
        let answer = (): void => {};

        client = clientOver((request) =>
            request.method === 'discover' ? new Promise((resolve) => (answer = () => resolve(recorded.transport(request)))) : recorded.transport(request)
        );

        const start: Connection = { ...initial, config: { engine: 'mysql', host: '', user: '', tunnel: { kind: 'docker', container: 'db' } } };
        mounted = await mount(<Controlled start={start} onValue={(value) => values.push(value)} />, { client });
        await click(find('button[aria-label=Container]'));
        expect(findAll('[role=option]').map((option) => option.textContent)).toEqual(['db']);

        answer();
        await waitFor(() => expect(findAll('[role=option]')[0]!.textContent).toContain('Not running'));
    });

    test('keeps an edit made while the file dialog was open', async () => {
        const recorded = recordTransport(fakeDatabaseTransport({ databases: {} }));
        client = clientOver(recorded.transport);
        let choose: (path: string) => void = () => {};
        const start: Connection = { id: 'one', name: 'Shop', config: { engine: 'sqlite', path: '' } };

        mounted = await mount(
            <Controlled start={start} onValue={(value) => values.push(value)} onBrowse={() => new Promise((resolve) => (choose = resolve))} />,
            { client }
        );

        await click(byText('button', 'Browse'));
        await click(find('[aria-label="Read only"]'));
        choose('/data/shop.sqlite');
        await waitFor(() => expect(latest().config).toMatchObject({ path: '/data/shop.sqlite', readOnly: true }));
    });

    test('asks again for the containers when the refresh button is pressed', async () => {
        const recorded = recordTransport(fakeDatabaseTransport({ databases: {}, containers }));
        client = clientOver(recorded.transport);
        mounted = await mount(<Controlled start={initial} onValue={(value) => values.push(value)} />, { client });
        await click(byText('[role=radio]', 'Docker'));
        expect(recorded.of('discover')).toHaveLength(1);

        await click(find('button[aria-label="Refresh"]'));
        expect(recorded.of('discover')).toHaveLength(2);
    });
});
