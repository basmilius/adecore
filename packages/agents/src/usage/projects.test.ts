import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectResolver } from './projects.ts';

const made: string[] = [];

afterEach(async () => {
    await Promise.all(made.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test.each(['absolute', 'relative'])('folds a worktree into its repository when its gitdir is %s', async (kind) => {
    const base = await mkdtemp(join(tmpdir(), 'adecore-projects-'));
    made.push(base);
    const repository = join(base, 'repo');
    const worktree = join(base, 'worktree');
    await mkdir(join(worktree, 'src'), { recursive: true });
    await writeFile(join(worktree, '.git'), `gitdir: ${kind === 'absolute' ? repository : '../repo'}/.git/worktrees/worktree\n`);

    const resolver = new ProjectResolver([{ projectId: 'p1', name: 'Repo', folder: repository }]);

    expect(await resolver.resolve(join(worktree, 'src'))).toEqual({ folder: repository, name: 'Repo', projectId: 'p1' });
});
