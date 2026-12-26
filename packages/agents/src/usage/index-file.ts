import type { UsageRecord } from './record.ts';
import { CURRENT_ROW, decodeRows, type RecordRow } from './rows.ts';
import { decodeScan, type ScanState, type StateRow } from './scan-state.ts';

/*
 * The single index usage was kept in before history and scan state went apart. The store reads it
 * once to migrate it, and nothing writes it any more.
 */
const INDEX_VERSION = 3;
/* Before accounts: every record was the default account's, so it reads as that without a scan. */
const ACCOUNTLESS_VERSION = 1;

export interface IndexedFile extends ScanState {
    records: UsageRecord[];
    tail: UsageRecord[];
}

export type UsageIndex = Map<string, IndexedFile>;

interface FileRow extends StateRow {
    r: RecordRow[];
    t: RecordRow[];
}

interface IndexFile {
    version: number;
    models: string[];
    sessions: string[];
    folders: string[];
    accounts?: string[];
    files: Record<string, FileRow>;
}

/*
 * Null for text that is no index of a version this reads. A file whose rows do not read back is left
 * out, so only that file's usage is missing from what migrates, never a wrong total.
 */
export function decodeIndex(text: string): UsageIndex | null {
    let document: IndexFile;

    try {
        document = JSON.parse(text) as IndexFile;
    } catch {
        return null;
    }

    const version = document?.version;

    if (
        (version !== INDEX_VERSION && version !== 2 && version !== ACCOUNTLESS_VERSION) ||
        !Array.isArray(document.models) ||
        !Array.isArray(document.sessions) ||
        !Array.isArray(document.folders)
    ) {
        return null;
    }

    const index: UsageIndex = new Map();
    const tables = { ...document, accounts: Array.isArray(document.accounts) ? document.accounts : [] };
    const shape = { accountless: version === ACCOUNTLESS_VERSION, maxLength: version === INDEX_VERSION ? CURRENT_ROW.maxLength : 14 };

    for (const [path, file] of Object.entries(document.files ?? {})) {
        const scan = decodeScan(file);

        if (scan === null) {
            continue;
        }

        const records = decodeRows(file.r, tables, file.p, shape);
        const tail = decodeRows(Array.isArray(file.t) ? file.t : [], tables, file.p, shape);

        if (records === null || tail === null) {
            continue;
        }

        index.set(path, { ...scan, records, tail });
    }

    return index;
}
