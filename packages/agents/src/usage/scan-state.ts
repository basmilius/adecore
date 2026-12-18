import { UsageProviderSchema, type UsageProvider } from '@adecore/agent-contracts';
import type { CodexParserState } from './readers/codex.ts';

const STATE_VERSION = 1;

/* Where the scanner left a transcript. All of it can be rebuilt by reading the transcript again. */
export interface ScanState {
    provider: UsageProvider;
    size: number;
    mtimeMs: number;
    /* Just past the last newline that was read, so a file that grew is read from there. */
    offset: number;
    /* What the reader has to remember to carry on halfway through a Codex file. */
    codex: CodexParserState | null;
    /* A versioned hash of all bytes before the offset; absent where an append cannot be verified. */
    head: string | null;
    parserVersion?: number;
    compressed?: boolean;
}

/* The history this state was saved against: the rewrite it belongs to and how far into it. */
interface HistoryMark {
    gen: string;
    bytes: number;
}

/* The stored form of one file's scan state, which the old single index kept in its rows as well. */
export interface StateRow {
    p: UsageProvider;
    s: number;
    m: number;
    o: number;
    c: CodexParserState | null;
    h?: string;
    v?: number;
    z?: boolean;
}

interface StateFile {
    version: number;
    history: HistoryMark;
    files: Record<string, StateRow>;
}

export function encodeScan(file: ScanState): StateRow {
    return {
        p: file.provider,
        s: file.size,
        m: file.mtimeMs,
        o: file.offset,
        c: file.codex,
        ...(file.head === null ? {} : { h: file.head }),
        ...(file.parserVersion === undefined ? {} : { v: file.parserVersion }),
        ...(file.compressed === undefined ? {} : { z: file.compressed })
    };
}

/* Null for a row that does not read, so one entry never costs more than a read of its transcript. */
export function decodeScan(row: StateRow): ScanState | null {
    // Every provider the schema knows, so a new one is never dropped from the state it was saved in.
    if (!UsageProviderSchema.safeParse(row.p).success) {
        return null;
    }

    if (typeof row.s !== 'number' || typeof row.m !== 'number' || typeof row.o !== 'number' || row.o < 0) {
        return null;
    }

    return {
        provider: row.p,
        size: row.s,
        mtimeMs: row.m,
        offset: row.o,
        codex: row.c ?? null,
        head: typeof row.h === 'string' ? row.h : null,
        ...(typeof row.v === 'number' ? { parserVersion: row.v } : {}),
        ...(typeof row.z === 'boolean' ? { compressed: row.z } : {})
    };
}

export function encodeState(state: ReadonlyMap<string, ScanState>, history: HistoryMark): string {
    const files: Record<string, StateRow> = {};

    for (const [path, file] of state) {
        files[path] = encodeScan(file);
    }

    const document: StateFile = { version: STATE_VERSION, history, files };

    return JSON.stringify(document);
}

/* Null for text that is no state of this version; an entry that does not read only costs a read of its transcript. */
export function decodeState(text: string): { history: HistoryMark; files: Map<string, ScanState> } | null {
    let document: Partial<StateFile> | null;

    try {
        document = JSON.parse(text) as Partial<StateFile> | null;
    } catch {
        return null;
    }

    const history = document?.history;

    if (document?.version !== STATE_VERSION || typeof history?.gen !== 'string' || typeof history.bytes !== 'number') {
        return null;
    }

    const files = new Map<string, ScanState>();

    for (const [path, file] of Object.entries(document.files ?? {})) {
        const scan = decodeScan(file);

        if (scan !== null) {
            files.set(path, scan);
        }
    }

    return { history: { gen: history.gen, bytes: history.bytes }, files };
}
