import { join } from 'node:path';
import { clipText } from '@adecore/agent-contracts';
import { hasErrorCode } from '@adecore/utils/errors';
import { isRecord } from '@adecore/utils/record';
import { isForkOrSubagent } from '../usage/readers/codex.ts';
import { claudeProjectSlug, spokenLine, spokenText } from './claude-transcript.ts';

/* What the listing may do to the file system; a fake in tests, `node:fs` in a host. */
export interface SessionFs {
    /* The names in a folder; empty when it is not there, and a rejection when it cannot be read. */
    readdir(path: string): Promise<string[]>;
    stat(path: string): Promise<{ mtimeMs: number } | null>;
    /* The first `maxBytes` of a file as text, decompressed for a `.zst` one; the last line may be cut short. */
    readHead(path: string, maxBytes: number): Promise<string>;
}

/* A conversation a CLI keeps on disk, started outside the app that lists it. */
export interface ExternalSession {
    provider: 'claude' | 'codex';
    sessionId: string;
    /* The first thing the person said, on one line. */
    title: string;
    updatedAt: number;
    cwd: string;
}

const TITLE_LENGTH = 120;
// Claude writes hook output and attachments ahead of the first prompt, and Codex its instructions.
const HEAD_BYTES = 256 * 1024;
const CLAUDE_MAX_FILES = 200;

function titleOf(text: string): string {
    return clipText(text.replace(/\s+/g, ' ').trim(), TITLE_LENGTH);
}

function records(head: string): Array<Record<string, unknown>> {
    const lines = head.split('\n');

    // The head ends wherever the byte limit fell, so its last line may not parse.
    return lines.flatMap((line) => {
        if (line === '') {
            return [];
        }

        try {
            const parsed: unknown = JSON.parse(line);

            return isRecord(parsed) ? [parsed] : [];
        } catch {
            return [];
        }
    });
}

/* The records in the head of a transcript; none for a file that went since its folder was read, or that cannot be read. */
async function headRecords(path: string, fs: SessionFs): Promise<Array<Record<string, unknown>>> {
    try {
        return records(await fs.readHead(path, HEAD_BYTES));
    } catch {
        return [];
    }
}

function claudePrompt(entry: Record<string, unknown>): string | null {
    if (entry.type !== 'user' || entry.isSidechain === true) {
        return null;
    }

    const message = isRecord(entry.message) ? entry.message : {};
    const said = spokenText(message.content);

    return said !== null && spokenLine(entry, said) ? said : null;
}

/*
 * The conversations Claude Code kept for a folder, newest first. Only the folder's own directory is
 * read, and only the `.jsonl` files in it, so the transcripts of subagents in `<session>/subagents` stay out.
 * A file without a prompt somebody said is no conversation.
 */
export async function listClaudeSessions({ projectsDir, folder, fs }: { projectsDir: string; folder: string; fs: SessionFs }): Promise<ExternalSession[]> {
    const dir = join(projectsDir, claudeProjectSlug(folder));
    const names = (await fs.readdir(dir)).filter((name) => name.endsWith('.jsonl'));
    const stats = await Promise.all(names.map(async (name) => ({ name, stat: await fs.stat(join(dir, name)) })));

    const newest = stats
        .flatMap(({ name, stat }) => (stat === null ? [] : [{ name, mtimeMs: stat.mtimeMs }]))
        .sort((left, right) => right.mtimeMs - left.mtimeMs)
        .slice(0, CLAUDE_MAX_FILES);

    const sessions: ExternalSession[] = [];

    for (const { name, mtimeMs } of newest) {
        const prompt = (await headRecords(join(dir, name), fs)).map(claudePrompt).find((said) => said !== null);

        if (prompt !== undefined) {
            sessions.push({ provider: 'claude', sessionId: name.slice(0, -'.jsonl'.length), title: titleOf(prompt), updatedAt: mtimeMs, cwd: folder });
        }
    }

    return sessions;
}

// What Codex writes as a user message without the person typing it: the outcome of a `/review`, a `!` command, its own context.
const CODEX_WRAPPER_TAGS = 'user_action|user_shell_command|environment_context|user_instructions|turn_aborted|subagent_notification';
const CODEX_WRAPPER = new RegExp(`^\\s*<(${CODEX_WRAPPER_TAGS})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>`);
const CODEX_WRAPPER_OPEN = new RegExp(`^\\s*<(?:${CODEX_WRAPPER_TAGS})[\\s>]`);
// Codex labels an attached image with an `<image name=[Image #1] path="...">` before it and an `</image>` after it.
const CODEX_IMAGE_LABEL = /^\s*<\/?image(?:\s[^>]*)?>/;

