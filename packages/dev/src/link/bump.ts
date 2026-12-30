import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { bumpCatalog, catalogProblems, lockedOffVersion, lockedPackages, missingCopies } from './catalog.ts';
import { catalogOf, EXACT_VERSION, isInstalled, packageStatus, statusMode, type Manifest } from './packages.ts';
import { awaitRelease, npmRegistry, type Registry } from './registry.ts';
import { clearViteCaches, runBun, type RunCommand } from './switch.ts';

export interface BumpOptions {
    readonly root: string;
    readonly adecore: string;
    readonly version: string;
    readonly catalogCopies?: readonly string[];
    readonly run?: RunCommand;
    readonly registry?: Registry;
}

export async function bumpPackages({ root, adecore, version, catalogCopies = [], run = runBun, registry = npmRegistry() }: BumpOptions): Promise<void> {
    if (!EXACT_VERSION.test(version)) {
        throw new Error(`${version} is not an exact version such as 0.24.0.`);
    }

    const realRoot = realpathSync(root);

    // An install in a linked checkout swaps every link back to npm, so a bump would end the link without saying so.
    const linked = packageStatus(realRoot, adecore).find((pkg) => pkg.mode === 'local' || (pkg.target !== null && !isInstalled(realRoot, pkg.target)));

    if (linked) {
        throw new Error(
            `${linked.workspace}: ${linked.name} is linked to ${linked.target}. Run bun run adecore:npm first, bump, then bun run adecore:link to continue on the local folder.`
        );
    }

    const problems = [...catalogProblems(realRoot), ...missingCopies(realRoot, catalogCopies)];

    if (problems.length > 0) {
        throw new Error(`Every ADE CORE dependency takes its version from the catalog. No file was changed:\n  ${problems.join('\n  ')}`);
    }

    const read = (file: string): string => readFileSync(join(realRoot, file), 'utf8');
    const before = new Map(['bun.lock', 'package.json', ...catalogCopies].map((file) => [file, read(file)]));
    const [main, ...copies] = ['package.json', ...catalogCopies].map((file) => ({ file, ...bumpCatalog(before.get(file)!, version, file) }));

    if (main.names.length === 0) {
        throw new Error('The catalog in package.json holds no ADE CORE package.');
    }

    const catalog = catalogOf(JSON.parse(main.text) as Manifest);
    const drifted = copies.find((copy) => !isDeepStrictEqual(catalogOf(JSON.parse(copy.text) as Manifest), catalog));

    if (drifted) {
        throw new Error(`${drifted.file} does not list the same packages as the root catalog. No file was changed.`);
    }

    // Before any write: a release still propagating would otherwise leave a half-installed node_modules. A package
    // the catalog does not name (editor-core under editor) is released with the rest and installed all the same.
    const released = [...new Set([...main.names, ...lockedPackages(before.get('bun.lock')!)])].sort();

    await awaitRelease(released, version, registry);

    for (const { file, text } of [main, ...copies]) {
        if (text !== before.get(file)) {
            writeFileSync(join(realRoot, file), text);
        }
    }

    try {
        await run(realRoot, ['install']);
    } catch (error) {
        for (const [file, text] of before) {
            writeFileSync(join(realRoot, file), text);
        }

        throw error;
    }

    const missed = lockedOffVersion(read('bun.lock'), version).map((entry) => `bun.lock: ${entry}`);

    if (missed.length > 0) {
        throw new Error(`These ADE CORE entries are not on ${version}. Review the catalog and bun.lock:\n  ${missed.join('\n  ')}`);
    }

    if (statusMode(packageStatus(realRoot, adecore)) !== 'npm') {
        throw new Error(`Some ADE CORE packages do not resolve to the npm install of ${version}. Run adecore:status to inspect them.`);
    }

    clearViteCaches(realRoot);
}
