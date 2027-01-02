import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { describeCycles, moduleCycles, moduleEdges, workspaceFrom, type Workspace } from './module-graph.ts';

export interface ModuleCycleOptions {
    /** The root of the git repository. */
    readonly root: string;
}

/**
 * Prints every import cycle between the modules of a repository and sets a failing exit code when there is one.
 * A module is a workspace plus the first folder under its `src`; type-only imports count.
 */
export function checkModuleCycles({ root }: ModuleCycleOptions): void {
    const sources = new Map<string, string>();
    const workspaces: Workspace[] = [];

    for (const path of workingTreeFiles(root)) {
        let text: string;

        try {
            text = readFileSync(join(root, path), 'utf8');
        } catch {
            // Deleted in the working tree but still in the index.
            continue;
        }

        if (posix.basename(path) !== 'package.json') {
            sources.set(path, text);
            continue;
        }

        const workspace = workspaceFrom(path, text);

        if (workspace !== undefined) {
            workspaces.push(workspace);
        }
    }

    const cycles = moduleCycles(moduleEdges(sources, workspaces));

    if (cycles.length > 0) {
        console.error(describeCycles(cycles));
        console.error('\nA module is a workspace plus the first folder under its src; type-only imports count.');
        process.exitCode = 1;
    }
}

function workingTreeFiles(root: string): string[] {
    const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '*.ts', '*.tsx', '*package.json'], {
        cwd: root,
        encoding: 'utf8',
        // Node stops at 1 MB by default, which a large repository's list of paths can pass.
        maxBuffer: Infinity
    });

    if (listed.status !== 0) {
        throw new Error(`git ls-files failed: ${listed.error?.message ?? listed.stderr}`);
    }

    return [...new Set(listed.stdout.split('\0'))].filter((path) => path !== '');
}
