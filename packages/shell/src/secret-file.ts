import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { KeyedSerializer } from '@adecore/utils/async';
import { isNotFound } from '@adecore/utils/errors';
import { removeFile, syncDirectory, writeAtomic } from '@adecore/utils/fs';
import type { SafeStorage } from 'electron';

/* The part of Electron's `safeStorage` a secret file uses. */
export type SecretCipher = Pick<SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>;

/* One encrypted file. Make one object per file and keep it, since a secret the system cannot encrypt lives in it. */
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

async function removeSecret(path: string): Promise<void> {
    await removeFile(path);

    try {
        // Without this a power cut can bring the removed secret back.
        await syncDirectory(dirname(path));
    } catch (error) {
        if (!isNotFound(error)) {
            throw error;
        }
    }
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

        try {
            return cipher.decryptString(encrypted);
        } catch {
            throw new UnreadableSecretError(`The system cannot decrypt ${path}`);
        }
    };

    const read = async (): Promise<Content | null> => {
        const text = await readText();

        if (text === null) {
            return null;
        }

        try {
            return format.parse(text);
        } catch {
            // The error of a parser can quote the text, so it is not passed on as the cause.
            throw new UnreadableSecretError(`The content of ${path} is not what the app expects`);
        }
    };

    const write = async (content: Content | null): Promise<void> => {
        const text = content === null ? null : format.serialize(content);

        if (text === null || !cipher.isEncryptionAvailable()) {
            // Also for a secret that stays in memory, or the next start would read the one it replaced.
            await removeSecret(path);
            held = text;

            return;
        }

        const encrypted = cipher.encryptString(text);

        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeAtomic(path, encrypted, 0o600, { durable: true });
        held = null;
    };

    return {
        read: () => queues.run(path, read),
        write: (content) => queues.run(path, () => write(content)),
        update: (change) => queues.run(path, async () => write(change(await read())))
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
 * when it is something else, which makes the file unreadable.
 */
export function createJsonSecretFile<Content>(path: string, cipher: SecretCipher, parse: (value: unknown) => Content): SecretFile<Content> {
    return secretFileOf(path, cipher, { parse: (text) => parse(JSON.parse(text)), serialize: (content) => JSON.stringify(content) });
}
