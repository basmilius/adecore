import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { KeyedSerializer } from '@adecore/utils/async';
import { isNotFound } from '@adecore/utils/errors';
import { removeFile, syncDirectory, writeAtomic } from '@adecore/utils/fs';
import type { SafeStorage } from 'electron';

/* The part of Electron's `safeStorage` a secret file uses. */
export type SecretCipher = Pick<SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>;

/*
 * One encrypted file. Make one object per file and keep it, since a secret the system cannot encrypt lives in it.
 *
 * A `write` or `update` that rejects left the file as it was. One that resolves put the change in place. When the
 * folder could not be flushed after that, a power cut can still undo the change, which is a warning in the console.
 *
 * No error carries the secret. One from code that saw it, such as the `change` of an update, is replaced by an
 * error without its message.
 */
export interface SecretFile<Content> {
    /*
     * Null when nothing is stored. Rejects with an `UnreadableSecretError` when something is stored that cannot
     * be opened, and with the system's own error when the disk does not hand the file over.
     */
    read(): Promise<Content | null>;

    /* Replaces everything in the file, also what cannot be read anymore. Null removes the file. */
    write(content: Content | null): Promise<void>;

    /*
     * Changes a part of the content, with no other write to this file in between. It rejects like `read`,
     * and then leaves the file as it was.
     */
    update(change: (content: Content | null) => Content | null): Promise<void>;
}

/* A secret is stored, but the app cannot open it now. */
export class UnreadableSecretError extends Error {
    override readonly name = 'UnreadableSecretError';
}

interface SecretFormat<Content> {
    parse(text: string): Content;
    serialize(content: Content): string;
}

// One queue per path, shared by every object on it.
const queues = new KeyedSerializer();

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
    return typeof value === 'object' && value !== null && 'then' in value && typeof value.then === 'function';
}

/* Throws for a promise. Its rejection can quote the secret and nobody waits for it, so it is caught here. */
function refusePromise(value: unknown): void {
    if (isPromiseLike(value)) {
        Promise.resolve(value).catch(() => undefined);

        throw new TypeError('A promise is not a value');
    }
}

/* Runs code that sees the secret. Its error can quote what it saw, so not even the cause is passed on. */
function guarded<T>(work: () => T, failure: () => Error): T {
    try {
        const result = work();
        refusePromise(result);

        return result;
    } catch {
        throw failure();
    }
}

function warnUnflushed(path: string, error: unknown): void {
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'unknown';

    console.warn(`${path} was changed, but its folder could not be flushed to disk (${code})`);
}

async function removeSecret(path: string): Promise<void> {
    await removeFile(path);

    try {
        // Without this a power cut can bring the removed secret back.
        await syncDirectory(dirname(path));
    } catch (error) {
        if (!isNotFound(error)) {
            warnUnflushed(path, error);
        }
    }
}

async function replaceSecret(path: string, encrypted: Buffer): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });

    await writeAtomic(path, encrypted, 0o600, { durable: true, onUnflushed: (error) => warnUnflushed(path, error) });
}

function secretFileOf<Content>(path: string, cipher: SecretCipher, format: SecretFormat<Content>): SecretFile<Content> {
    // What this run wrote while the system could not encrypt.
    let held: string | null = null;

    const readText = async (): Promise<string | null> => {
        if (held !== null) {
            return held;
        }

        let encrypted: Buffer;

        try {
            encrypted = await readFile(path);
        } catch (error) {
            if (isNotFound(error)) {
                return null;
            }

            throw error;
        }

        if (!cipher.isEncryptionAvailable()) {
            throw new UnreadableSecretError(`The system cannot decrypt anything now, so ${path} stays closed`);
        }

        return guarded(
            () => cipher.decryptString(encrypted),
            () => new UnreadableSecretError(`The system cannot decrypt ${path}`)
        );
    };

    const read = async (): Promise<Content | null> => {
        const text = await readText();

        if (text === null) {
            return null;
        }

        const unexpected = (): Error => new UnreadableSecretError(`The content of ${path} is not what the app expects`);
        const content = guarded(() => format.parse(text), unexpected);

        // Null means that nothing is stored, so a parser cannot answer it for a file that is there.
        if (content === null || content === undefined) {
            throw unexpected();
        }

        return content;
    };

    const textOf = (content: Content | null): string | null => {
        if (content === null) {
            return null;
        }

        const refused = (): Error => new Error(`The new content of ${path} cannot be stored`);

        const text = guarded(() => {
            refusePromise(content);

            return format.serialize(content);
        }, refused);

        // `JSON.stringify` answers undefined for a function, for example.
        if (typeof text !== 'string') {
            throw refused();
        }

        return text;
    };

    const store = async (text: string | null): Promise<void> => {
        if (text === null || !cipher.isEncryptionAvailable()) {
            // Also for a secret that stays in memory, or the next start would read the one it replaced.
            await removeSecret(path);
            held = text;

            return;
        }

        const encrypted = guarded(
            () => cipher.encryptString(text),
            () => new Error(`The system cannot encrypt the secret for ${path}`)
        );

        await replaceSecret(path, encrypted);
        held = null;
    };

    return {
        read: () => queues.run(path, read),
        write: async (content) => {
            // Before its turn in the queue, or a promise that is refused can reject while it waits.
            const text = textOf(content);

            await queues.run(path, () => store(text));
        },
        update: (change) =>
            queues.run(path, async () => {
                const content = await read();

                const changed = guarded(
                    () => change(content),
                    () => new Error(`The change of ${path} failed`)
                );

                await store(textOf(changed));
            })
    };
}

/*
 * A text, such as a token or a password, in a file of its own that Electron encrypts through the system. While
 * the system cannot encrypt, the secret stays in memory until the app quits and never reaches the disk.
 */
export function createSecretFile(path: string, cipher: SecretCipher): SecretFile<string> {
    return secretFileOf(path, cipher, { parse: (text) => text, serialize: (text) => text });
}

/*
 * The same for JSON, such as a session or several secrets by name. `parse` checks what the file held and throws
 * when it is something else, which makes the file unreadable. It answers at once, never with null or a promise.
 */
export function createJsonSecretFile<Content extends NonNullable<unknown>>(
    path: string,
    cipher: SecretCipher,
    parse: (value: unknown) => Content
): SecretFile<Content> {
    return secretFileOf(path, cipher, { parse: (text) => parse(JSON.parse(text)), serialize: (content) => JSON.stringify(content) });
}
