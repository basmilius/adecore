import { createHash, type Hash } from 'node:crypto';
import { open, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import type { UsageProvider, UsageRoot } from '@adecore/agent-contracts';
import { isNotFound } from '@adecore/utils/errors';
import { errorText } from '../error-text.ts';
import { readBytes } from './file-bytes.ts';
import type { FileUsage } from './history-file.ts';
import { claudeMightCarryUsage, parseClaudeLine } from './readers/claude.ts';
import { codexMightCarryUsage, createCodexState, parseCodexLine, type CodexParserState } from './readers/codex.ts';
import { GROK_USAGE_FILE, parseGrokUsage } from './readers/grok.ts';
import { hostLogMightCarryUsage, parseHostUsageLine } from './readers/host-log.ts';
import { foldByKey, type UsageRecord } from './record.ts';
import { usageRoots, type UsageRootPath } from './roots.ts';
import type { ScanState } from './scan-state.ts';
import { UsageStore } from './usage-store.ts';

const HASH_CHUNK_BYTES = 65536;
const CODEX_PARSER_VERSION = 4;
const NEWLINE = 0x0a;

async function hashPrefix(path: string, length: number, hash: Hash): Promise<Hash> {
    const handle = await open(path, 'r');

    try {
        const chunk = Buffer.alloc(Math.min(length, HASH_CHUNK_BYTES));
        let offset = 0;

        while (offset < length) {
            const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, length - offset), offset);

            if (bytesRead === 0) {
                break;
            }

            hash.update(chunk.subarray(0, bytesRead));
            offset += bytesRead;
        }

        return hash;
    } finally {
        await handle.close();
    }
}

interface LineRead {
    /* The bytes of every whole line, newlines included. */
    consumed: number;
    /* What follows the last newline: a line still being written. */
    rest: string;
}

/*
 * Hands every whole line of a byte stream to `onLine` and hashes it with its newline, holding no more
 * than a chunk and the line it is in. Lines are split on the byte, which never occurs inside a UTF-8 sequence.
 */
export async function forEachLine(chunks: AsyncIterable<Uint8Array>, hash: Hash, onLine: (line: string) => void): Promise<LineRead> {
    let consumed = 0;
    let pending: Buffer[] = [];

    for await (const piece of chunks) {
        const chunk = Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength);
        let start = 0;
        let newline = chunk.indexOf(NEWLINE, start);

        while (newline !== -1) {
            const end = newline + 1;
            const line = pending.length === 0 ? chunk.subarray(start, end) : Buffer.concat([...pending, chunk.subarray(start, end)]);
            pending = [];
            hash.update(line);
            consumed += line.length;
            onLine(line.toString('utf8', 0, line.length - 1));
            start = end;
            newline = chunk.indexOf(NEWLINE, start);
        }

        if (start < chunk.length) {
            // A copy: the stream may hand the same memory out again for its next chunk.
            pending.push(Buffer.from(chunk.subarray(start)));
        }
    }

    return { consumed, rest: Buffer.concat(pending).toString('utf8') };
}

/* Covers every committed byte, since a transcript can be rewritten after an unchanged session header. */
function headOf(hash: Hash): string {
    // Older indexes hashed only the first 4 KB; they cannot establish that the rest stayed unchanged.
    return `sha256:${hash.copy().digest('base64')}`;
}

export interface ScanReport {
    at: number;
    files: number;
    changedFiles: number;
    durationMs: number;
    roots: UsageRoot[];
}

interface ParsedFile {
    records: UsageRecord[];
    tail: UsageRecord[];
    offset: number;
    codex: CodexParserState | null;
}

/* A log of lines for every provider but Grok, which keeps one JSON file per session that it rewrites whole. */
function readsWhole(provider: UsageProvider): boolean {
    return provider === 'grok';
}

function isUsageFile(provider: UsageProvider, name: string): boolean {
    return readsWhole(provider) ? name === GROK_USAGE_FILE : keyOf(name, provider).endsWith('.jsonl');
}

/* A compressed Codex session is the same transcript as the plain one it was, so both count under one path. */
function keyOf(path: string, provider: UsageProvider): string {
    return provider === 'codex' && path.endsWith('.jsonl.zst') ? path.slice(0, -4) : path;
}

/* The folders a scan reads by themselves, whatever links to them, and the real path of every folder read so far. */
interface ScannedFolders {
    readonly own: readonly string[];
    readonly walked: Set<string>;
}

