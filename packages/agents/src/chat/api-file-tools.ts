import { constants, type Stats } from 'node:fs';
import { lstat, open, opendir, realpath, stat, unlink, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join, matchesGlob, relative } from 'node:path';
import { climbsOut } from '@adecore/utils/path';
import type { ApiToolCall, ApiToolResult } from './api-tools.ts';

/* The most one tool answers the model with. */
export const MAX_OUTPUT_BYTES = 6000;
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_PATH_LENGTH = 1024;
/* The last line `read_file` can start at. */
export const MAX_READ_OFFSET = 100_000;
const VISIBLE_DOTFILES = new Set(['.gitignore', '.gitattributes', '.editorconfig']);
const PROTECTED_NAMES = /^(?:credentials?(?:\..*)?|secrets?(?:\..*)?|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*\.(?:pem|key|p12|pfx|keystore))$/i;

// What a build or a package manager writes, which a search skips by name. A hidden folder is skipped as hidden already.
const BUILD_OUTPUT = new Set([
    'node_modules',
    'bower_components',
    'vendor',
    'dist',
    'build',
    'out',
    'target',
    'DerivedData',
    'xcuserdata',
    'Pods',
    '__pycache__',
    'venv',
    'coverage'
]);

export function permittedName(name: string): boolean {
    return (!name.startsWith('.') || VISIBLE_DOTFILES.has(name)) && !PROTECTED_NAMES.test(name);
}

type FileCall = Extract<ApiToolCall, { name: 'list_files' | 'read_file' | 'search_files' | 'edit_file' | 'write_file' }>;
interface CheckedPath {
    root: string;
    target: string;
    path: string;
}

/* The names a path goes through; throws for a path the tools refuse whatever is on disk. */
function permittedParts(path: string): string[] {
    if (!path || isAbsolute(path) || path.includes('\\') || path.includes('\0') || Buffer.byteLength(path) > MAX_PATH_LENGTH) {
        throw new Error(`Use a relative project path of at most ${MAX_PATH_LENGTH} bytes.`);
    }
    const parts = path.split('/').filter((part) => part !== '' && part !== '.');
    if (parts.some((part) => part === '..' || !permittedName(part))) {
        throw new Error('Parent traversal, hidden state, and credential files are unavailable.');
    }
    return parts;
}

async function checkedPath(cwd: string, path: string, signal?: AbortSignal, create = false): Promise<CheckedPath> {
    signal?.throwIfAborted();
    const parts = permittedParts(path);
    const root = await realpath(cwd);
    let target = root;
    for (const [index, part] of parts.entries()) {
        target = join(target, part);
        if (create && index === parts.length - 1) {
            break;
        }
        if ((await lstat(target)).isSymbolicLink()) {
            throw new Error('Symbolic links are not supported.');
        }
    }
    await verifyPath(root, create ? dirname(target) : target);
    signal?.throwIfAborted();
    return { root, target, path: parts.join('/') || '.' };
}

export async function verifyPath(root: string, target: string): Promise<void> {
    const resolved = await realpath(target);
    const local = relative(root, resolved);
    if (climbsOut(local) || resolved !== target) {
        throw new Error('The path changed or leaves the project folder.');
    }
}

function sameFile(before: Stats, after: Stats): boolean {
    return (
        before.dev === after.dev &&
        before.ino === after.ino &&
        before.size === after.size &&
        before.mtimeMs === after.mtimeMs &&
        before.ctimeMs === after.ctimeMs
    );
}

function textFromBytes(bytes: Uint8Array): string {
    if (bytes.some((byte) => (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127)) {
        throw new Error('Binary files are unavailable.');
    }
    // The byte order mark stays, so an edit writes it back.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

function withoutByteOrderMark(text: string): string {
    return text.replace(/^\uFEFF/, '');
}

function withLineFeeds(text: string): string {
    return text.replace(/\r\n/g, '\n');
}

async function readOpened(handle: FileHandle, signal?: AbortSignal): Promise<{ text: string; metadata: Stats }> {
    const before = await handle.stat();
    if (!before.isFile() || before.size > MAX_FILE_BYTES) {
        throw new Error('Only regular text files of at most 256 KiB are available.');
    }
    const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0) {
            break;
        }
        length += bytesRead;
    }
    if (length > MAX_FILE_BYTES || !sameFile(before, await handle.stat())) {
        throw new Error('The file changed during the read or exceeds 256 KiB.');
    }
    signal?.throwIfAborted();
    return { text: textFromBytes(buffer.subarray(0, length)), metadata: before };
}

