import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { climbsOut } from '@adecore/utils/path';
import { MAX_FILE_BYTES, permittedName, readsWhole, verifyPath } from './api-file-tools.ts';

const FILES = ['AGENTS.md', 'CLAUDE.md'];

// The file goes along with every request, so its size is paid each time. Codex stops at the same size.
const MAX_BYTES = 32 * 1024;

/* What the project tells every agent, for the system prompt; null when it says nothing. `hasTools` says whether the model can read the rest of a long file. */
export async function readProjectInstructions(cwd: string, hasTools: boolean): Promise<string | null> {
    for (const name of FILES) {
        const found = await readInstructions(cwd, name, hasTools).catch(() => null);

        if (found !== null) {
            return found;
        }
    }

    return null;
}

async function readInstructions(cwd: string, name: string, hasTools: boolean): Promise<string | null> {
    const root = await realpath(cwd);
    const path = await realpath(join(root, name));
    const local = relative(root, path);

    // One name often links to the other. A link to anywhere the file tools refuse would send that file to the API.
    if (climbsOut(local) || !local.split(sep).every(permittedName)) {
        return null;
    }

    const { text, cut, bytes } = await readStart(root, path);

    if (text.trim() === '') {
        return null;
    }

    const file = local.split(sep).join('/');
    const more = cut && hasTools && readsWhole(file, bytes) ? ` Read the rest of ${file} with read_file.` : '';

    return [`The project's instructions, from ${file}:`, text.trim(), ...(cut ? [`This is the first ${MAX_BYTES / 1024} KiB.${more}`] : [])].join('\n\n');
}

/* The text that goes in the prompt, and the bytes of the file as far as `read_file` would take them, plus one when there are more. */
async function readStart(root: string, path: string): Promise<{ text: string; cut: boolean; bytes: Uint8Array }> {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

    try {
        const opened = await handle.stat();

        if (!opened.isFile()) {
            throw new Error('The instructions are not a file.');
        }

        const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
        let bytesRead = 0;

        // One read may return less than there is, on a network drive for one.
        while (bytesRead < buffer.length) {
            const read = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);

            if (read.bytesRead === 0) {
                break;
            }

            bytesRead += read.bytesRead;
        }

        const cut = bytesRead > MAX_BYTES;

        // The path was checked before it was opened, and what was read has to be what the check saw.
        await verifyPath(root, path);
        const now = await stat(path);

        if (now.dev !== opened.dev || now.ino !== opened.ino) {
            throw new Error('The instructions changed during the read.');
        }

        // As a stream, the decoder leaves out a character the cut went through instead of failing on it.
        const bytes = buffer.subarray(0, bytesRead);
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, MAX_BYTES), { stream: cut });

        // UTF-16 without a byte order mark decodes as UTF-8 with a NUL beside every letter.
        if (bytes.includes(0)) {
            throw new Error('The instructions are not text.');
        }

        return { text, cut, bytes };
    } finally {
        await handle.close();
    }
}
