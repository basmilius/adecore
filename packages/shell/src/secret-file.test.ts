import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { inspect } from 'node:util';
import { createJsonSecretFile, createSecretFile, UnreadableSecretError, type SecretCipher } from './secret-file.ts';

type Names = Record<string, string>;

function namesOf(value: unknown): Names {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error(`Not a list of names: ${JSON.stringify(value)}`);
    }

    return value as Names;
}

/* A reversible stand-in for `safeStorage`, whose output only the same key opens. */
function fakeCipher(key = 'key') {
    const cipher = {
        available: true,
        isEncryptionAvailable: () => cipher.available,
        encryptString: (text: string) => Buffer.from(`${key}:${Buffer.from(text).toString('base64')}`),
        decryptString: (encrypted: Buffer) => {
            const [by, text] = encrypted.toString().split(':');

            if (by !== key || text === undefined) {
                throw new Error('Error while decrypting');
            }

            return Buffer.from(text, 'base64').toString();
        }
    };

    return cipher satisfies SecretCipher;
}

let folder: string;
let path: string;

beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'secret-file-'));
    path = join(folder, 'secrets', 'token.bin');
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

async function rejection(work: Promise<unknown>): Promise<unknown> {
    try {
        await work;
    } catch (error) {
        return error;
    }

    throw new Error('Expected a rejection');
}

describe('createSecretFile', () => {
    test('a secret survives a restart, encrypted and for this person only', async () => {
        await createSecretFile(path, fakeCipher()).write('sk-secret');

        expect(await createSecretFile(path, fakeCipher()).read()).toBe('sk-secret');
        expect(readFileSync(path, 'utf8')).not.toContain('sk-secret');
        expect(readdirSync(dirname(path))).toEqual(['token.bin']);

        if (process.platform !== 'win32') {
            expect(statSync(path).mode & 0o777).toBe(0o600);
            expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
        }
    });

    test('reads a file that holds nothing but the encrypted text', async () => {
        const cipher = fakeCipher();
        mkdirSync(dirname(path));
        writeFileSync(path, cipher.encryptString('sk-secret'));
        expect(await createSecretFile(path, cipher).read()).toBe('sk-secret');
    });

    test('a missing secret is null, one that cannot be opened is an error', async () => {
        await createSecretFile(path, fakeCipher('old')).write('sk-secret');

        expect(await createSecretFile(join(folder, 'none.bin'), fakeCipher()).read()).toBeNull();
        expect(await rejection(createSecretFile(path, fakeCipher('new')).read())).toBeInstanceOf(UnreadableSecretError);
    });

    test('an error of the disk comes through as it is', async () => {
        mkdirSync(path, { recursive: true });

        const error = await rejection(createSecretFile(path, fakeCipher()).read());
        expect(error).not.toBeInstanceOf(UnreadableSecretError);
        expect(error).toHaveProperty('code');
    });

    test('a write replaces a secret that cannot be read anymore', async () => {
        await createSecretFile(path, fakeCipher('old')).write('sk-old');

        const file = createSecretFile(path, fakeCipher('new'));
        await file.write('sk-new');
        expect(await file.read()).toBe('sk-new');
    });

    test('null removes the secret, also when there is none', async () => {
        const file = createSecretFile(path, fakeCipher());
        await file.write(null);
        await file.write('sk-secret');
        await file.write(null);
        expect(await file.read()).toBeNull();
        expect(existsSync(path)).toBe(false);
    });

    test('a write that fails leaves the old secret', async () => {
        const cipher = fakeCipher();
        const file = createSecretFile(path, cipher);
        await file.write('sk-old');

        cipher.encryptString = () => {
            throw new Error('Error while encrypting');
        };

        await rejection(file.write('sk-new'));
        expect(await file.read()).toBe('sk-old');
    });
});

