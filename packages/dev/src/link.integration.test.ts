import { afterEach, beforeEach, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { link, temporaryFolder, write } from './testing/link-fixture.ts';

/*
 * The command as an app runs it, with a real install from local tarballs. `HOME`, Bun's install folder and its
 * cache all sit in the temporary folder, so nothing reaches the links, the cache or the projects of this machine.
 */
const TOOL = fileURLToPath(new URL('..', import.meta.url));

let folder: string;
let app: string;
let adecore: string;

interface Result {
    readonly code: number | null;
    readonly output: string;
}

function bun(cwd: string, ...args: string[]): Promise<Result> {
    const env = {
        ...process.env,
        HOME: folder,
        USERPROFILE: folder,
        ADECORE_PATH: adecore,
        BUN_INSTALL: join(folder, 'bun'),
        BUN_INSTALL_CACHE_DIR: join(folder, 'cache')
    };

    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';

        for (const stream of [child.stdout, child.stderr]) {
            stream.setEncoding('utf8').on('data', (chunk: string) => {
                output += chunk;
            });
        }

        child.on('error', reject);
        child.on('close', (code) => resolve({ code, output }));
    });
}

async function done(result: Promise<Result>): Promise<string> {
    const { code, output } = await result;
    expect(code, output).toBe(0);

    return output;
}

async function pack(source: string, name: string): Promise<string> {
    const tarball = join(folder, `${name}.tgz`);
    await done(bun(source, 'pm', 'pack', '--ignore-scripts', '--quiet', '--filename', tarball));

    return `file:${tarball}`;
}

/* The scripts an app writes down, as the documentation gives them. */
const run = (script: string, ...args: string[]): Promise<Result> => bun(app, 'run', `adecore:${script}`, ...args);

/* What the client gets from `editor`, which hands on a value of `editor-core`. */
const imported = async (): Promise<string> => (await done(bun(join(app, 'apps/client'), '--print', '(await import("@adecore/editor")).value'))).trim();

beforeEach(async () => {
    folder = temporaryFolder();
    app = join(folder, 'app');
    adecore = join(folder, 'adecore');

    const core = join(adecore, 'packages/editor-core');
    const editor = join(adecore, 'packages/editor');
    const coreManifest = { name: '@adecore/editor-core', version: '1.0.0', type: 'module', exports: './index.ts' };
    const editorManifest = { ...coreManifest, name: '@adecore/editor' };

    write(join(core, 'package.json'), coreManifest);
    write(join(core, 'index.ts'), "export const value = 'from npm';");
    const coreTarball = await pack(core, 'editor-core');
    write(join(editor, 'package.json'), { ...editorManifest, dependencies: { '@adecore/editor-core': coreTarball } });
    write(join(editor, 'index.ts'), "export { value } from '@adecore/editor-core';");
    const editorTarball = await pack(editor, 'editor');

    write(join(adecore, 'package.json'), { name: 'adecore', private: true, workspaces: ['packages/*'] });
    write(join(editor, 'package.json'), { ...editorManifest, dependencies: { '@adecore/editor-core': 'workspace:*' } });
    write(join(core, 'index.ts'), "export const value = 'from the checkout';");
    await done(bun(adecore, 'install', '--offline'));

    const command = 'bun --conditions=source scripts/adecore.ts';
    const { version } = JSON.parse(readFileSync(join(TOOL, 'package.json'), 'utf8')) as { version: string };

    write(join(app, 'package.json'), {
        name: 'app',
        private: true,
        workspaces: ['apps/*'],
        scripts: {
            'adecore:link': `${command} link`,
            'adecore:npm': `${command} npm`,
            'adecore:status': `${command} status`
        },
        // An exact version, as from a catalog, which an install without a registry takes from the tarball.
        overrides: { '@adecore/dev': await pack(TOOL, 'dev') },
        devDependencies: { '@adecore/dev': version }
    });
    write(join(app, 'bunfig.toml'), '[install]\nlinker = "isolated"\n');
    write(
        join(app, 'scripts/adecore.ts'),
        "import { resolve } from 'node:path';\nimport { runLinkCommand } from '@adecore/dev/link';\n\nawait runLinkCommand({ root: resolve(import.meta.dirname, '..') });\n"
    );
    write(join(app, 'apps/client/package.json'), {
        name: 'client',
        dependencies: { '@adecore/editor': editorTarball },
        devDependencies: { '@adecore/dev': version }
    });
    write(join(app, 'apps/server/package.json'), { name: 'server', dependencies: { '@adecore/editor-core': coreTarball } });
    await done(bun(app, 'install', '--offline'));
});

afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
});

