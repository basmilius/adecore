import { join } from 'node:path';
import { CHAT_BOOKMARK_LIMITS, ChatBookmarksSchema, clipText, type ChatBookmark } from '@adecore/agent-contracts';
import { KeyedSerializer } from '@adecore/utils/async';
import { z } from 'zod';
import { ChatError } from '../chat-error.ts';
import { ChatListFile } from './chat-list-file.ts';

const SUFFIX = '.bookmarks.json';

const BookmarkFileSchema = z.object({ version: z.literal(1), bookmarks: ChatBookmarksSchema }).transform((file) => file.bookmarks);

export function bookmarkFileName(chatId: string): string {
    return `${encodeURIComponent(chatId)}${SUFFIX}`;
}

/* Whether a name in the chats folder is a bookmarks file, which the chat records beside it must not count as a chat. */
export function isBookmarkFileName(name: string): boolean {
    return name.endsWith(SUFFIX);
}

type BookmarkListener = (chatId: string, bookmarks: ChatBookmark[]) => void;

function cleanName(name: string | undefined): string | undefined {
    const trimmed = name === undefined ? undefined : clipText(name.trim(), CHAT_BOOKMARK_LIMITS.name);

    return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

function named(bookmark: ChatBookmark, name: string | undefined): ChatBookmark {
    const { name: _previous, ...rest } = bookmark;

    return name === undefined ? rest : { ...rest, name };
}

/*
 * The bookmarks of every chat, one file per chat beside its record under `<home>/chats`, apart
 * from the record, which is rewritten on every turn. One chain per chat puts two clients' clicks
 * after each other, and every change is told to the listeners from inside that chain, so the lists
 * go out in the order they were written.
 */
export class BookmarkStore {
    readonly dir: string;
    private readonly writes = new KeyedSerializer();
    private readonly file: ChatListFile<ChatBookmark>;

    constructor(home: string) {
        this.dir = join(home, 'chats');
        this.file = new ChatListFile({ noun: 'bookmarks', path: (chatId) => join(this.dir, bookmarkFileName(chatId)), schema: BookmarkFileSchema });
    }

    listen(listener: BookmarkListener): () => void {
        return this.file.listen(listener);
    }

    /* The bookmarks of one chat in the order they were made, after any write still on its way. */
    read(chatId: string): Promise<ChatBookmark[]> {
        return this.writes.run(chatId, () => this.file.read(chatId));
    }

    /* Marks a message; one that already has a bookmark keeps it, and takes the name when one is given. */
    add(chatId: string, input: { itemId: string; excerpt: string; name?: string }, now: number): Promise<ChatBookmark[]> {
        return this.change(chatId, (bookmarks) => {
            const name = cleanName(input.name);
            const existing = bookmarks.find((bookmark) => bookmark.itemId === input.itemId);

            if (existing) {
                return name === undefined ? null : bookmarks.map((bookmark) => (bookmark === existing ? named(bookmark, name) : bookmark));
            }

            if (bookmarks.length >= CHAT_BOOKMARK_LIMITS.perChat) {
                throw new ChatError('too-many-bookmarks', `This chat already keeps ${CHAT_BOOKMARK_LIMITS.perChat} bookmarks; remove one first`);
            }

            const excerpt = clipText(input.excerpt, CHAT_BOOKMARK_LIMITS.excerpt);

            return [...bookmarks, named({ itemId: input.itemId, excerpt, createdAt: now }, name)];
        });
    }

    rename(chatId: string, itemId: string, name: string): Promise<ChatBookmark[]> {
        return this.change(chatId, (bookmarks) => {
            if (!bookmarks.some((bookmark) => bookmark.itemId === itemId)) {
                throw new ChatError('bookmark-not-found', `This chat has no bookmark on ${itemId}`);
            }

            return bookmarks.map((bookmark) => (bookmark.itemId === itemId ? named(bookmark, cleanName(name)) : bookmark));
        });
    }

    remove(chatId: string, itemId: string): Promise<ChatBookmark[]> {
        return this.change(chatId, (bookmarks) =>
            bookmarks.some((bookmark) => bookmark.itemId === itemId) ? bookmarks.filter((bookmark) => bookmark.itemId !== itemId) : null
        );
    }

    /* The bookmarks go with the chat or with a clear of it. A file that no longer parses goes too, since nothing could show it again. */
    removeChat(chatId: string): Promise<void> {
        return this.writes.run(chatId, async () => {
            const had = await this.file.read(chatId).then(
                (bookmarks) => bookmarks.length > 0,
                () => true
            );

            await this.file.write(chatId, []);

            if (had) {
                this.file.tell(chatId, []);
            }
        });
    }

    /* A fork keeps the bookmarks on the messages it copied, which are the ones up to where it was cut. */
    async copyChat(fromChatId: string, toChatId: string, keep: (itemId: string) => boolean): Promise<void> {
        const kept = (await this.read(fromChatId)).filter((bookmark) => keep(bookmark.itemId));

        if (kept.length === 0) {
            return;
        }

        await this.writes.run(toChatId, async () => {
            await this.file.write(toChatId, kept);
            this.file.tell(toChatId, kept);
        });
    }

    /* One read, one decision and one write in the chat's chain; a change that returns null changes nothing and tells nobody. */
    private change(chatId: string, decide: (bookmarks: ChatBookmark[]) => ChatBookmark[] | null): Promise<ChatBookmark[]> {
        return this.writes.run(chatId, async () => {
            const bookmarks = await this.file.read(chatId);
            const next = decide(bookmarks);

            if (next === null) {
                return bookmarks;
            }

            await this.file.write(chatId, next);
            this.file.tell(chatId, next);

            return next;
        });
    }
}
