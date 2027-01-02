import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { link, linkFixture, write, type LinkFixture } from '../testing/link-fixture.ts';
import { peerVersionDrift } from './advice.ts';
import { packageStatus, statusMode } from './packages.ts';
import { linkLocalPackages, replacePackageLink, restoreNpmPackages } from './switch.ts';

let fixture: LinkFixture;

beforeEach(() => {
    fixture = linkFixture();
});

afterEach(() => {
    rmSync(fixture.folder, { recursive: true, force: true });
});

function modeOf(): string {
    return statusMode(packageStatus(fixture.app, fixture.adecore));
}

describe('linkLocalPackages', () => {
    test('points every consumer at the checkout and leaves the tool that links on npm', () => {
        const tool = realpathSync(fixture.linkOf('.', 'dev'));

        linkLocalPackages(fixture.app, fixture.adecore);

        expect(realpathSync(fixture.linkOf('apps/client', 'editor'))).toBe(join(fixture.adecore, 'packages/editor'));
        expect(realpathSync(fixture.linkOf('apps/server', 'editor-core'))).toBe(join(fixture.adecore, 'packages/editor-core'));
        expect(realpathSync(fixture.linkOf('.', 'dev'))).toBe(tool);
        expect(modeOf()).toBe('local');
    });

    test('clears the Vite cache of every workspace, which holds the previous locations', () => {
        const caches = [join(fixture.app, 'node_modules/.vite'), join(fixture.app, 'apps/client/node_modules/.vite')];
        caches.forEach((cache) => write(join(cache, 'deps.json'), '{}'));

        linkLocalPackages(fixture.app, fixture.adecore);

        expect(caches.filter(existsSync)).toEqual([]);
    });

    test('puts the previous links back when one cannot be made', () => {
        const failing = (path: string, target: string): void => {
            if (path.includes('server')) {
                throw new Error('No permission');
            }

            replacePackageLink(path, target);
        };

        expect(() => linkLocalPackages(fixture.app, fixture.adecore, failing)).toThrow('No permission');
        expect(modeOf()).toBe('npm');
    });

    test('finishes a link that stopped halfway', () => {
        replacePackageLink(fixture.linkOf('apps/client', 'editor'), join(fixture.adecore, 'packages/editor'));
        expect(modeOf()).toBe('mixed');

        linkLocalPackages(fixture.app, fixture.adecore);

        expect(modeOf()).toBe('local');
    });

    test('refuses a checkout whose package resolves a dependency elsewhere, before it changes a link', () => {
        const dependency = join(fixture.adecore, 'packages/editor/node_modules/@adecore/editor-core');
        unlinkSync(dependency);
        link(dependency, realpathSync(fixture.linkOf('apps/server', 'editor-core')));

        expect(() => linkLocalPackages(fixture.app, fixture.adecore)).toThrow('@adecore/editor must resolve @adecore/editor-core inside');
        expect(modeOf()).toBe('npm');
    });

    test('refuses a missing link, which only an install can bring back', () => {
        unlinkSync(fixture.linkOf('apps/client', 'editor'));

        expect(() => linkLocalPackages(fixture.app, fixture.adecore)).toThrow('must be an installed package link. Run bun install');
        expect(modeOf()).toBe('mixed');
    });
});

describe.each<[string, () => void]>([
    ['missing', () => unlinkSync(fixture.linkOf('.', 'dev'))],
    ['on another version', () => write(join(realpathSync(fixture.linkOf('.', 'dev')), 'package.json'), { name: '@adecore/dev', version: '0.9.0' })],
    ['linked by hand', () => replacePackageLink(fixture.linkOf('.', 'dev'), join(fixture.adecore, 'packages/dev'))]
])('a tool that is %s', (_state, change) => {
    test('makes a linked app a mix', () => {
        linkLocalPackages(fixture.app, fixture.adecore);
        change();

        expect(modeOf()).toBe('mixed');
    });

    test('stops a link before it changes anything', () => {
        change();

        expect(() => linkLocalPackages(fixture.app, fixture.adecore)).toThrow('.: @adecore/dev is not installed from npm at 1.0.0');
        expect(packageStatus(fixture.app, fixture.adecore).filter((pkg) => pkg.mode === 'local' && pkg.name !== '@adecore/dev')).toEqual([]);
    });
});