/* A folder nobody may list still takes a file, but cannot be opened to flush it. Root may open anything. */
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder that cannot be flushed', () => {
    let warn: ReturnType<typeof spyOn>;

    beforeEach(() => {
        warn = spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
        chmodSync(dirname(path), 0o700);
        warn.mockRestore();
    });

    test('a write counts once the new secret is in place', async () => {
        const file = createSecretFile(path, fakeCipher());
        await file.write('sk-old');
        chmodSync(dirname(path), 0o300);

        await file.write('sk-new');
        expect(await file.read()).toBe('sk-new');
        expect(warn).toHaveBeenCalledTimes(1);
        expect(inspect(warn.mock.calls)).not.toContain('sk-');
    });

    test('a write counts also when nobody may read the new file back', async () => {
        const file = createSecretFile(path, fakeCipher());
        await file.write('sk-old');
        chmodSync(dirname(path), 0o300);

        const umask = process.umask(0o400);

        try {
            await file.write('sk-new');
        } finally {
            process.umask(umask);
        }

        chmodSync(path, 0o600);
        expect(await file.read()).toBe('sk-new');
        expect(warn).toHaveBeenCalledTimes(1);
    });

    test('a removal counts once the file is gone, and a secret for memory is kept', async () => {
        const cipher = fakeCipher();
        const file = createSecretFile(path, cipher);
        await file.write('sk-old');
        chmodSync(dirname(path), 0o300);

        await file.write(null);
        expect(await file.read()).toBeNull();

        await file.write('sk-old');
        cipher.available = false;
        await file.write('sk-new');
        expect(await file.read()).toBe('sk-new');
        expect(existsSync(path)).toBe(false);
    });

    test('a write that never replaced the file still rejects', async () => {
        const file = createSecretFile(path, fakeCipher());
        await file.write('sk-old');
        chmodSync(dirname(path), 0o500);

        expect(await rejection(file.write('sk-new'))).toHaveProperty('code');
        expect(await rejection(file.write(null))).toHaveProperty('code');
        expect(await file.read()).toBe('sk-old');
    });
});

describe('without encryption', () => {
    test('a secret stays in memory and never reaches the disk', async () => {
        const cipher = fakeCipher();
        cipher.available = false;

        const file = createSecretFile(path, cipher);
        await file.write('sk-secret');
        expect(await file.read()).toBe('sk-secret');
        expect(existsSync(path)).toBe(false);
        expect(await createSecretFile(path, cipher).read()).toBeNull();
    });

    test('a new secret takes the old one off the disk, and is stored by the first write that can', async () => {
        const cipher = fakeCipher();
        const file = createSecretFile(path, cipher);
        await file.write('sk-old');

        cipher.available = false;
        await file.write('sk-new');
        expect(existsSync(path)).toBe(false);

        cipher.available = true;
        expect(await file.read()).toBe('sk-new');
        await file.update((secret) => secret);
        expect(await createSecretFile(path, cipher).read()).toBe('sk-new');
    });

    test('a secret on the disk is unreadable rather than missing, and an update leaves it there', async () => {
        const cipher = fakeCipher();
        const file = createJsonSecretFile(path, cipher, namesOf);
        await file.write({ first: 'one' });

        cipher.available = false;
        expect(await rejection(file.read())).toBeInstanceOf(UnreadableSecretError);
        expect(await rejection(file.update((names) => ({ ...names, second: 'two' })))).toBeInstanceOf(UnreadableSecretError);

        cipher.available = true;
        expect(await file.read()).toEqual({ first: 'one' });
    });
});

