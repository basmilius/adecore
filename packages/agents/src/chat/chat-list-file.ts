import { mkdir, readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isNotFound } from '@adecore/utils/errors';
import { writeAtomic } from '@adecore/utils/fs';
import type { z } from 'zod';

type ListListener<Item> = (chatId: string, items: Item[]) => void;

interface ChatListFileOptions<Item> {
    // The key of the list in the file, and its name in an error.
    noun: string;
    path(chatId: string): string;
    // Takes the whole file and answers with its list.
    schema: z.ZodType<Item[]>;
}

/* A list each chat keeps in a file of its own. The caller puts the reads and writes of one chat after each other. */
export class ChatListFile<Item> {
    private readonly options: ChatListFileOptions<Item>;
    private readonly listeners = new Set<ListListener<Item>>();

    constructor(options: ChatListFileOptions<Item>) {
        this.options = options;
    }

    listen(listener: ListListener<Item>): () => void {
        this.listeners.add(listener);

        return () => {
            this.listeners.delete(listener);
        };
    }

    tell(chatId: string, items: Item[]): void {
        for (const listener of this.listeners) {
            listener(chatId, items);
        }
    }

    async read(chatId: string): Promise<Item[]> {
        const { noun, path, schema } = this.options;
        let raw: string;

        try {
            raw = await readFile(path(chatId), 'utf8');
        } catch (e) {
            if (isNotFound(e)) {
                return [];
            }

            throw e;
        }

        // A file that does not parse is refused rather than read as empty, which the next write would make true.
        const parsed = schema.safeParse(JSON.parse(raw));

        if (!parsed.success) {
            throw new Error(`The ${noun} file of chat ${chatId} is not valid: ${parsed.error.issues[0]?.message ?? 'unknown problem'}`);
        }

        return parsed.data;
    }

    /* An empty list leaves no file behind. */
    async write(chatId: string, items: readonly Item[]): Promise<void> {
        const path = this.options.path(chatId);

        if (items.length === 0) {
            return rm(path, { force: true });
        }

        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeAtomic(path, JSON.stringify({ version: 1, [this.options.noun]: items }));
    }
}
