import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

export function temporaryFolder(): string {
    return realpathSync(mkdtempSync(join(tmpdir(), 'adecore-dev-')));
}

export function write(path: string, content: string | object): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
}

export function link(path: string, target: string): void {
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(relative(dirname(path), target), path, 'dir');
}

export interface LinkFixture {
    readonly folder: string;
    readonly app: string;
    readonly adecore: string;

    /** The link in a workspace of the app to an ADE CORE package. */
    linkOf(workspace: string, name: string): string;
}

/*
 * An app with a client on `editor` and a server on `editor-core`, laid out as an isolated install does, and a
 * checkout of ADE CORE beside it. The root of the app depends on the tool itself.
 */
export function linkFixture(): LinkFixture {
    const folder = temporaryFolder();
    const app = join(folder, 'app');
    const adecore = join(folder, 'adecore');

    const install = (workspace: string, name: string): void => {
        const stored = join(app, 'node_modules/.bun', name, 'node_modules/@adecore', name);

        write(join(stored, 'package.json'), { name: `@adecore/${name}`, version: '1.0.0' });
        link(join(app, workspace, 'node_modules/@adecore', name), stored);
    };

    write(join(app, 'package.json'), {
        name: 'app',
        workspaces: { packages: ['apps/*'], catalog: { '@adecore/dev': '1.0.0', '@adecore/editor': '1.0.0', '@adecore/editor-core': '1.0.0' } },
        devDependencies: { '@adecore/dev': 'catalog:' }
    });
    write(join(app, 'bun.lock'), '');
    write(join(app, 'apps/client/package.json'), { name: 'client', dependencies: { '@adecore/editor': 'catalog:' } });
    write(join(app, 'apps/server/package.json'), { name: 'server', dependencies: { '@adecore/editor-core': 'catalog:' } });
    install('.', 'dev');
    install('apps/client', 'editor');
    install('apps/server', 'editor-core');

    write(join(adecore, 'package.json'), { name: 'adecore', workspaces: ['packages/*'] });
    write(join(adecore, 'bun.lock'), '');
    write(join(adecore, 'packages/dev/package.json'), { name: '@adecore/dev' });
    write(join(adecore, 'packages/editor-core/package.json'), { name: '@adecore/editor-core' });
    write(join(adecore, 'packages/editor/package.json'), { name: '@adecore/editor', dependencies: { '@adecore/editor-core': 'workspace:*' } });
    link(join(adecore, 'packages/editor/node_modules/@adecore/editor-core'), join(adecore, 'packages/editor-core'));

    return { folder, app, adecore, linkOf: (workspace, name) => join(app, workspace, 'node_modules/@adecore', name) };
}