async function scannedFolders(roots: readonly UsageRootPath[]): Promise<ScannedFolders> {
    const paths = roots.flatMap((root) => [root.path, archiveOf(root)]).filter((path) => path !== null);
    const real = await Promise.all(paths.map((path) => realpath(path).catch(() => null)));

    return { own: real.filter((path) => path !== null), walked: new Set() };
}

/*
 * Every usage file under `dir`, linked folders included. The folders that are no link are walked first, so a
 * link to one of them, to a folder above or into another root is not read a second time under another name.
 */
async function listUsageFiles(dir: string, provider: UsageProvider, { own, walked }: ScannedFolders): Promise<string[]> {
    const out: string[] = [];
    const links: string[] = [];

    const walk = async (folder: string, linked: boolean): Promise<void> => {
        let entries;

        try {
            const real = await realpath(folder);

            if (linked && (walked.has(real) || own.some((path) => real === path || real.startsWith(path + sep)))) {
                return;
            }

            walked.add(real);
            entries = await readdir(folder, { withFileTypes: true });
        } catch {
            // A directory that cannot be read is one the scan walks past; the root itself reports status.
            return;
        }

        for (const entry of entries) {
            const path = join(folder, entry.name);

            if (entry.isDirectory()) {
                await walk(path, linked);
            } else if (entry.isSymbolicLink()) {
                links.push(path);
            } else if (entry.isFile() && isUsageFile(provider, entry.name)) {
                out.push(path);
            }
        }
    };

    await walk(dir, false);

    // Walking a link may find further links, which the loop reaches as they are added.
    for (const link of links) {
        try {
            if ((await stat(link)).isDirectory()) {
                await walk(link, true);
            }
        } catch {
            // A link to nothing.
        }
    }

    return out;
}

/* The date in the name of a rollout is the folder Codex keeps it in under `sessions`. */
const ROLLOUT_DAY = /^rollout-(\d{4})-(\d{2})-(\d{2})T/;

/* Codex moves a session it archives out of `sessions` into a flat folder beside it. */
function archiveOf(root: UsageRootPath): string | null {
    const archives = root.provider === 'codex' && root.format === undefined && basename(root.path) === 'sessions';

    return archives ? join(dirname(root.path), 'archived_sessions') : null;
}

/* An archived file counts under the path it had before, so one that moved counts once, whichever way it went. */
async function listArchivedFiles(root: UsageRootPath, folders: ScannedFolders): Promise<Map<string, string>> {
    const keys = new Map<string, string>();
    const archive = archiveOf(root);

    if (archive === null) {
        return keys;
    }

    for (const path of await listUsageFiles(archive, root.provider, folders)) {
        const name = basename(path);
        const day = ROLLOUT_DAY.exec(name);
        keys.set(path, keyOf(day === null ? path : join(root.path, day[1]!, day[2]!, day[3]!, name), root.provider));
    }

    return keys;
}

function parseLine(raw: string, provider: UsageProvider, codex: CodexParserState | null, format: UsageRootPath['format']): UsageRecord | null {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;

    if (line === '') {
        return null;
    }

    if (provider === 'claude' || format === 'claude') {
        const record = claudeMightCarryUsage(line) ? parseClaudeLine(line) : null;

        return record === null || record.provider === provider ? record : { ...record, provider };
    }

    if (provider === 'codex') {
        return codex !== null && codexMightCarryUsage(line) ? parseCodexLine(line, codex) : null;
    }

    // Claude Code and Codex write transcripts of their own, Grok a file read whole; every other provider is a log its host keeps.
    return hostLogMightCarryUsage(line) ? parseHostUsageLine(line, provider) : null;
}

/*
 * Reads what a file added since the last scan. Only whole lines count towards the offset; the piece
 * after the last newline is a line still being written, so it is parsed for what it is worth and
 * read again next time. The Codex state is snapshotted before that tail for the same reason.
 */
async function parseLines(
    chunks: AsyncIterable<Uint8Array>,
    hash: Hash,
    provider: UsageProvider,
    from: number,
    state: CodexParserState | null,
    format: UsageRootPath['format']
): Promise<ParsedFile> {
    const codex = provider === 'codex' ? (state ?? createCodexState()) : null;
    const records: UsageRecord[] = [];

    const read = await forEachLine(chunks, hash, (line) => {
        const record = parseLine(line, provider, codex, format);

        if (record !== null) {
            records.push(record);
        }
    });

    const committed = codex === null ? null : structuredClone(codex);
    const tail = parseLine(read.rest, provider, codex, format);

    return { records, tail: tail === null ? [] : [tail], offset: from + read.consumed, codex: committed };
}

