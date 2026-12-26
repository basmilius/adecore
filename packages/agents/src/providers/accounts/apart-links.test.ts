import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linkApartEntries } from './apart-links.ts';

const linksFiles = process.platform !== 'win32';

describe('linkApartEntries', () => {
    let dir: string;
    let from: string;
    let into: string;

    beforeEach(async () => {
        dir = await mkdtemp(join(tmpdir(), 'adecore-apart-links-'));
        from = join(dir, 'gemini');
        into = join(dir, 'account');
        await mkdir(join(from, 'config', 'skills'), { recursive: true });
        await mkdir(into);
        await writeFile(join(from, 'AGENTS.md'), '# rules');
    });

    afterEach(async () => {
        await rm(dir, { recursive: true, force: true });
    });

    test.if(linksFiles)('links what the CLI folder has, nested or not, and leaves out what it lacks', async () => {
        const unshared = await linkApartEntries(from, into, ['config/skills', 'AGENTS.md', 'GEMINI.md']);

        expect(unshared).toEqual([]);
        expect(await readlink(join(into, 'config', 'skills'))).toBe(join(from, 'config', 'skills'));
        expect(await readlink(join(into, 'AGENTS.md'))).toBe(join(from, 'AGENTS.md'));
        await expect(lstat(join(into, 'GEMINI.md'))).rejects.toThrow();
    });

    test.if(linksFiles)("replaces the empty folder the CLI made in a link's place, and keeps one with content", async () => {
        await mkdir(join(into, 'config', 'skills'), { recursive: true });
        await mkdir(join(from, 'antigravity-cli', 'skills'), { recursive: true });
        await mkdir(join(into, 'antigravity-cli', 'skills', 'mine'), { recursive: true });

        const unshared = await linkApartEntries(from, into, ['config/skills', 'antigravity-cli/skills']);

        expect(unshared).toEqual(['antigravity-cli/skills']);
        expect(await readlink(join(into, 'config', 'skills'))).toBe(join(from, 'config', 'skills'));
        expect((await lstat(join(into, 'antigravity-cli', 'skills', 'mine'))).isDirectory()).toBe(true);
    });

    test.if(linksFiles)('removes a link whose entry the CLI folder no longer has', async () => {
        await symlink(join(from, 'GEMINI.md'), join(into, 'GEMINI.md'));

        await linkApartEntries(from, into, ['GEMINI.md']);

        await expect(lstat(join(into, 'GEMINI.md'))).rejects.toThrow();
    });

    test.if(linksFiles)("leaves a person's link to somewhere else alone, and names it where it is in the way", async () => {
        const mine = join(dir, 'dotfiles.md');
        await writeFile(mine, '# mine');
        await symlink(mine, join(into, 'AGENTS.md'));
        await symlink(mine, join(into, 'GEMINI.md'));

        expect(await linkApartEntries(from, into, ['AGENTS.md', 'GEMINI.md'])).toEqual(['AGENTS.md']);
        expect(await readlink(join(into, 'AGENTS.md'))).toBe(mine);
        expect(await readlink(join(into, 'GEMINI.md'))).toBe(mine);

        await rm(mine);

        expect(await linkApartEntries(from, into, ['AGENTS.md', 'GEMINI.md'])).toEqual([]);
        expect(await readlink(join(into, 'AGENTS.md'))).toBe(join(from, 'AGENTS.md'));
        await expect(lstat(join(into, 'GEMINI.md'))).rejects.toThrow();
    });

    test('copies a file on Windows, refreshes a copy older than its file and keeps one edited since', async () => {
        const copy = join(into, 'AGENTS.md');

        expect(await linkApartEntries(from, into, ['AGENTS.md'], 'win32')).toEqual([]);
        expect((await lstat(copy)).isSymbolicLink()).toBe(false);
        expect(await readFile(copy, 'utf8')).toBe('# rules');

        await writeFile(join(from, 'AGENTS.md'), '# newer rules');
        await utimes(join(from, 'AGENTS.md'), new Date(), new Date(Date.UTC(2030, 0, 1)));

        expect(await linkApartEntries(from, into, ['AGENTS.md'], 'win32')).toEqual([]);
        expect(await readFile(copy, 'utf8')).toBe('# newer rules');

        await writeFile(copy, '# mine');
        await utimes(copy, new Date(), new Date(Date.UTC(2031, 0, 1)));

        expect(await linkApartEntries(from, into, ['AGENTS.md'], 'win32')).toEqual(['AGENTS.md']);
        expect(await readFile(copy, 'utf8')).toBe('# mine');
    });
});
