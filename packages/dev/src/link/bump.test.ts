import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { clientManifest, imageManifest, rootManifest, serverManifest } from '../testing/catalog-manifests.ts';
import { temporaryFolder, write } from '../testing/link-fixture.ts';
import { bumpPackages } from './bump.ts';
import type { Registry } from './registry.ts';
import type { RunCommand } from './switch.ts';

describe('bumpPackages', () => {
    let fixture: string;
    let root: string;
    let adecore: string;

    function installed(workspace: string, name: string, version: string): void {
        write(join(root, workspace, 'node_modules', name, 'package.json'), JSON.stringify({ name, version }));
    }

    function installAll(version: string): void {
        installed('apps/client', '@adecore/ui', version);
        installed('apps/client', '@adecore/terminal', version);
        installed('apps/client', '@adecore/agents', version);
        installed('apps/server', '@adecore/agents', version);
    }

    function install(version: string, lockVersion = version): RunCommand {
        return async (cwd, args) => {
            expect(cwd).toBe(root);
            expect(args).toEqual(['install']);
            installAll(version);
            write(join(root, 'bun.lock'), `"@adecore/ui": ["@adecore/ui@${version}"],\n"@adecore/plan": ["@adecore/plan@${lockVersion}"],\n`);
        };
    }

    function files(): string[] {
        return ['package.json', 'apps/server/image/package.json', 'apps/client/package.json', 'apps/server/package.json', 'bun.lock'].map((file) =>
            readFileSync(join(root, file), 'utf8')
        );
    }

    function bump(version: string, run: RunCommand, registry = published): Promise<void> {
        return bumpPackages({ root, adecore, version, catalogCopies: ['apps/server/image/package.json'], run, registry });
    }

    const published: Registry = {
        has: async () => true,
        pause: async () => {}
    };

    beforeEach(() => {
        fixture = temporaryFolder();
        root = join(fixture, 'app');
        adecore = join(fixture, 'adecore');
        write(join(root, 'package.json'), rootManifest);
        write(join(root, 'apps/server/image/package.json'), imageManifest);
        write(join(root, 'apps/client/package.json'), clientManifest);
        write(join(root, 'apps/server/package.json'), serverManifest);
        write(join(root, 'bun.lock'), '"@adecore/ui": ["@adecore/ui@0.23.1"],\n');
        installAll('0.23.1');
        write(join(adecore, 'packages/ui/package.json'), JSON.stringify({ name: '@adecore/ui', version: '0.24.0' }));
    });

    afterEach(() => {
        rmSync(fixture, { recursive: true, force: true });
    });

    test('moves the catalog of the root and the image, installs once and ends on npm', async () => {
        await bump('0.24.0', install('0.24.0'));

        const [main, docker, client, server] = files();

        expect(main).toBe(rootManifest.replaceAll('0.23.1', '0.24.0'));
        expect(docker).toBe(imageManifest.replaceAll('0.23.1', '0.24.0'));
        expect(client).toBe(clientManifest);
        expect(server).toBe(serverManifest);
    });

    test('waits for the release before it changes a file or installs', async () => {
        const before = files();
        const asked: string[] = [];
        let installs = 0;

        await expect(
            bump(
                '0.24.0',
                async () => {
                    installs++;
                },
                {
                    has: async (name, version) => {
                        asked.push(`${name}@${version}`);

                        return name !== '@adecore/terminal';
                    },
                    pause: async () => {}
                }
            )
        ).rejects.toThrow('@adecore/terminal is not on npm at 0.24.0');

        expect(asked).toContain('@adecore/ui@0.24.0');
        expect(installs).toBe(0);
        expect(files()).toEqual(before);
    });

    test('refuses a workspace that pins an ADE CORE package itself', async () => {
        write(join(root, 'apps/server/package.json'), serverManifest.replace('"@adecore/agents": "catalog:"', '"@adecore/agents": "0.23.1"'));
        const before = files();

        await expect(bump('0.24.0', install('0.24.0'))).rejects.toThrow(
            'apps/server/package.json: @adecore/agents in dependencies is "0.23.1", not "catalog:"'
        );
        expect(files()).toEqual(before);
    });

    test('refuses an image catalog that lists other packages than the root', async () => {
        write(join(root, 'apps/server/image/package.json'), imageManifest.replace('"@adecore/terminal": "0.23.1",', ''));
        const before = files();

        await expect(bump('0.24.0', install('0.24.0'))).rejects.toThrow('does not list the same packages');
        expect(files()).toEqual(before);
    });

    test('refuses a linked checkout before changing a file', async () => {
        const link = join(root, 'apps/client/node_modules/@adecore/ui');
        rmSync(link, { recursive: true });
        symlinkSync(join(adecore, 'packages/ui'), link);
        const before = files();
        let installs = 0;

        await expect(
            bump('0.24.0', async () => {
                installs++;
            })
        ).rejects.toThrow('apps/client: @adecore/ui is linked to');

        expect(installs).toBe(0);
        expect(files()).toEqual(before);
    });

    test('fails when the tool itself stays on the previous version', async () => {
        const tool = '"@adecore/dev": "0.23.1"';
        write(join(root, 'package.json'), rootManifest.replace('"catalog": {', `"catalog": {\n            ${tool},`));
        write(join(root, 'apps/server/image/package.json'), imageManifest.replace('"catalog": {', `"catalog": {\n            ${tool},`));
        write(
            join(root, 'apps/client/package.json'),
            clientManifest.replace('"devDependencies": {', '"devDependencies": {\n        "@adecore/dev": "catalog:",')
        );
        installed('apps/client', '@adecore/dev', '0.23.1');

        await expect(bump('0.24.0', install('0.24.0'))).rejects.toThrow('do not resolve to the npm install of 0.24.0');
    });

    test('refuses a version that is not exact', async () => {
        await expect(bump('^0.24.0', install('0.24.0'))).rejects.toThrow('^0.24.0 is not an exact version');
    });

    test('puts the manifests and lockfile back when the install fails', async () => {
        const before = files();

        await expect(
            bump('9.9.9', async () => {
                throw new Error('No version matching "9.9.9"');
            })
        ).rejects.toThrow('No version matching');

        expect(files()).toEqual(before);
    });

    test('fails when the lockfile keeps an ADE CORE package on another version', async () => {
        await expect(bump('0.24.0', install('0.24.0', '0.23.1'))).rejects.toThrow('bun.lock: @adecore/plan@0.23.1');
    });

    test('fails when an installed package is not the catalog version', async () => {
        const run = install('0.24.0');

        await expect(
            bump('0.24.0', async (cwd, args) => {
                await run(cwd, args);
                installed('apps/server', '@adecore/agents', '0.23.1');
            })
        ).rejects.toThrow('do not resolve to the npm install of 0.24.0');
    });
});