export interface UsageScannerOptions {
    /* The account of every session the host knows ran, by `<provider>\0<sessionId>`, the default one under its kind. */
    sessionAccounts?: () => ReadonlyMap<string, string>;
}

type AccountOf = (record: UsageRecord) => string | undefined;

/*
 * The account a record of a root belongs to, as a record keeps it (absent for the default account):
 * the one account that writes there, else the one the host knows ran the session, else the
 * default account of the CLI, which is the only one a session nobody started through the host ran under.
 */
function accountResolver(root: UsageRootPath, sessionAccounts: () => ReadonlyMap<string, string>): AccountOf {
    const accounts = root.accounts ?? [root.provider];

    const stored = (id: string): string | undefined => (id === root.provider ? undefined : id);

    if (accounts.length === 1) {
        const only = stored(accounts[0]!);

        return () => only;
    }

    const fallback = accounts.includes(root.provider) ? root.provider : accounts[0]!;

    return (record) => {
        const ran = sessionAccounts().get(`${root.provider}\0${record.sessionId}`);

        return stored(ran !== undefined && accounts.includes(ran) ? ran : fallback);
    };
}

function withAccount(records: UsageRecord[], accountOf: AccountOf): UsageRecord[] {
    return records.map((record) => {
        const account = accountOf(record);

        return account === undefined ? record : { ...record, account };
    });
}

/*
 * Parses only what a transcript appended since the last scan, and starts a file over once it was
 * rewritten or cut. A deleted transcript keeps its totals, since its usage still happened; only
 * where the scan left it is forgotten.
 */
export class UsageScanner {
    private readonly roots: () => UsageRootPath[];
    private readonly sessionAccounts: () => ReadonlyMap<string, string>;
    private readonly store: UsageStore;
    private loaded = false;

    /* `roots` as a function is asked again on every scan, so an account added since is walked too. */
    constructor(home: string, roots: UsageRootPath[] | (() => UsageRootPath[]) = usageRoots(), options: UsageScannerOptions = {}) {
        this.store = new UsageStore(join(home, 'usage'));
        this.roots = typeof roots === 'function' ? roots : () => roots;
        this.sessionAccounts = options.sessionAccounts ?? (() => new Map());
    }

    /* A history that does not read fails the scan rather than being written over, which would lose what only it holds. */
    private async load(): Promise<void> {
        if (this.loaded) {
            return;
        }

        await this.store.load();
        this.loaded = true;
    }

    /* Whether the history is in memory, which `records` and `parents` read. */
    get holds(): boolean {
        return this.loaded;
    }

    /* Lets go of the history until the next scan reads it again, also of what a load that failed left. Never during a scan. */
    release(): void {
        if (this.store.release()) {
            this.loaded = false;
        }
    }

    async scan(): Promise<ScanReport> {
        const started = Date.now();
        await this.load();
        const roots: UsageRoot[] = [];
        const seen = new Set<string>();
        const asked = this.roots();
        const folders = await scannedFolders(asked);
        let files = 0;
        let changedFiles = 0;
        let sessions: ReadonlyMap<string, string> | null = null;

        const sessionAccounts = (): ReadonlyMap<string, string> => {
            sessions ??= this.sessionAccounts();

            return sessions;
        };

        for (const root of asked) {
            try {
                const info = await stat(root.path);

                if (!info.isDirectory()) {
                    roots.push({ provider: root.provider, path: root.path, status: 'missing', message: null });

                    continue;
                }
            } catch (e) {
                const missing = isNotFound(e);

                roots.push({
                    provider: root.provider,
                    path: root.path,
                    status: missing ? 'missing' : 'failed',
                    message: missing ? null : errorText(e)
                });

                continue;
            }

            let failure: string | null = null;
            const accountOf = accountResolver(root, sessionAccounts);
            const paths = await listUsageFiles(root.path, root.provider, folders);
            const plain = new Set(paths);
            const archived = await listArchivedFiles(root, folders);

            for (const path of [...paths, ...archived.keys()]) {
                const plainPath = keyOf(path, root.provider);

                if (plainPath !== path && plain.has(plainPath)) {
                    continue;
                }

                const key = archived.get(path) ?? plainPath;

                // A session that stands in both folders, or twice in the archive, is counted from the first.
                if (archived.has(path) && seen.has(key)) {
                    continue;
                }

                files += 1;
                seen.add(key);

                try {
                    if (await this.readFileInto(path, key, root.provider, accountOf, root.format)) {
                        changedFiles += 1;
                    }
                } catch (e) {
                    // One unreadable transcript is not the root failing; the count misses only that one.
                    failure ??= errorText(e);
                }
            }

            roots.push({ provider: root.provider, path: root.path, status: failure === null ? 'ok' : 'failed', message: failure });
        }

        // A root that is gone for now costs a read from the start once it is back, which replaces and never adds.
        for (const path of [...this.store.state.keys()]) {
            if (!seen.has(path)) {
                this.store.forget(path);
            }
        }

        await this.store.commit();

        return { at: Date.now(), files, changedFiles, durationMs: Date.now() - started, roots };
    }

