import { describe, expect, test } from 'bun:test';
import { EMPTY_DRAFT } from './drafts.ts';
import { uploadKey } from './image-refs.ts';
import { STASH_CHATS_LIMIT, STASH_LIMIT, parseStash, restorableChats, stashedFrom, withStashed, type StashedPrompt } from './stash.ts';

function prompt(id: string): StashedPrompt {
    return { id, text: id, mentions: [], skills: [], chats: [], attachments: [], createdAt: 1, references: [] };
}

describe('parseStash', () => {
    test('reads what it knows and drops the rest', () => {
        const raw = JSON.stringify([
            { id: 'a', text: 'hello', mentions: ['src/a.ts', 7], skills: ['unslop'], attachments: [{ name: 'a.png', mime: 'image/png', size: 12 }], extra: 1 },
            { id: 'b' },
            'nope'
        ]);

        expect(parseStash(raw)).toEqual([
            {
                id: 'a',
                text: 'hello',
                mentions: ['src/a.ts'],
                skills: ['unslop'],
                chats: [],
                attachments: [{ name: 'a.png', mime: 'image/png', size: 12 }],
                createdAt: 0,
                references: []
            }
        ]);
    });

    test('an entry written before attached chats existed has none', () => {
        expect(parseStash(JSON.stringify([{ id: 'a', text: 'x' }]))[0]?.chats).toEqual([]);
        expect(parseStash(JSON.stringify([{ id: 'a', text: 'x', chats: ['chat-b', 3] }]))[0]?.chats).toEqual(['chat-b']);
    });

    test('an entry written before references existed has none', () => {
        expect(parseStash(JSON.stringify([{ id: 'a', text: 'x' }]))[0]?.references).toEqual([]);
        expect(parseStash(JSON.stringify([{ id: 'a', text: 'x', references: ['view-a', 3] }]))[0]?.references).toEqual(['view-a']);
    });

    test('an empty, a broken or a non-list value is no stash at all', () => {
        expect(parseStash(null)).toEqual([]);
        expect(parseStash('{')).toEqual([]);
        expect(parseStash('{"id":"a"}')).toEqual([]);
    });
});

describe('withStashed', () => {
    test('puts the newest first and drops the oldest past the limit', () => {
        const full = Array.from({ length: STASH_LIMIT }, (_unused, index) => prompt(`p${index}`));
        const next = withStashed(full, prompt('fresh'));
        expect(next).toHaveLength(STASH_LIMIT);
        expect(next[0]?.id).toBe('fresh');
        expect(next.at(-1)?.id).toBe(`p${STASH_LIMIT - 2}`);
    });
});

describe('stashedFrom', () => {
    test('keeps the text, the mentions, the skills and what the files were', () => {
        const draft = {
            text: 'look at @src/a.ts',
            mentions: ['src/a.ts'],
            skills: ['unslop'],
            chats: ['chat-b'],
            attachments: [{ name: 'shot.png', mime: 'image/png', data: 'AAAA' }],
            quote: '',
            quoteSource: null,
            references: ['view-a']
        };

        expect(stashedFrom(draft, 'id-1', 5, 'chat-a')).toEqual({
            id: 'id-1',
            text: 'look at @src/a.ts',
            mentions: ['src/a.ts'],
            skills: ['unslop'],
            chats: ['chat-b'],
            attachments: [{ name: 'shot.png', mime: 'image/png', size: 3 }],
            createdAt: 5,
            references: ['view-a']
        });
    });

    test('keeps a quote as the blockquote it would have been sent as', () => {
        expect(stashedFrom({ ...EMPTY_DRAFT, text: 'Why?', quote: 'One.' }, 'id-1', 5, 'chat-a')?.text).toBe('> One.\n\nWhy?');
    });

    test('keeps a quote with a source apart, with the chat it came from', () => {
        const stashed = stashedFrom({ ...EMPTY_DRAFT, text: 'Why?', quote: 'One.', quoteSource: 'answer-1' }, 'id-1', 5, 'chat-a');
        expect(stashed).toMatchObject({ text: 'Why?', quote: { text: 'One.', chatId: 'chat-a', itemId: 'answer-1' } });
    });

    test('a stashed quote survives parsing, and a broken one falls away', () => {
        const raw = JSON.stringify([
            { id: 'a', text: 'x', quote: { text: 'One.', chatId: 'chat-a', itemId: 'answer-1' } },
            { id: 'b', text: 'x', quote: { text: 'One.' } }
        ]);

        const [first, second] = parseStash(raw);
        expect(first?.quote).toEqual({ text: 'One.', chatId: 'chat-a', itemId: 'answer-1' });
        expect(second).not.toHaveProperty('quote');
    });

    test('a draft with nothing in it is not worth a slot', () => {
        expect(stashedFrom(EMPTY_DRAFT, 'id-1', 5, 'chat-a')).toBeNull();
        expect(stashedFrom({ ...EMPTY_DRAFT, text: '   ' }, 'id-1', 5, 'chat-a')).toBeNull();
    });
});

