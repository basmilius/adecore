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
    await mkdir(repository);
    await mkdir(join(worktree, 'src'), { recursive: true });
    await writeFile(join(worktree, '.git'), `gitdir: ${kind === 'absolute' ? repository : '../repo'}/.git/worktrees/worktree\n`);

    const resolver = new ProjectResolver([{ projectId: 'p1', name: 'Repo', folder: repository }]);

    expect(await resolver.resolve(join(worktree, 'src'))).toEqual({ folder: repository, name: 'Repo', projectId: 'p1' });
});

test('work in a folder that was removed belongs to no project, also when the app still knows it', async () => {
    const base = await mkdtemp(join(tmpdir(), 'adecore-projects-'));
    made.push(base);
    const here = join(base, 'here');
    const gone = join(base, 'gone');
    await mkdir(here);
    await mkdir(join(base, 'repo', '.git'), { recursive: true });

    const resolver = new ProjectResolver([{ projectId: 'p1', name: 'Gone', folder: gone }]);
    const other = { folder: '', name: 'Other', projectId: null };

    expect(await resolver.resolve(here)).toEqual({ folder: here, name: 'here', projectId: null });
    expect(await resolver.resolve(gone)).toEqual(other);
    expect(await resolver.resolve('')).toEqual(other);
    // A folder removed inside a repository is still that repository's work.
    expect(await resolver.resolve(join(base, 'repo', 'gone'))).toMatchObject({ folder: join(base, 'repo') });
});

test('a folder in no repository belongs to the project it sits in, also once it was removed', async () => {
    const chats = await mkdtemp(join(tmpdir(), 'adecore-projects-'));
    made.push(chats);
    await mkdir(join(chats, 'one'));
    await mkdir(join(chats, 'repo', '.git'), { recursive: true });

    const resolver = new ProjectResolver([{ projectId: 'p1', name: 'Chats', folder: chats }]);
    const project = { folder: chats, name: 'Chats', projectId: 'p1' };

    expect(await resolver.resolve(join(chats, 'one'))).toEqual(project);
    expect(await resolver.resolve(join(chats, 'removed', 'src'))).toEqual(project);
    expect(await resolver.resolve(join(chats, 'repo'))).toMatchObject({ folder: join(chats, 'repo'), projectId: null });
});