async function readSnapshot(checked: CheckedPath, signal?: AbortSignal): Promise<{ text: string; metadata: Stats }> {
    const handle = await open(checked.target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const snapshot = await readOpened(handle, signal);
        await verifyPath(checked.root, checked.target);
        if (!sameFile(snapshot.metadata, await stat(checked.target))) {
            throw new Error('The file changed during the read.');
        }
        signal?.throwIfAborted();
        return snapshot;
    } finally {
        await handle.close();
    }
}

async function listFiles(cwd: string, path: string, signal?: AbortSignal): Promise<string> {
    const checked = await checkedPath(cwd, path, signal);
    const directory = await opendir(checked.target);
    const entries: Array<{ name: string; kind: 'directory' | 'file' }> = [];
    let truncated = false;
    let scanned = 0;
    // A running byte count, so no entry is stringified twice: the empty reply, the entries so far and one comma between each.
    const envelopeBytes = Buffer.byteLength(JSON.stringify({ path: checked.path, entries: [], truncated: false }));
    let entryBytes = 0;
    for await (const entry of directory) {
        signal?.throwIfAborted();
        if (++scanned > 1000) {
            truncated = true;
            break;
        }
        if (!permittedName(entry.name) || (!entry.isFile() && !entry.isDirectory())) {
            continue;
        }
        const next = { name: entry.name, kind: entry.isDirectory() ? ('directory' as const) : ('file' as const) };
        const nextBytes = Buffer.byteLength(JSON.stringify(next));
        if (entries.length === 40 || envelopeBytes + entryBytes + entries.length + nextBytes > MAX_OUTPUT_BYTES) {
            truncated = true;
            break;
        }
        entries.push(next);
        entryBytes += nextBytes;
    }
    await verifyPath(checked.root, checked.target);
    signal?.throwIfAborted();
    entries.sort((left, right) => left.name.localeCompare(right.name));
    return JSON.stringify({ path: checked.path, entries, truncated });
}

function linesOf(text: string): string[] {
    const plain = withLineFeeds(withoutByteOrderMark(text));
    const lines = plain === '' ? [] : plain.split('\n');
    if (plain.endsWith('\n')) {
        lines.pop();
    }
    return lines;
}

/* What `read_file` answers for the lines from `offset` up to `end`. */
function pageOf(path: string, lines: readonly string[], offset: number, end: number): string {
    return JSON.stringify({
        path,
        offset,
        totalLines: lines.length,
        content: lines.slice(offset, end).join('\n'),
        nextOffset: end < lines.length ? end : null,
        truncated: end < lines.length,
        ...(end < lines.length ? { notice: 'Partial file. Continue Read at nextOffset to read the remaining lines.' } : {})
    });
}

/*
 * Whether `read_file` takes this path and can page through a whole file of these bytes. It refuses a large file, a
 * binary one and a line that fits no answer. Any line may start a page, so each of them has to be a valid offset.
 */
export function readsWhole(path: string, bytes: Uint8Array): boolean {
    if (bytes.length > MAX_FILE_BYTES) {
        return false;
    }
    try {
        permittedParts(path);
        const lines = linesOf(textFromBytes(bytes));
        return (
            lines.length - 1 <= MAX_READ_OFFSET && lines.every((_line, index) => Buffer.byteLength(pageOf(path, lines, index, index + 1)) <= MAX_OUTPUT_BYTES)
        );
    } catch {
        return false;
    }
}

async function readFile(cwd: string, path: string, offset: number, limit = 100, signal?: AbortSignal): Promise<string> {
    const checked = await checkedPath(cwd, path, signal);
    const snapshot = await readSnapshot(checked, signal);
    const lines = linesOf(snapshot.text);
    if (offset > lines.length) {
        throw new Error(`The line offset exceeds the file's ${lines.length} lines.`);
    }
    let end = Math.min(offset + limit, lines.length);
    const result = () => pageOf(checked.path, lines, offset, end);
    while (Buffer.byteLength(result()) > MAX_OUTPUT_BYTES && end > offset) {
        end--;
    }
    if (end === offset && offset < lines.length) {
        throw new Error(`This line exceeds the ${MAX_OUTPUT_BYTES}-byte tool output limit.`);
    }
    signal?.throwIfAborted();
    return result();
}

interface IgnoreRule {
    base: string;
    pattern: string;
    basenameOnly: boolean;
}