    /* Every record the history holds, with the copies one message left in several transcripts folded. */
    records(): readonly UsageRecord[] {
        return this.store.records();
    }

    /* The session that spawned each session that was spawned, as `UsageStore.parents` gives it. */
    parents(): ReadonlyMap<string, string> {
        return this.store.parents();
    }

    private async readFileInto(path: string, key: string, provider: UsageProvider, accountOf: AccountOf, format: UsageRootPath['format']): Promise<boolean> {
        const info = await stat(path);
        const compressed = keyOf(path, provider) !== path;
        const known = this.store.state.get(key);
        const currentParser = provider !== 'codex' || known?.parserVersion === CODEX_PARSER_VERSION;

        if (
            currentParser &&
            known !== undefined &&
            known.provider === provider &&
            (known.compressed ?? false) === compressed &&
            known.size === info.size &&
            known.mtimeMs === info.mtimeMs
        ) {
            return false;
        }

        if (readsWhole(provider)) {
            return this.readWholeInto(path, provider, accountOf, info);
        }

        const appended =
            !compressed &&
            currentParser &&
            known?.compressed !== true &&
            known !== undefined &&
            known.provider === provider &&
            info.size > known.size &&
            known.head?.startsWith('sha256:') === true;

        // A file only counts as grown while it starts the way it did; one rewritten larger is read again from the start.
        const prefix = appended ? await hashPrefix(path, known.offset, createHash('sha256')) : null;
        const grown = prefix !== null && known !== undefined && headOf(prefix) === known.head ? known : null;
        const hash = grown === null || prefix === null ? createHash('sha256') : prefix;
        const from = grown?.offset ?? 0;
        const parsed = await parseLines(readBytes(path, from, compressed), hash, provider, from, grown?.codex ?? null, format);

        const usage: FileUsage = {
            provider,
            records: withAccount(parsed.records, accountOf),
            tail: withAccount(parsed.tail, accountOf),
            ...(parsed.codex?.parentId === undefined ? {} : { parentId: parsed.codex.parentId, sessionId: parsed.codex.sessionId })
        };

        const state: ScanState = {
            provider,
            size: info.size,
            mtimeMs: info.mtimeMs,
            offset: parsed.offset,
            codex: parsed.codex,
            head: headOf(hash),
            ...(provider === 'codex' ? { parserVersion: CODEX_PARSER_VERSION, compressed } : {})
        };

        if (grown === null) {
            // Folding here keeps the streaming copies of one message out of the history entirely.
            this.store.replace(key, { ...usage, records: foldByKey(usage.records) }, state);
        } else {
            this.store.append(key, usage, state);
        }

        return true;
    }

    /*
     * A file rewritten as a whole replaces what the history held of it, so a turn it still lists is never
     * counted twice. One that does not parse, such as one caught halfway through a write, keeps the
     * records it had and is read again on the next scan.
     */
    private async readWholeInto(path: string, provider: UsageProvider, accountOf: AccountOf, info: { size: number; mtimeMs: number }): Promise<boolean> {
        const records = parseGrokUsage(await readFile(path, 'utf8'), path);

        if (records === null) {
            return false;
        }

        const state: ScanState = { provider, size: info.size, mtimeMs: info.mtimeMs, offset: info.size, codex: null, head: null };
        this.store.replace(path, { provider, records: foldByKey(withAccount(records, accountOf)), tail: [] }, state);

        return true;
    }
}