/* What the person asked in a Codex user message, with the wrappers and image labels in front of it taken off. */
function codexRequest(message: string): string {
    let rest = message;

    for (;;) {
        const next = rest.replace(CODEX_WRAPPER, '').replace(CODEX_IMAGE_LABEL, '');

        if (next === rest) {
            // A wrapper that never closes, as when the head of the file ends inside it, holds no request either.
            return CODEX_WRAPPER_OPEN.test(rest) ? '' : rest.trim();
        }

        rest = next;
    }
}

function codexPrompt(entry: Record<string, unknown>): string | null {
    const payload = isRecord(entry.payload) ? entry.payload : null;

    if (payload === null || entry.type !== 'event_msg' || payload.type !== 'user_message' || typeof payload.message !== 'string') {
        return null;
    }

    const request = codexRequest(payload.message);

    return request === '' ? null : request;
}

/* The newest names first; the folders are named by year, month and day, and the files by when they began. */
function newestFirst(names: string[]): string[] {
    return [...names].sort().reverse();
}

/* Codex compresses older rollouts to `.jsonl.zst`; one still beside its plain copy is the same rollout. */
function rolloutNames(names: string[]): string[] {
    const plain = new Set(names.filter((name) => name.endsWith('.jsonl')));

    return names.filter(
        (name) => name.startsWith('rollout-') && (name.endsWith('.jsonl') || (name.endsWith('.jsonl.zst') && !plain.has(name.slice(0, -'.zst'.length))))
    );
}

async function rolloutFiles(sessionsDir: string, fs: SessionFs, max: number): Promise<string[]> {
    const files: string[] = [];
    // One folder below the root that cannot be read costs its own sessions, not those of the whole account.
    const namesIn = (...folders: string[]): Promise<string[]> => fs.readdir(join(sessionsDir, ...folders)).catch(() => []);

    for (const year of newestFirst(await fs.readdir(sessionsDir))) {
        for (const month of newestFirst(await namesIn(year))) {
            for (const day of newestFirst(await namesIn(year, month))) {
                const names = newestFirst(rolloutNames(await namesIn(year, month, day)));

                for (const name of names) {
                    files.push(join(sessionsDir, year, month, day, name));

                    if (files.length >= max) {
                        return files;
                    }
                }
            }
        }
    }

    return files;
}

/*
 * The conversations Codex kept for a folder, newest first, out of the newest `maxFiles` rollouts. A
 * rollout counts when its first line, the session's metadata, names this folder and is no fork or subagent.
 */
export async function listCodexSessions({
    sessionsDir,
    folder,
    fs,
    maxFiles = 400
}: {
    sessionsDir: string;
    folder: string;
    fs: SessionFs;
    maxFiles?: number;
}): Promise<ExternalSession[]> {
    const sessions: ExternalSession[] = [];

    for (const path of await rolloutFiles(sessionsDir, fs, maxFiles)) {
        const entries = await headRecords(path, fs);
        const meta = entries[0];
        const payload = meta?.type === 'session_meta' && isRecord(meta.payload) ? meta.payload : null;

        if (payload === null || payload.cwd !== folder || typeof payload.id !== 'string' || isForkOrSubagent(payload)) {
            continue;
        }

        const prompt = entries.map(codexPrompt).find((said) => said !== null);

        if (prompt === undefined) {
            continue;
        }

        const stat = await fs.stat(path);
        sessions.push({ provider: 'codex', sessionId: payload.id, title: titleOf(prompt), updatedAt: stat?.mtimeMs ?? 0, cwd: folder });
    }

    return sessions;
}

/* A `node:fs` behind the seam, for a host that lists the real thing. */
export async function nodeSessionFs(): Promise<SessionFs> {
    const { readdir, stat, open } = await import('node:fs/promises');
    const { readBytes } = await import('../usage/file-bytes.ts');

    return {
        readdir: async (path) => {
            try {
                return await readdir(path);
            } catch (e) {
                // ENOTDIR is a stray file, such as `.DS_Store`, between the folders of Codex.
                if (hasErrorCode(e, 'ENOENT', 'ENOTDIR')) {
                    return [];
                }

                throw e;
            }
        },
        stat: async (path) => stat(path).catch(() => null),
        readHead: async (path, maxBytes) => {
            if (!path.endsWith('.zst')) {
                const handle = await open(path, 'r');

                try {
                    const buffer = Buffer.alloc(maxBytes);
                    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);

                    return buffer.subarray(0, bytesRead).toString('utf8');
                } finally {
                    await handle.close();
                }
            }

            const chunks: Uint8Array[] = [];
            let length = 0;

            // Leaving the loop early closes the file and the decompressor with it.
            for await (const chunk of readBytes(path, 0, true)) {
                chunks.push(chunk);
                length += chunk.length;

                if (length >= maxBytes) {
                    break;
                }
            }

            return Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8');
        }
    };
}
