import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KeyedSerializer } from '@adecore/utils/async';
import { isNotFound } from '@adecore/utils/errors';
import { removeFile, writeAtomic } from '@adecore/utils/fs';
import type { z } from 'zod';
import { errorText } from './error-text.ts';

// The id is a node id or a chat id a client chose, so it is encoded before it becomes a file name.
export function recordFileName(id: string): string {
    return `${encodeURIComponent(id)}.json`;
}

export interface RecordDirectoryOptions<T> {
    dir: string;
    schema: z.ZodType<T>;
    idOf(record: T): string;
    write?: (path: string, text: string) => Promise<void>;
    // Stands in for `removeFile` whole, so it must take a missing file as removed: a write and a remove delete twice.
    remove?: (path: string) => Promise<void>;
    /*
     * What a record read from disk is worth keeping as, for a store that drops what went stale while
     * the host was down. Null takes the file with it.
     */
    keep?(record: T): T | null;
}

/*
 * One kind of record under a host's data folder, a file per record and the whole of it in memory. A file
 * that does not parse is left alone rather than deleted: it is a record of an older or newer host,
 * and the one thing worse than not reading it is throwing it away.
 */
export class RecordDirectory<T> {
    readonly dir: string;
    private readonly schema: z.ZodType<T>;
    private readonly idOf: (record: T) => string;
    private readonly writeFile: (path: string, text: string) => Promise<void>;
    private readonly removeFile: (path: string) => Promise<void>;
    private readonly keep: ((record: T) => T | null) | null;
    private readonly records = new Map<string, T>();
    /*
     * One write or remove at a time per record, so an older write never lands after a newer one and
     * no delete starts while another of the same file is pending, which Windows can fail with EFAULT.
     */
    private readonly files = new KeyedSerializer();

    constructor(options: RecordDirectoryOptions<T>) {
        this.dir = options.dir;
        this.schema = options.schema;
        this.idOf = options.idOf;
        this.writeFile = options.write ?? writeAtomic;
        this.removeFile = options.remove ?? removeFile;
        this.keep = options.keep ?? null;
    }

    /* Reads what an earlier run of the host wrote down. Call before anything can ask. */
    async load(): Promise<void> {
        let names: string[];

        try {
            names = await readdir(this.dir);
        } catch (e) {
            if (isNotFound(e)) {
                return;
            }

            throw e;
        }

        for (const name of names) {
            if (!name.endsWith('.json')) {
                continue;
            }

            const path = join(this.dir, name);
            let raw: string;

            try {
                raw = await readFile(path, 'utf8');
            } catch (e) {
                if (!isNotFound(e)) {
                    console.error(`Reading the record ${path} failed:`, errorText(e));
                }

                continue;
            }

            let parsed: ReturnType<typeof this.schema.safeParse>;

            try {
                parsed = this.schema.safeParse(JSON.parse(raw));
            } catch {
                continue;
            }

            if (!parsed.success) {
                continue;
            }

            const record = this.keep === null ? parsed.data : this.keep(parsed.data);

            if (record === null) {
                await this.removeFile(path);

                continue;
            }

            this.records.set(this.idOf(record), record);
        }
    }

    get(id: string): T | undefined {
        return this.records.get(id);
    }

    has(id: string): boolean {
        return this.records.has(id);
    }

    all(): T[] {
        return [...this.records.values()];
    }

    /*
     * Holds the record in memory at once, so the next question in the same tick already sees it, and
     * answers whether it is still the one this directory holds by the time the file is written. A
     * record removed while its file was being written does not come back: the rename is undone, unless
     * a newer record took the id meanwhile, whose own write is queued behind this one and replaces the file.
     */
    write(record: T): Promise<boolean> {
        const id = this.idOf(record);
        this.records.set(id, record);

        return this.files.run(id, async () => {
            if (this.records.get(id) !== record) {
                return false;
            }

            await mkdir(this.dir, { recursive: true, mode: 0o700 });
            await this.writeFile(this.pathOf(id), JSON.stringify(record));

            if (this.records.get(id) === record) {
                return true;
            }

            if (!this.records.has(id)) {
                await this.removeFile(this.pathOf(id));
            }

            return false;
        });
    }

    /* Forgets a record here and now; its file follows, after what is queued for it. */
    remove(id: string): Promise<void> {
        this.records.delete(id);

        return this.files.run(id, () => this.removeFile(this.pathOf(id)));
    }

    async prune(drop: (record: T) => boolean): Promise<void> {
        for (const listed of this.all()) {
            const id = this.idOf(listed);
            // Read again after each await: a record written meanwhile may no longer be one to drop.
            const current = this.records.get(id);

            if (current !== undefined && drop(current)) {
                await this.remove(id);
            }
        }
    }

    private pathOf(id: string): string {
        return join(this.dir, recordFileName(id));
    }
}
