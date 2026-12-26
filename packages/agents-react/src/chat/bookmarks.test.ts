import { afterEach, describe, expect, test } from 'bun:test';
import type { ChatScope } from '../scope';
import { placeBookmark, useBookmarkNaming } from './bookmarks';

const host = { notify: () => undefined };

/* A scope whose host refuses every bookmark, after `before` ran. */
function refusing(before: () => void): ChatScope {
    return {
        keyOf: (chatId: string) => `scope/${chatId}`,
        chats: {
            addBookmark: async () => {
                before();
                throw new Error('refused');
            }
        }
    } as unknown as ChatScope;
}

const named = () => {
    const { chatKey, itemId } = useBookmarkNaming.getState();

    return { chatKey, itemId };
};

afterEach(() => useBookmarkNaming.getState().close());

describe('placeBookmark', () => {
    test('closes the name field of a message whose bookmark was refused', async () => {
        const scope = refusing(() => expect(named()).toEqual({ chatKey: 'scope/chat', itemId: 'a' }));
        await placeBookmark(scope, host, 'chat', 'a');
        expect(named()).toEqual({ chatKey: null, itemId: null });
    });

    test('leaves the name field that was opened on another message since', async () => {
        const scope = refusing(() => useBookmarkNaming.getState().open('scope/chat', 'b'));
        await placeBookmark(scope, host, 'chat', 'a');
        expect(named()).toEqual({ chatKey: 'scope/chat', itemId: 'b' });
    });
});