describe('restorableChats', () => {
    test('keeps the chats the project still has, in the order they were picked', () => {
        expect(restorableChats(['c', 'a', 'b'], new Set(['a', 'b', 'c']), 'own')).toEqual({ chats: ['c', 'a', 'b'], dropped: 0 });
    });

    test('drops a chat the project no longer has and counts it', () => {
        expect(restorableChats(['a', 'gone', 'b'], new Set(['a', 'b']), 'own')).toEqual({ chats: ['a', 'b'], dropped: 1 });
    });

    test('drops the own chat without counting it', () => {
        expect(restorableChats(['own', 'a'], new Set(['own', 'a']), 'own')).toEqual({ chats: ['a'], dropped: 0 });
    });

    test('stops at the limit of a send', () => {
        const ids = Array.from({ length: STASH_CHATS_LIMIT + 4 }, (_unused, index) => `chat-${index}`);
        const { chats, dropped } = restorableChats(ids, new Set(ids), 'own');
        expect(chats).toEqual(ids.slice(0, STASH_CHATS_LIMIT));
        expect(dropped).toBe(0);
    });
});

test('a draft with pills goes on the shelf as the labels a person can read, its files in the order they count', () => {
    const a = { name: 'a.png', mime: 'image/png', data: 'AAAA' };
    const b = { name: 'b.png', mime: 'image/png', data: 'AAAA' };

    const stashed = stashedFrom(
        { ...EMPTY_DRAFT, text: 'see [image]', attachments: [a, b], imageRefs: [{ from: 4, to: 11, key: uploadKey(b) }], quote: 'One.' },
        'id-1',
        5,
        'chat-a'
    )!;

    expect(stashed.text).toBe('> One.\n\nsee [Image #1]');
    expect(stashed.attachments.map((file) => file.name)).toEqual(['b.png', 'a.png']);
    expect(JSON.stringify(stashed)).not.toContain(uploadKey(b));
});

test('a draft with the pill of a file goes on the shelf as the label of a file, counted apart from the pictures', () => {
    const a = { name: 'a.png', mime: 'image/png', data: 'AAAA' };
    const pdf = { name: 'spec.pdf', mime: 'application/pdf', data: 'AAAA' };
    const txt = { name: 'notes.txt', mime: 'text/plain', data: 'AAAA' };

    const stashed = stashedFrom(
        {
            ...EMPTY_DRAFT,
            text: 'read [file] beside [image]',
            attachments: [pdf, a, txt],
            imageRefs: [
                { from: 5, to: 11, key: uploadKey(txt) },
                { from: 19, to: 26, key: uploadKey(a) }
            ]
        },
        'id-2',
        5,
        'chat-a'
    )!;

    expect(stashed.text).toBe('read [File #1] beside [Image #1]');
    expect(stashed.attachments.map((file) => file.name)).toEqual(['notes.txt', 'a.png', 'spec.pdf']);
    expect(JSON.stringify(stashed)).not.toContain(uploadKey(txt));
});