describe('createJsonSecretFile', () => {
    test('updates at the same time keep every name, also from two objects on one file', async () => {
        const cipher = fakeCipher();
        const one = createJsonSecretFile(path, cipher, namesOf);
        const two = createJsonSecretFile(path, cipher, namesOf);

        await Promise.all([
            one.update((names) => ({ ...names, first: 'one' })),
            two.update((names) => ({ ...names, second: 'two' })),
            one.update((names) => ({ ...names, third: 'three' }))
        ]);

        expect(await one.read()).toEqual({ first: 'one', second: 'two', third: 'three' });
    });

    test('an update never replaces a file it cannot read', async () => {
        const stored = [fakeCipher('old').encryptString('{"first":"one"}'), fakeCipher().encryptString('{"first":'), fakeCipher().encryptString('[1]')];
        mkdirSync(dirname(path));

        for (const bytes of stored) {
            writeFileSync(path, bytes);
            const file = createJsonSecretFile(path, fakeCipher(), namesOf);
            expect(await rejection(file.update((names) => ({ ...names, second: 'two' })))).toBeInstanceOf(UnreadableSecretError);
            expect(readFileSync(path)).toEqual(bytes);
        }
    });

    test('no error of a write quotes the secret', async () => {
        const cipher = fakeCipher();
        const file = createJsonSecretFile<object>(path, cipher, namesOf);
        await file.write({ first: 'one' });

        const fail = (): never => {
            throw new Error('sk-secret');
        };

        const errors = [
            await rejection(file.write({ toJSON: fail })),
            await rejection(file.write(() => 'sk-secret')),
            await rejection(file.update(fail)),
            await rejection(file.update(async () => fail())),
            await rejection(file.write(Promise.resolve('sk-secret'))),
            await rejection(file.write(Object.defineProperty({}, 'then', { get: fail }))),
            await rejection(file.update(() => Object.defineProperty({}, 'then', { get: fail })))
        ];

        cipher.encryptString = fail;
        errors.push(await rejection(file.write({ first: 'sk-secret' })));

        for (const error of errors) {
            expect(error).toBeInstanceOf(Error);
            expect(inspect(error, { depth: null, showHidden: true })).not.toContain('sk-secret');
        }

        expect(await file.read()).toEqual({ first: 'one' });
    });

    test('a refused promise never ends as an unhandled rejection', async () => {
        const unhandled: unknown[] = [];
        const listen = (reason: unknown): void => void unhandled.push(reason);
        process.on('unhandledRejection', listen);

        try {
            const file = createJsonSecretFile<object>(path, fakeCipher(), async () => Promise.reject(new Error('sk-secret')));

            // The first write holds the queue, so the second one waits for the disk.
            const first = file.write({ first: 'one' });
            const second = rejection(file.write(Promise.reject(new Error('sk-secret'))));
            await first;
            expect(inspect(await second, { depth: null, showHidden: true })).not.toContain('sk-secret');
            expect(await rejection(file.read())).toBeInstanceOf(UnreadableSecretError);
            await new Promise((resolve) => setImmediate(resolve));
            expect(unhandled).toEqual([]);
        } finally {
            process.off('unhandledRejection', listen);
        }
    });

    test('a parser whose answer throws when it is looked at makes the file unreadable', async () => {
        await createSecretFile(path, fakeCipher()).write('{}');

        const answer = Object.defineProperty({}, 'then', {
            get: () => {
                throw new Error('sk-secret');
            }
        });

        const error = await rejection(createJsonSecretFile(path, fakeCipher(), () => answer).read());
        expect(error).toBeInstanceOf(UnreadableSecretError);
        expect(inspect(error, { depth: null, showHidden: true })).not.toContain('sk-secret');
    });

    test('a parser that answers later makes the file unreadable', async () => {
        await createSecretFile(path, fakeCipher()).write('"sk-secret"');

        const file = createJsonSecretFile(path, fakeCipher(), async (value) => {
            throw new Error(String(value));
        });

        const error = await rejection(file.read());
        expect(error).toBeInstanceOf(UnreadableSecretError);
        expect(inspect(error, { depth: null, showHidden: true })).not.toContain('sk-secret');
    });

    test('content that the parser takes for nothing is unreadable, not missing', async () => {
        for (const nothing of [null, undefined]) {
            await createSecretFile(path, fakeCipher()).write('null');

            const file = createJsonSecretFile(path, fakeCipher(), () => nothing as unknown as Names);
            expect(await rejection(file.read())).toBeInstanceOf(UnreadableSecretError);
            expect(await rejection(file.update((names) => names))).toBeInstanceOf(UnreadableSecretError);
            expect(existsSync(path)).toBe(true);
        }
    });

    test('no error quotes what the file held', async () => {
        mkdirSync(dirname(path));

        for (const text of ['sk-secret', '["sk-secret"]']) {
            writeFileSync(path, fakeCipher().encryptString(text));
            const error = await rejection(createJsonSecretFile(path, fakeCipher(), namesOf).read());
            expect(error).toBeInstanceOf(UnreadableSecretError);
            expect(inspect(error, { depth: null, showHidden: true })).not.toContain('sk-secret');
        }
    });
});