async function readIgnores(cwd: string, path: string, signal?: AbortSignal): Promise<IgnoreRule[]> {
    try {
        const checked = await checkedPath(cwd, path === '.' ? '.gitignore' : `${path}/.gitignore`, signal);
        const { text } = await readSnapshot(checked, signal);
        if (Buffer.byteLength(text) > 8192) {
            return [];
        }
        // Conservatively keep exclusions: negated rules never reopen a path for this bounded search.
        return text
            .split(/\r?\n/)
            .slice(0, 200)
            .flatMap((line) => {
                const pattern = line.trim();
                if (!pattern || pattern.startsWith('#') || pattern.startsWith('!') || pattern.includes('\\')) {
                    return [];
                }
                const normalized = pattern.replace(/^\//, '').replace(/\/$/, '');
                return [
                    {
                        base: path === '.' ? '' : `${path}/`,
                        pattern: normalized,
                        basenameOnly: !normalized.includes('/') && !pattern.startsWith('/')
                    }
                ];
            });
    } catch {
        signal?.throwIfAborted();
        return [];
    }
}

async function searchFiles(cwd: string, call: Extract<FileCall, { name: 'search_files' }>, signal?: AbortSignal): Promise<string> {
    if (!call.query || Buffer.byteLength(call.query) > 1024) {
        throw new Error('Use a nonempty literal query of at most 1024 bytes.');
    }
    const start = await checkedPath(cwd, call.path, signal);
    const filter = call.glob || null;
    const matches: Array<{ path: string; line: number; text: string }> = [];
    // They hold for what the search finds, never for the start itself: a folder named outright is searched, as `read_file` reads an ignored file.
    const startRules = await readIgnores(cwd, '.', signal);
    const parts = start.path.split('/');
    for (let depth = 1; depth < parts.length; depth++) {
        startRules.push(...(await readIgnores(cwd, parts.slice(0, depth).join('/'), signal)));
    }
    const queue = [{ path: start.path, depth: 0, rules: startRules }];
    let scanned = 0;
    let files = 0;
    let bytes = 0;
    let truncated = false;
    let skipped = 0;
    let matchBytes = 0;
    search: while (queue.length > 0) {
        signal?.throwIfAborted();
        const current = queue.shift()!;
        const checked = await checkedPath(cwd, current.path, signal);
        const rules = current.path === '.' ? current.rules : [...current.rules, ...(await readIgnores(cwd, current.path, signal))];
        const directory = await opendir(checked.target);
        for await (const entry of directory) {
            signal?.throwIfAborted();
            if (++scanned > 2000 || files >= 200 || bytes >= 4 * 1024 * 1024) {
                truncated = true;
                break search;
            }
            const path = current.path === '.' ? entry.name : `${current.path}/${entry.name}`;
            if (
                !permittedName(entry.name) ||
                BUILD_OUTPUT.has(entry.name) ||
                rules.some((rule) => path.startsWith(rule.base) && matchesGlob(rule.basenameOnly ? entry.name : path.slice(rule.base.length), rule.pattern))
            ) {
                continue;
            }
            if (entry.isDirectory()) {
                if (current.depth < 8) {
                    queue.push({ path, depth: current.depth + 1, rules });
                } else {
                    truncated = true;
                }
                continue;
            }
            if (
                !entry.isFile() ||
                (filter && !matchesGlob(relative(start.target, join(checked.target, entry.name)), filter) && !matchesGlob(entry.name, filter))
            ) {
                continue;
            }
            files++;
            let text: string;
            try {
                const snapshot = await readSnapshot(await checkedPath(cwd, path, signal), signal);
                text = withoutByteOrderMark(snapshot.text);
                bytes += snapshot.metadata.size;
            } catch {
                signal?.throwIfAborted();
                skipped++;
                continue;
            }
            for (const [index, line] of text.split(/\r?\n/).entries()) {
                const found = line.indexOf(call.query);
                if (found < 0) {
                    continue;
                }
                const next = { path, line: index + 1, text: line.slice(Math.max(0, found - 60), found + 180) };
                // The counters change length as they grow, so the envelope is measured again for each match.
                const envelopeBytes = Buffer.byteLength(JSON.stringify({ matches: [], truncated: false, scannedFiles: files, skippedFiles: skipped }));
                const nextBytes = Buffer.byteLength(JSON.stringify(next));
                if (matches.length >= 30 || envelopeBytes + matchBytes + matches.length + nextBytes > MAX_OUTPUT_BYTES - 100) {
                    truncated = true;
                    break search;
                }
                matches.push(next);
                matchBytes += nextBytes;
            }
        }
        await verifyPath(checked.root, checked.target);
    }
    signal?.throwIfAborted();
    return JSON.stringify({ matches, truncated, scannedFiles: files, skippedFiles: skipped });
}

async function writeFile(cwd: string, call: Extract<FileCall, { name: 'write_file' }>, signal?: AbortSignal): Promise<ApiToolResult> {
    const bytes = Buffer.from(call.content);
    textFromBytes(bytes);
    const checked = await checkedPath(cwd, call.path, signal, true);
    // O_EXCL makes an intervening file or symlink a refusal, never an overwrite.
    const handle = await open(checked.target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    try {
        await verifyPath(checked.root, dirname(checked.target));
        signal?.throwIfAborted();
        await handle.writeFile(bytes);
    } catch (error) {
        const opened = await handle.stat();
        const named = await lstat(checked.target).catch(() => null);
        if (named?.dev === opened.dev && named.ino === opened.ino) {
            await unlink(checked.target);
        }
        throw error;
    } finally {
        await handle.close();
    }
    return {
        output: JSON.stringify({ path: checked.path, created: true, bytes: bytes.length }),
        failed: false,
        changes: [{ path: checked.path, kind: 'add', diff: '' }]
    };
}

/* Where an offset into `shown`, the text as `read_file` shows it, falls in the file's own `text`. */
function offsetInFile(text: string, shown: string, offset: number): number {
    const passed = shown.slice(0, offset).split('\n').length - 1;
    const breaks = text.match(/\r?\n/g) ?? [];

    return offset + breaks.slice(0, passed).filter((lineBreak) => lineBreak === '\r\n').length;
}

function lineBreakIn(text: string): string | undefined {
    return /\r?\n/.exec(text)?.[0];
}

async function editFile(cwd: string, call: Extract<FileCall, { name: 'edit_file' }>, signal?: AbortSignal): Promise<ApiToolResult> {
    const checked = await checkedPath(cwd, call.path, signal);
    const snapshot = await readSnapshot(checked, signal);
    const { text } = snapshot;
    const shown = withLineFeeds(text);
    const wanted = withLineFeeds(call.oldText);
    const index = shown.indexOf(wanted);
    if (index < 0 || shown.indexOf(wanted, index + 1) >= 0) {
        return {
            output: 'Edit rejected: oldText must match exactly once. No file was changed. Read the file again and copy a short unique passage exactly, preserving heading markers, spaces, and real line breaks. Then submit a corrected Edit.',
            failed: true
        };
    }
    const start = offsetInFile(text, shown, index);
    const end = offsetInFile(text, shown, index + wanted.length);
    const lineBreak = lineBreakIn(text.slice(start, end)) ?? lineBreakIn(text);
    const replacement = lineBreak === undefined ? call.newText : call.newText.replace(/\r?\n/g, lineBreak);
    const next = text.slice(0, start) + replacement + text.slice(end);
    const bytes = Buffer.from(next);
    if (bytes.length > MAX_FILE_BYTES) {
        throw new Error('Edited text files are limited to 256 KiB.');
    }
    textFromBytes(bytes);
    const handle = await open(checked.target, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const current = await readOpened(handle, signal);
        await verifyPath(checked.root, checked.target);
        const named = await stat(checked.target);
        if (current.metadata.nlink !== 1 || !sameFile(snapshot.metadata, current.metadata) || !sameFile(current.metadata, named) || current.text !== text) {
            throw new Error('The file changed or has multiple hard links. Read it again before editing.');
        }
        signal?.throwIfAborted();
        // Use the checked descriptor so a swapped final name cannot redirect the write.
        await handle.writeFile(bytes);
        await handle.truncate(bytes.length);
    } finally {
        await handle.close();
    }
    return {
        output: JSON.stringify({ path: checked.path, replaced: 1, bytes: bytes.length }),
        failed: false,
        changes: [{ path: checked.path, kind: 'update', diff: '' }]
    };
}

export async function executeApiFileTool(cwd: string, call: FileCall, signal?: AbortSignal): Promise<ApiToolResult> {
    switch (call.name) {
        case 'list_files':
            return { output: await listFiles(cwd, call.path, signal), failed: false };
        case 'read_file':
            return { output: await readFile(cwd, call.path, call.offset, call.limit, signal), failed: false };
        case 'search_files':
            return { output: await searchFiles(cwd, call, signal), failed: false };
        case 'write_file':
            return writeFile(cwd, call, signal);
        case 'edit_file':
            return editFile(cwd, call, signal);
    }
}
