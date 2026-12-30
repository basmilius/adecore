import { describe, expect, test } from 'bun:test';
import type { TimelineRow } from '../../host/timeline-row';
import { bookmarkLabel, bookmarkRows, bookmarksInThreadOrder } from './bookmarks';

describe('bookmarks', () => {
    test('the list follows the thread, and a bookmark on a message this client lacks goes last', () => {
        const bookmarks = [
            { itemId: 'gone', excerpt: 'old', createdAt: 1 },
            { itemId: 'b', excerpt: 'second', createdAt: 2 },
            { itemId: 'a', excerpt: 'first', name: 'Decision', createdAt: 3 }
        ];

        expect(bookmarksInThreadOrder(bookmarks, ['a', 'x', 'b']).map((bookmark) => bookmark.itemId)).toEqual(['a', 'b', 'gone']);
        expect(bookmarks.map(bookmarkLabel)).toEqual(['old', 'second', 'Decision']);
    });

    test('a bookmark on a reply a card went on over is drawn at the card', () => {
        const reply = { id: 'a1', kind: 'assistant' as const, createdAt: 1, turnId: 't1', text: 'Now the next window.', streaming: false };
        const card: TimelineRow = {
            kind: 'work-card',
            id: 'card-1',
            card: { takes: () => true, Card: () => null },
            items: [],
            expanded: false,
            toggleId: 'card-1',
            between: [{ after: '1', rows: [{ kind: 'assistant', id: 'a1', item: reply }] }]
        };
        const bookmark = { itemId: 'a1', excerpt: 'Now', createdAt: 2 };

        expect([...bookmarkRows([card], [bookmark], { a1: reply })]).toEqual([['card-1', bookmark]]);
    });
});
