import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

export interface KnownProject {
    projectId: string;
    name: string;
    folder: string;
}

interface ResolvedProject {
    folder: string;
    name: string;
    projectId: string | null;
}

/*
 * A checkout that is a worktree keeps its `.git` in a file pointing back into the repository it
 * belongs to. The work done there is the same repository's work, so both fold to the one folder.
 */
async function mainCheckoutOf(gitPath: string): Promise<string | null> {
    const text = await readFile(gitPath, 'utf8');
    const match = /^gitdir:\s*(.+)$/m.exec(text);
    const gitDir = match?.[1]?.trim();
    const at = gitDir?.indexOf('/.git/worktrees/') ?? -1;

    // Git writes a path relative to the worktree under `worktree.useRelativePaths`.
    return gitDir !== undefined && at > 0 ? resolve(dirname(gitPath), gitDir.slice(0, at)) : null;
}

/* A folder that cannot be read for another reason, such as its permissions, is still there. */
async function isGone(folder: string): Promise<boolean> {
    try {
        await stat(folder);

        return false;
    } catch (error) {
        const { code } = error as NodeJS.ErrnoException;

        return code === 'ENOENT' || code === 'ENOTDIR';
    }
}

/*
 * Which folder a directory's work belongs to: the repository it sits in, else the nearest project
 * the app knows, which may give every chat a folder of its own, else the directory itself. Temporary folders would leave a row each long after they were removed, so work
 * in a folder that is gone belongs to none, under the empty folder.
 */
export class ProjectResolver {
    private readonly known: Map<string, KnownProject>;
    private readonly gone: (folder: string) => Promise<boolean>;

    constructor(known: readonly KnownProject[], gone: (folder: string) => Promise<boolean> = isGone) {
        this.gone = gone;
        this.known = new Map(known.flatMap((project) => (project.folder === '' ? [] : [[project.folder, project] as const])));
    }

    async resolve(cwd: string): Promise<ResolvedProject> {
        const root = cwd === '' ? '' : await this.rootOf(cwd);
        const folder = root === '' || (await this.gone(root)) ? '' : root;
        const project = this.known.get(folder);

        return { folder, name: project?.name ?? (folder === '' ? 'Other' : basename(folder)), projectId: project?.projectId ?? null };
    }

    private async rootOf(cwd: string): Promise<string> {
        for (let at = cwd; at !== dirname(at); at = dirname(at)) {
            try {
                const info = await stat(join(at, '.git'));

                return (info.isFile() ? await mainCheckoutOf(join(at, '.git')) : null) ?? at;
            } catch {
                // Not a checkout at this level; the one above it may be.
            }
        }

        return this.knownAbove(cwd) ?? cwd;
    }

    private knownAbove(cwd: string): string | null {
        for (let at = cwd; at !== dirname(at); at = dirname(at)) {
            if (this.known.has(at)) {
                return at;
            }
        }

        return null;
    }
}
