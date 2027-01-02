import { existsSync, globSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
export const CATALOG_REFERENCE = 'catalog:';

/* Never linked: unfinished or unbuilt work would break the command that takes the app back to npm. */
export const LINK_TOOL = '@adecore/dev';

export interface Manifest {
    readonly name: string;
    readonly version?: string;
    readonly workspaces?: string[] | { packages?: string[]; catalog?: Record<string, string> };
    readonly dependencies?: Record<string, string>;
    readonly devDependencies?: Record<string, string>;
    readonly optionalDependencies?: Record<string, string>;
    readonly peerDependencies?: Record<string, string>;
}

export interface Package {
    readonly folder: string;
    readonly manifest: Manifest;
}

export interface Dependency {
    readonly consumer: Package;
    readonly name: string;
    readonly version: string;

    /** The link the install put in the consumer's `node_modules`. */
    readonly path: string;
}

export interface PackageStatus {
    readonly workspace: string;
    readonly name: string;
    readonly version: string;
    readonly target: string | null;
    readonly mode: 'npm' | 'local' | 'other' | 'missing';
}

export type StatusMode = 'npm' | 'local' | 'mixed';

export function adecorePath(root: string): string {
    return resolve(root, process.env.ADECORE_PATH ?? '../adecore');
}

export function readPackage(folder: string): Package {
    return { folder, manifest: JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as Manifest };
}

export function packagesIn(root: string): Package[] {
    const main = readPackage(root);
    const workspaces = main.manifest.workspaces;
    const patterns = (Array.isArray(workspaces) ? workspaces : workspaces?.packages) ?? [];
    const folders = new Set(patterns.flatMap((pattern) => globSync(`${pattern}/package.json`, { cwd: root })).map((path) => dirname(path)));

    return [main, ...[...folders].sort().map((folder) => readPackage(join(root, folder)))];
}

export function dependenciesOf(manifest: Manifest, peers = false): Record<string, string> {
    return { ...manifest.dependencies, ...manifest.devDependencies, ...manifest.optionalDependencies, ...(peers ? manifest.peerDependencies : {}) };
}

export function catalogOf(manifest: Manifest): Record<string, string> {
    const workspaces = manifest.workspaces;

    return Array.isArray(workspaces) ? {} : (workspaces?.catalog ?? {});
}

export function adecoreEntries(entries: Record<string, string> | undefined): [string, string][] {
    return Object.entries(entries ?? {}).filter(([name]) => name.startsWith('@adecore/'));
}

/* Every ADE CORE dependency, per workspace. */
export function consumersIn(root: string): Dependency[] {
    const packages = packagesIn(root);
    const catalog = catalogOf(packages[0].manifest);

    return packages.flatMap((consumer) =>
        adecoreEntries(dependenciesOf(consumer.manifest))
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([name, version]) => ({
                consumer,
                name,
                version: version === CATALOG_REFERENCE ? (catalog[name] ?? version) : version,
                path: join(consumer.folder, 'node_modules', name)
            }))
    );
}

/* Forward slashes on every platform, so a message reads the same on Windows. */
export function slashedRelative(root: string, path: string): string {
    return relative(root, path).split(sep).join('/') || '.';
}

export function isInside(root: string, path: string): boolean {
    const child = relative(root, path);

    return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`));
}

export function isInstalled(root: string, target: string): boolean {
    return isInside(root, target) && relative(root, target).split(sep).includes('node_modules');
}

export function resolvedFolder(path: string): string | null {
    return existsSync(path) ? realpathSync(path) : null;
}

export function packageStatus(root: string, adecore: string): PackageStatus[] {
    const realRoot = realpathSync(root);
    const local = resolvedFolder(adecore) ?? resolve(adecore);

    return consumersIn(realRoot).map((dependency) => {
        const target = resolvedFolder(dependency.path);
        const manifest = target !== null && isInstalled(realRoot, target) ? readPackage(target).manifest : null;
        const npm = manifest?.name === dependency.name && (!EXACT_VERSION.test(dependency.version) || manifest.version === dependency.version);
        const mode = target === null ? 'missing' : isInside(local, target) ? 'local' : npm ? 'npm' : 'other';

        return { workspace: slashedRelative(realRoot, dependency.consumer.folder), name: dependency.name, version: dependency.version, target, mode };
    });
}

export function statusMode(status: readonly PackageStatus[]): StatusMode {
    if (status.every((pkg) => pkg.mode === 'npm')) {
        return 'npm';
    }

    const linkable = status.filter((pkg) => pkg.name !== LINK_TOOL);

    if (linkable.length > 0 && status.every((pkg) => pkg.mode === (pkg.name === LINK_TOOL ? 'npm' : 'local'))) {
        return 'local';
    }

    return 'mixed';
}
