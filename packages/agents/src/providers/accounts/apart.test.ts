import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentKind, ProviderInfo } from '@adecore/agent-contracts';
import { createAntigravityProvider } from '../acp-vendors.ts';
import type { ChatProvider } from '../provider.ts';
import type { Env } from './accounts.ts';
import { ProviderAccountsService } from './service.ts';

const NO_SSH = '127.0.0.1 0 127.0.0.1 0';

describe('Antigravity accounts kept apart', () => {
    let dir: string;
    let env: Env;
    let installs: string[];
    let services: ProviderAccountsService[];

    const make = async (provider: ChatProvider): Promise<ProviderAccountsService> => {
        const signedIn: ChatProvider = { ...provider, askAccount: async () => ({ signedIn: true, email: null, plan: null, organization: null }) };

        const service = new ProviderAccountsService({
            home: join(dir, 'host'),
            providers: {
                list: async () => [{ kind: 'antigravity', installed: true } as ProviderInfo],
                get: () => signedIn,
                kinds: (): AgentKind[] => ['antigravity']
            },
            env,
            install: async (kind, folder) => {
                installs.push(`${kind} ${folder}`);
            },
            secrets: null
        });

        await service.load();
        services.push(service);

        return service;
    };

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'adecore-apart-'));
        env = { HOME: join(dir, 'person'), USERPROFILE: join(dir, 'person') };
        installs = [];
        services = [];
        await mkdir(join(dir, 'person', '.gemini', 'config', 'skills'), { recursive: true });
        await mkdir(join(dir, 'person', '.gemini', 'config', 'rules'), { recursive: true });
        await writeFile(join(dir, 'person', '.gemini', 'GEMINI.md'), '# mine');
    });

    afterEach(async () => {
        // A save starts a check in the background that writes in the folder, and Windows refuses to remove a file it holds. A refresh runs after every check already queued.
        await Promise.all(services.map((service) => service.refresh()));
        await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    });

    test('every account starts in a folder of its own with SSH_CONNECTION, the default one included', async () => {
        const defaultHome = join(dir, 'host', 'accounts', 'antigravity');
        const service = await make(createAntigravityProvider({ defaultHome }));
        const { id: work } = await service.create({ kind: 'antigravity', label: 'Work' });

        expect(service.envFor('antigravity', undefined, env)).toMatchObject({ GEMINI_HOME: defaultHome, SSH_CONNECTION: NO_SSH });
        expect(service.envFor('antigravity', work, env)).toMatchObject({ GEMINI_HOME: join(dir, 'host', 'accounts', work), SSH_CONNECTION: NO_SSH });
        expect(service.envFor('antigravity', work, { ...env, SSH_CONNECTION: '10.0.0.2 51000 10.0.0.1 22' }).SSH_CONNECTION).toBe('10.0.0.2 51000 10.0.0.1 22');
    });

    test("a check gives the default account's folder the hooks and the person's skills and rules", async () => {
        const defaultHome = join(dir, 'host', 'accounts', 'antigravity');
        const service = await make(createAntigravityProvider({ defaultHome }));

        await service.refresh();

        expect(installs).toEqual([`antigravity ${defaultHome}`]);
        expect(await readlink(join(defaultHome, 'config', 'skills'))).toBe(join(dir, 'person', '.gemini', 'config', 'skills'));
        expect(await readlink(join(defaultHome, 'config', 'rules'))).toBe(join(dir, 'person', '.gemini', 'config', 'rules'));

        if (process.platform === 'win32') {
            expect(await readFile(join(defaultHome, 'GEMINI.md'), 'utf8')).toBe('# mine');
        } else {
            expect(await readlink(join(defaultHome, 'GEMINI.md'))).toBe(join(dir, 'person', '.gemini', 'GEMINI.md'));
        }
    });

    test("without a default home the default account stays in the CLI's own folder, on its keyring", async () => {
        const service = await make(createAntigravityProvider());

        expect(service.envFor('antigravity', undefined, env)).toEqual(env);
    });
});