describe('restoreNpmPackages', () => {
    test('fails when a package still comes from the checkout after the install', async () => {
        linkLocalPackages(fixture.app, fixture.adecore);
        const commands: string[][] = [];

        const install = async (_cwd: string, args: string[]): Promise<void> => {
            commands.push(args);
        };

        await expect(restoreNpmPackages(fixture.app, fixture.adecore, install)).rejects.toThrow('still resolve outside the npm install');
        expect(commands).toEqual([['install', '--frozen-lockfile']]);
    });

    test('fails when the tool itself is on another version after the install', async () => {
        const install = async (): Promise<void> =>
            write(join(realpathSync(fixture.linkOf('.', 'dev')), 'package.json'), { name: '@adecore/dev', version: '0.9.0' });

        await expect(restoreNpmPackages(fixture.app, fixture.adecore, install)).rejects.toThrow('still resolve outside the npm install');
    });

    test('fails when the install changed the lockfile', async () => {
        const install = async (cwd: string): Promise<void> => write(join(cwd, 'bun.lock'), 'changed');

        await expect(restoreNpmPackages(fixture.app, fixture.adecore, install)).rejects.toThrow('The command changed');
    });
});

test('peerVersionDrift names peers and shared dependencies on another version, also behind a linked package', () => {
    const editor = join(fixture.adecore, 'packages/editor');
    const core = join(fixture.adecore, 'packages/editor-core');

    write(join(editor, 'package.json'), {
        name: '@adecore/editor',
        peerDependencies: { react: '^19.0.0', electron: '^44.0.0', missing: '*' },
        dependencies: { '@adecore/editor-core': 'workspace:*', clsx: '^2.0.0' }
    });
    write(join(core, 'package.json'), { name: '@adecore/editor-core', dependencies: { zod: '^4.0.0' } });

    for (const [folder, name, local, installed] of [
        [editor, 'react', '19.3.0', '19.2.0'],
        [editor, 'electron', '44.5.1', '44.4.4'],
        [editor, 'clsx', '2.1.1', '2.0.0'],
        [core, 'zod', '4.6.5', '4.6.4']
    ]) {
        write(join(folder, 'node_modules', name, 'package.json'), { name, version: local });
        write(join(fixture.app, 'node_modules', name, 'package.json'), { name, version: installed });
    }

    expect(peerVersionDrift(fixture.app, fixture.adecore)).toEqual([]);
    linkLocalPackages(fixture.app, fixture.adecore);

    const advice = 'Align versions if this affects the consumer.';
    expect(peerVersionDrift(fixture.app, fixture.adecore)).toEqual([
        `apps/client: react is 19.2.0 in this repository and 19.3.0 in ADE CORE via @adecore/editor. ${advice}`,
        `apps/client: electron is 44.4.4 in this repository and 44.5.1 in ADE CORE via @adecore/editor (types; runtime is external). ${advice}`,
        `apps/client: zod is 4.6.4 in this repository and 4.6.5 in ADE CORE via @adecore/editor-core. ${advice}`,
        `apps/server: zod is 4.6.4 in this repository and 4.6.5 in ADE CORE via @adecore/editor-core. ${advice}`
    ]);
});

test('peerVersionDrift says it once when several linked packages declare the same peer', () => {
    const packages = ['editor', 'editor-core'].map((name) => join(fixture.adecore, 'packages', name));
    write(join(packages[0], 'package.json'), {
        name: '@adecore/editor',
        dependencies: { '@adecore/editor-core': 'workspace:*' },
        peerDependencies: { react: '^19.0.0' }
    });
    write(join(packages[1], 'package.json'), { name: '@adecore/editor-core', peerDependencies: { react: '^19.0.0' } });
    packages.forEach((folder) => write(join(folder, 'node_modules/react/package.json'), { name: 'react', version: '19.3.0' }));
    write(join(fixture.app, 'node_modules/react/package.json'), { name: 'react', version: '19.2.0' });
    linkLocalPackages(fixture.app, fixture.adecore);

    expect(peerVersionDrift(fixture.app, fixture.adecore).map((warning) => warning.split(' in this')[0])).toEqual([
        'apps/client: react is 19.2.0',
        'apps/server: react is 19.2.0'
    ]);
});

test('packageStatus tells a missing package and one linked elsewhere from an npm install', () => {
    const client = fixture.linkOf('apps/client', 'editor');
    const server = fixture.linkOf('apps/server', 'editor-core');
    unlinkSync(client);
    unlinkSync(server);
    symlinkSync(fixture.folder, server);

    expect(packageStatus(fixture.app, fixture.adecore).map(({ workspace, mode }) => ({ workspace, mode }))).toEqual([
        { workspace: '.', mode: 'npm' },
        { workspace: 'apps/client', mode: 'missing' },
        { workspace: 'apps/server', mode: 'other' }
    ]);
});
