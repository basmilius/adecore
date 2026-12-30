import { spawn } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
    adecoreEntries,
    consumersIn,
    dependenciesOf,
    LINK_TOOL,
    packagesIn,
    packageStatus,
    resolvedFolder,
    statusMode,
    type Dependency,
    type Package
} from './packages.ts';

export type RunCommand = (cwd: string, args: string[]) => Promise<void>;
export type LinkPackage = (path: string, target: string) => void;

export function runBun(cwd: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.versions.bun === undefined ? 'bun' : process.execPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';

        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
            stdout += chunk;
        });

        child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
            stderr += chunk;
        });

        child.on('error', reject);

        child.on('close', (code) => {
            if (code === 0) {
                resolve();
            } else {
                reject(new Error(`bun ${args.join(' ')} failed in ${cwd}\n${stderr || stdout}`));
            }
        });
    });
}

/* Remembers the manifests and the lockfile, and returns a check that none of them changed since. */
function snapshotManifests(root: string): () => void {
    const files = [join(root, 'bun.lock'), ...packagesIn(root).map((pkg) => join(pkg.folder, 'package.json'))];
    const contents = new Map(files.map((file) => [file, readFileSync(file)]));

    return () => {
        for (const [file, before] of contents) {
            if (!existsSync(file) || !before.equals(readFileSync(file))) {
                throw new Error(`The command changed ${file}. Review the file before continuing.`);
            }
        }
    };
}

function linkPlan(root: string, adecore: string): { consumers: Dependency[]; folders: Map<string, string> } {
    const consumers = consumersIn(root).filter((dependency) => dependency.name !== LINK_TOOL);
    const available = new Map<string, Package>(packagesIn(adecore).map((pkg) => [pkg.manifest.name, pkg]));
    const folders = new Map<string, string>();
    const pending = consumers.map((dependency) => dependency.name);

    if (consumers.length === 0) {
        throw new Error('No workspace depends on an ADE CORE package that can be linked.');
    }

    for (const name of pending) {
        if (folders.has(name)) {
            continue;
        }

        const pkg = available.get(name);

        if (!pkg) {
            throw new Error(`${name} is missing from ${adecore}. No links were changed.`);
        }

        folders.set(name, pkg.folder);

        for (const [dependency] of adecoreEntries(dependenciesOf(pkg.manifest, true))) {
            const local = available.get(dependency);

            if (!local || resolvedFolder(join(pkg.folder, 'node_modules', dependency)) !== realpathSync(local.folder)) {
                throw new Error(`${name} must resolve ${dependency} inside ${adecore}. Run bun install in ADE CORE first.`);
            }

            pending.push(dependency);
        }

        for (const dependency of Object.keys(pkg.manifest.dependencies ?? {})) {
            if (!resolvedFolder(join(pkg.folder, 'node_modules', dependency))) {
                throw new Error(`${name} cannot resolve ${dependency}. Run bun install in ADE CORE first.`);
            }
        }
    }

    for (const dependency of consumers) {
        if (!lstatSync(dependency.path, { throwIfNoEntry: false })?.isSymbolicLink()) {
            throw new Error(`${dependency.path} must be an installed package link. Run bun install in this repository first.`);
        }
    }

    const tool = packageStatus(root, adecore).find((pkg) => pkg.name === LINK_TOOL && pkg.mode !== 'npm');

    if (tool) {
        throw new Error(
            `${tool.workspace}: ${LINK_TOOL} is not installed from npm at ${tool.version}. No links were changed. Run bun install in this repository first.`
        );
    }

    return { consumers, folders };
}

export function replacePackageLink(path: string, target: string): void {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error(`${path} is no longer an installed package link.`);
    }

    unlinkSync(path);
    symlinkSync(relative(dirname(path), target), path);
}

/* Neither manifests nor the lockfile change, so Vite's optimizer may reuse the previous package locations. */
export function clearViteCaches(root: string): void {
    for (const pkg of packagesIn(root)) {
        rmSync(join(pkg.folder, 'node_modules', '.vite'), { recursive: true, force: true });
    }
}

export function linkLocalPackages(root: string, adecore: string, link: LinkPackage = replacePackageLink): void {
    const realRoot = realpathSync(root);
    const realAdecore = realpathSync(adecore);
    const { consumers, folders } = linkPlan(realRoot, realAdecore);
    const unchanged = snapshotManifests(realRoot);
    const sourceUnchanged = snapshotManifests(realAdecore);
    const aliases = consumers.map((dependency) => ({ path: dependency.path, target: readlinkSync(dependency.path) }));

    try {
        // `bun link` inside a consumer cannot resolve its `workspace:*` dependencies in Bun 1.4.2.
        for (const dependency of consumers) {
            link(dependency.path, folders.get(dependency.name)!);
        }

        unchanged();
        sourceUnchanged();

        for (const dependency of consumers) {
            const expected = folders.get(dependency.name)!;

            if (resolvedFolder(dependency.path) !== realpathSync(expected)) {
                throw new Error(`${dependency.path} does not resolve to ${expected}.`);
            }
        }

        if (statusMode(packageStatus(realRoot, realAdecore)) !== 'local') {
            throw new Error('The installed ADE CORE packages are mixed or missing.');
        }

        clearViteCaches(realRoot);
    } catch (error) {
        // A failed switch restores the previous aliases, including an already active local setup.
        for (const alias of aliases) {
            const current = lstatSync(alias.path, { throwIfNoEntry: false });

            if (current && !current.isSymbolicLink()) {
                continue;
            }

            if (current) {
                unlinkSync(alias.path);
            }

            // Without the type, Windows makes a file link when the target is gone, which Bun does not replace.
            symlinkSync(alias.target, alias.path, 'dir');
        }

        throw error;
    }
}

export async function restoreNpmPackages(root: string, adecore: string, run: RunCommand = runBun): Promise<void> {
    const realRoot = realpathSync(root);
    const unchanged = snapshotManifests(realRoot);

    // Bun install restores declared versions even while local package links are present.
    await run(realRoot, ['install', '--frozen-lockfile']);
    unchanged();

    if (statusMode(packageStatus(realRoot, adecore)) !== 'npm') {
        throw new Error('Some ADE CORE packages still resolve outside the npm install. Run adecore:status to inspect them.');
    }

    clearViteCaches(realRoot);
}