test('links the checkout, reads its edits, and goes back to npm without the checkout', async () => {
    const files = ['package.json', 'bun.lock', 'apps/client/package.json', 'apps/server/package.json'].map((file) => join(app, file));
    const before = files.map((file) => readFileSync(file, 'utf8'));
    const tool = realpathSync(join(app, 'node_modules/@adecore/dev'));
    expect(await imported()).toBe('from npm');

    expect(await done(run('link'))).toContain('ADE CORE: local\n');
    expect(await imported()).toBe('from the checkout');
    write(join(adecore, 'packages/editor-core/index.ts'), "export const value = 'edited';");
    expect(await imported()).toBe('edited');
    expect(realpathSync(join(app, 'node_modules/@adecore/dev'))).toBe(tool);
    expect((await run('status', '--brief', '--npm')).code).toBe(1);

    renameSync(adecore, `${adecore}-moved`);
    expect(await done(run('npm'))).toContain('ADE CORE: npm\n');
    expect(await imported()).toBe('from npm');
    expect(files.map((file) => readFileSync(file, 'utf8'))).toEqual(before);
});

test('names a mix with a failing exit code, and both link and npm take it further', async () => {
    const client = join(app, 'apps/client/node_modules/@adecore/editor');

    const mix = (): void => {
        unlinkSync(client);
        link(client, join(adecore, 'packages/editor'));
    };

    mix();
    const mixed = await run('status', '--brief');
    expect(mixed.code).toBe(1);
    expect(mixed.output).toContain('ADE CORE: mixed (4 consumers');
    expect(await done(run('link'))).toContain('ADE CORE: local\n');

    await done(run('npm'));
    mix();
    expect(await done(run('npm'))).toContain('ADE CORE: npm\n');
});

test.each(['a package link that points nowhere', 'a package link that is gone'])('adecore:npm repairs %s', async (state) => {
    const client = join(app, 'apps/client/node_modules/@adecore/editor');
    unlinkSync(client);

    if (state.endsWith('nowhere')) {
        link(client, join(folder, 'nowhere'));
    }

    expect(await done(run('npm'))).toContain('ADE CORE: npm\n');
    expect(await imported()).toBe('from npm');
});

test.each(['missing', 'on another version', 'linked by hand'])('adecore:npm repairs a linked app with a tool that is %s in one workspace', async (state) => {
    const tool = join(app, 'apps/client/node_modules/@adecore/dev');
    await done(run('link'));
    unlinkSync(tool);

    if (state === 'on another version') {
        const stale = join(app, 'node_modules/.bun/stale/node_modules/@adecore/dev');
        write(join(stale, 'package.json'), { name: '@adecore/dev', version: '0.0.1' });
        link(tool, stale);
    } else if (state === 'linked by hand') {
        write(join(adecore, 'packages/dev/package.json'), { name: '@adecore/dev', version: '1.0.0' });
        link(tool, join(adecore, 'packages/dev'));
    }

    const status = await run('status', '--brief');
    expect(status.code).toBe(1);
    expect(status.output).toContain('ADE CORE: mixed');

    const refused = await run('link');
    expect(refused.code).toBe(1);
    expect(refused.output).toContain('apps/client: @adecore/dev is not installed from npm');

    expect(await done(run('npm'))).toContain('ADE CORE: npm\n');
    expect(await done(run('link'))).toContain('ADE CORE: local\n');
});

test.each(['a tool link that points nowhere', 'a tool that is gone', 'no node_modules'])(
    'one frozen install brings the command back after %s',
    async (state) => {
        const tool = join(app, 'node_modules/@adecore/dev');

        if (state.startsWith('a tool')) {
            const installed = realpathSync(tool);
            unlinkSync(tool);

            if (state.endsWith('gone')) {
                rmSync(installed, { recursive: true });
            }
        } else {
            rmSync(join(app, 'node_modules'), { recursive: true });
            rmSync(join(app, 'apps/client/node_modules'), { recursive: true });
        }

        if (state.endsWith('nowhere')) {
            link(tool, join(folder, 'nowhere'));
        }

        await done(bun(app, 'install', '--frozen-lockfile'));
        expect(await done(run('npm'))).toContain('ADE CORE: npm\n');
        expect(existsSync(join(tool, 'package.json'))).toBe(true);
        expect(await imported()).toBe('from npm');
    }
);

test('refuses to restore when a manifest asks for something the lockfile does not have', async () => {
    const lock = readFileSync(join(app, 'bun.lock'), 'utf8');
    write(join(folder, 'extra/package.json'), { name: 'extra', version: '1.0.0' });
    write(join(app, 'apps/server/package.json'), { name: 'server', dependencies: { extra: await pack(join(folder, 'extra'), 'extra') } });

    const { code, output } = await run('npm');

    expect(code).toBe(1);
    expect(output).toContain('lockfile');
    expect(readFileSync(join(app, 'bun.lock'), 'utf8')).toBe(lock);
});
