import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import * as crypto from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { entryExists, fileExists, isBusyRename, isTempName, removeFile, replaceSync, tempNameFor, writeAtomic, writeAtomicSync } from './fs.ts';

let dir: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'adecore-fs-'));
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe('isTempName', () => {
    test('knows the name of a write, the name of one from before the UUID, and nothing else', () => {
        expect(isTempName(basename(tempNameFor(join(dir, 'chat.json'))))).toBe(true);
        expect(isTempName('chat.json.9173-2.tmp')).toBe(true);
        expect(isTempName('chat.json')).toBe(false);
        expect(isTempName('notes.tmp')).toBe(false);
        expect(isTempName('chat.json.9173-2.tmp.bak')).toBe(false);
    });
});

describe('writeAtomic', () => {
    test.each(['normal', 'durable', 'sync'])('leaves a symlink on a temporary name untouched during a %s write', async (variant) => {
        const target = join(dir, 'state.json');
        const outside = join(dir, 'outside.txt');
        await writeFile(outside, 'original');
        const collision = '11111111-1111-4111-8111-111111111111';
        const available = '22222222-2222-4222-8222-222222222222';
        const random = spyOn(crypto, 'randomUUID').mockReturnValue(collision);
        const link = tempNameFor(target);
        try {
            await symlink(outside, link);
            random.mockReturnValueOnce(collision).mockReturnValue(available);

            if (variant === 'sync') {
                writeAtomicSync(target, 'new');
            } else {
                await writeAtomic(target, 'new', 0o600, { durable: variant === 'durable' });
            }
        } finally {
            random.mockRestore();
        }

        expect(await readFile(outside, 'utf8')).toBe('original');
        expect(await readFile(target, 'utf8')).toBe('new');
        expect(await entryExists(link)).toBe(true);
    });

    test('a durable write replaces the file whole, with its mode, and leaves no temp file behind', async () => {
        const target = join(dir, 'project.json');
        await writeFile(target, 'old');

        await writeAtomic(target, '{"rev":2}\n', 0o644, { durable: true });

        expect(await readFile(target, 'utf8')).toBe('{"rev":2}\n');
        expect(await readdir(dir)).toEqual(['project.json']);

        if (process.platform !== 'win32') {
            // A new file takes the mode it is created with, and the temp file is a new file.
            expect((await stat(target)).mode & 0o777).toBe(0o644);
        }
    });

    test('a durable write takes bytes as well as text', async () => {
        const target = join(dir, 'icon.png');
        await writeAtomic(target, new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 0o600, { durable: true });
        expect([...(await readFile(target))]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    });
});

/* A folder nobody may list takes a file, but cannot be opened to flush it. Root may open anything. */
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a durable write into a folder that cannot be flushed', () => {
    let target: string;

    beforeEach(async () => {
        target = join(dir, 'state.json');
        await writeFile(target, 'old');
        await chmod(dir, 0o300);
    });

    afterEach(() => chmod(dir, 0o700));

    test('rejects, although the new file is in place', async () => {
        await expect(writeAtomic(target, 'new', 0o600, { durable: true })).rejects.toHaveProperty('code');
        expect(await readFile(target, 'utf8')).toBe('new');
    });

    test('tells onUnflushed instead when the caller passes it', async () => {
        const errors: unknown[] = [];

        await writeAtomic(target, 'new', 0o600, { durable: true, onUnflushed: (error) => errors.push(error) });
        expect(errors).toEqual([expect.objectContaining({ code: 'EACCES' })]);
        expect(await readFile(target, 'utf8')).toBe('new');
    });

    test('still rejects when the file was never replaced', async () => {
        const errors: unknown[] = [];
        await chmod(dir, 0o500);

        await expect(writeAtomic(target, 'new', 0o600, { durable: true, onUnflushed: (error) => errors.push(error) })).rejects.toHaveProperty('code');
        expect(errors).toEqual([]);
        expect(await readFile(target, 'utf8')).toBe('old');
    });
});

describe('entryExists', () => {
    test('counts a link that leads nowhere, which fileExists does not', async () => {
        const link = join(dir, 'dangling');
        await symlink(join(dir, 'missing'), link);

        expect(await entryExists(link)).toBe(true);
        expect(await fileExists(link)).toBe(false);
        expect(await entryExists(join(dir, 'missing'))).toBe(false);
    });
});

describe('removeFile', () => {
    const failing = (code: string) => async (): Promise<void> => {
        throw Object.assign(new Error(code), { code });
    };

    test('counts EFAULT from a pending delete as removed', async () => {
        await expect(removeFile(join(dir, 'record.json'), failing('EFAULT'))).resolves.toBeUndefined();
    });

    test('passes on every other error', async () => {
        await expect(removeFile(join(dir, 'record.json'), failing('EACCES'))).rejects.toMatchObject({ code: 'EACCES' });
    });

    test('removes the file and leaves a missing one alone', async () => {
        const target = join(dir, 'record.json');
        await writeFile(target, '{}');
        await removeFile(target);
        await removeFile(target);
        expect(await readdir(dir)).toEqual([]);
    });
});

describe('isBusyRename', () => {
    test('counts a file another process holds, never running out of descriptors', () => {
        const coded = (code: string) => Object.assign(new Error(code), { code });

        expect(['EPERM', 'EBUSY', 'EACCES'].map((code) => isBusyRename(coded(code)))).toEqual([true, true, true]);
        expect(['EMFILE', 'ENFILE', 'ENOENT'].map((code) => isBusyRename(coded(code)))).toEqual([false, false, false]);
    });
});

describe('replaceSync', () => {
    test('moves the file over the target', async () => {
        const temp = join(dir, 'next.tmp');
        const target = join(dir, 'state.json');
        await writeFile(temp, 'new');
        await writeFile(target, 'old');

        replaceSync(temp, target);

        expect(await readFile(target, 'utf8')).toBe('new');
        expect(await readdir(dir)).toEqual(['state.json']);
    });

    const refusal = (code: string) => Object.assign(new Error(code), { code });

    test('tries again while the target is held, as Windows refuses a rename then', () => {
        let attempts = 0;

        replaceSync('a.tmp', 'a', () => {
            attempts++;

            if (attempts < 3) {
                throw refusal('EPERM');
            }
        });

        expect(attempts).toBe(3);
    });

    test('gives up after a few tries, and at once on any other error', () => {
        let attempts = 0;

        expect(() =>
            replaceSync('a.tmp', 'a', () => {
                attempts++;

                throw refusal('EBUSY');
            })
        ).toThrow('EBUSY');
        expect(attempts).toBe(6);
        attempts = 0;

        expect(() =>
            replaceSync('a.tmp', 'a', () => {
                attempts++;

                throw refusal('ENOENT');
            })
        ).toThrow('ENOENT');
        expect(attempts).toBe(1);
    });
});
