import { peerVersionDrift } from './link/advice.ts';
import { bumpPackages } from './link/bump.ts';
import { catalogCopyProblems, catalogProblems } from './link/catalog.ts';
import { adecorePath, packageStatus, statusMode, type StatusMode } from './link/packages.ts';
import { linkLocalPackages, restoreNpmPackages } from './link/switch.ts';

const USAGE = 'Usage: bun run adecore:link | adecore:npm | adecore:status [--npm] [--brief] | adecore:check | adecore:bump <version>';

export interface LinkOptions {
    /** The root of the repository, with its `package.json` and `bun.lock`. */
    readonly root: string;

    /** Other manifests, relative to the root, that hold a copy of the root's catalog. `check` compares them and `bump` writes them too. */
    readonly catalogCopies?: readonly string[];
}

/**
 * Runs `link`, `npm`, `status [--npm] [--brief]`, `check` or `bump <version>`, by default from the arguments of
 * the process. Prints what is wrong and sets a failing exit code; it does not throw.
 *
 * `ADECORE_PATH` names the checkout to link, `../adecore` without it. `@adecore/dev` itself is never linked.
 */
export async function runLinkCommand(options: LinkOptions, args: readonly string[] = process.argv.slice(2)): Promise<void> {
    try {
        await runCommand(options, args);
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}

async function runCommand({ root, catalogCopies = [] }: LinkOptions, [command, ...args]: readonly string[]): Promise<void> {
    const adecore = adecorePath(root);
    const flags = command === 'status' && args.every((arg) => arg === '--npm' || arg === '--brief');
    const version = command === 'bump' && args.length === 1 && !args[0].startsWith('-') ? args[0] : undefined;

    if (version === undefined && !flags && (args.length > 0 || !['link', 'npm', 'check'].includes(command ?? ''))) {
        throw new Error(USAGE);
    }

    if (command === 'check') {
        const problems = [...catalogProblems(root), ...catalogCopyProblems(root, catalogCopies)];

        if (problems.length > 0) {
            throw new Error(`ADE CORE versions come only from the catalog in package.json:\n  ${problems.join('\n  ')}`);
        }

        return;
    }

    if (command === 'link') {
        linkLocalPackages(root, adecore);
    } else if (command === 'npm') {
        await restoreNpmPackages(root, adecore);
    } else if (version !== undefined) {
        await bumpPackages({ root, adecore, version, catalogCopies });
    }

    const mode = printStatus(root, adecore, args.includes('--brief'));

    if (mode === 'mixed' || ((version !== undefined || args.includes('--npm')) && mode !== 'npm')) {
        process.exitCode = 1;
    }

    if (version !== undefined) {
        const files = ['package.json', ...catalogCopies].join(', ');

        console.log(`The ADE CORE catalog is ${version}. Commit ${files} and bun.lock together.`);
    } else if (command !== 'status') {
        console.log('Restart bun dev after switching. Package manifests and bun.lock are unchanged.');
    }
}

function printStatus(root: string, adecore: string, brief: boolean): StatusMode {
    const packages = packageStatus(root, adecore);
    const mode = statusMode(packages);

    if (brief) {
        console.log(`ADE CORE: ${mode} (${packages.length} consumers${mode === 'npm' ? '' : `; ${adecore}`})`);

        return mode;
    }

    console.log(`ADE CORE: ${mode}`);

    if (mode !== 'npm') {
        console.log(`Local folder: ${adecore}`);
    }

    for (const pkg of packages) {
        const source = pkg.mode === 'npm' ? `npm ${pkg.version}` : `${pkg.mode} ${pkg.target ?? '(not installed)'}`;

        console.log(`  ${pkg.workspace}: ${pkg.name} -> ${source}`);
    }

    for (const warning of peerVersionDrift(root, adecore)) {
        console.warn(`Version advice: ${warning}`);
    }

    return mode;
}
