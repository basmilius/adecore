import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { EMPTY_DRAFT } from './drafts.ts';
import { uploadKey } from './image-refs.ts';
import type { DraftQuote } from './quote.ts';
import {
    CHAT_STASH_KEY,
    forgetStashed,
    parseStash,
    reloadStash,
    restorableChats,
    STASH_CHATS_LIMIT,
    STASH_LIMIT,
    stashDraft,
    stashedFrom,
    unstashInto,
    useStash,
    withStashed,
    type StashedPrompt
} from './stash.ts';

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

// `One.` with `Why?` under it.
const ONE: DraftQuote = { from: 0, to: 4, answer: { from: 5, to: 9 }, source: { kind: 'reply', itemId: 'answer-1' } };

describe('stashedFrom', () => {
    test('keeps the text, the mentions, the skills and what the files were', () => {
        const draft = {
            text: 'look at @src/a.ts',
            mentions: ['src/a.ts'],
            skills: ['unslop'],
            chats: ['chat-b'],
            attachments: [{ name: 'shot.png', mime: 'image/png', data: 'AAAA' }],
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

    test('keeps the quotes with the chat they came from, also through storage', () => {
        const stashed = stashedFrom({ ...EMPTY_DRAFT, text: 'One.\nWhy?', quotes: [ONE] }, 'id-1', 5, 'chat-a');

        expect(stashed).toMatchObject({ text: 'One.\nWhy?', quotes: [ONE], chatId: 'chat-a' });
        expect(parseStash(JSON.stringify([stashed]))).toEqual([stashed!]);
    });

    test('reads the quote an entry used to hold apart from its text as a point, and lets a broken one fall away', () => {
        const raw = JSON.stringify([
            { id: 'a', text: 'Why?', quote: { text: 'One.', chatId: 'chat-a', itemId: 'answer-1' } },
            { id: 'b', text: 'x', quote: { text: 'One.' } }
        ]);

        const [first, second] = parseStash(raw);
        expect(first).toMatchObject({ text: 'One.\nWhy?', quotes: [ONE], chatId: 'chat-a' });
        expect(second?.text).toBe('x');
        expect(second).not.toHaveProperty('quotes');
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

describe('unstashInto', () => {
    const stashed: StashedPrompt = { ...prompt('stash-1'), text: 'Then $review', skills: ['review'], references: ['view-b'] };

    test('takes an empty box over, its quotes with a way back only in the chat they came from', () => {
        const quoted = { ...stashed, text: 'One.\nWhy?', quotes: [ONE], chatId: 'chat-a' };

        expect(unstashInto(EMPTY_DRAFT, quoted, ['chat-b'], 'chat-a')).toMatchObject({
            text: 'One.\nWhy?',
            skills: ['review'],
            chats: ['chat-b'],
            references: ['view-b'],
            quotes: [ONE]
        });

        const { source: _source, ...plain } = ONE;
        expect(unstashInto(EMPTY_DRAFT, quoted, [], 'chat-c').quotes).toEqual([plain]);
    });

    test('goes under a draft and leaves its picks, files, pills and quotes as they were', () => {
        const shot = { name: 'a.png', mime: 'image/png', data: 'AAAA' };

        const draft = {
            ...EMPTY_DRAFT,
            text: 'see [image] in #A\nTwo.\n',
            skills: ['test'],
            references: ['view-a'],
            referenceNames: { 'view-a': 'A' },
            attachments: [shot],
            imageRefs: [{ from: 4, to: 11, key: uploadKey(shot) }],
            quotes: [{ from: 18, to: 22, answer: { from: 23, to: 23 } }]
        };

        const quoted = { ...stashed, text: 'One.\nWhy?', quotes: [ONE], chatId: 'chat-a' };

        expect(unstashInto(draft, quoted, ['chat-b'], 'chat-a')).toEqual({
            ...draft,
            text: 'see [image] in #A\nTwo.\n\nOne.\nWhy?',
            quotes: [...draft.quotes, { ...ONE, from: 24, to: 28, answer: { from: 29, to: 33 } }],
            skills: ['test', 'review'],
            chats: ['chat-b'],
            references: ['view-a', 'view-b']
        });
    });
});

test('a numbered name keeps its view on the shelf, and gets another number where the draft has one', () => {
    const planned = {
        ...EMPTY_DRAFT,
        text: '#Plan and #Plan 2',
        references: ['view-a', 'view-b'],
        referenceNames: { 'view-a': 'Plan', 'view-b': 'Plan 2' }
    };

    const [shelved] = parseStash(JSON.stringify([stashedFrom(planned, 'id-1', 5, 'chat-a')]));
    expect(unstashInto(EMPTY_DRAFT, shelved!, [], 'chat-a')).toEqual(planned);

    const typed = { ...EMPTY_DRAFT, text: 'see #Plan', references: ['view-c'], referenceNames: { 'view-c': 'Plan' } };

    expect(unstashInto(typed, shelved!, [], 'chat-a')).toMatchObject({
        text: 'see #Plan\n\n#Plan 3 and #Plan 2',
        referenceNames: { 'view-c': 'Plan', 'view-a': 'Plan 3', 'view-b': 'Plan 2' }
    });
});

describe('a stash that several windows share', () => {
    const items = new Map<string, string>();
    let own: PropertyDescriptor | undefined;
    let full = false;
    let unreadable = false;

    const getItem = (key: string): string | null => {
        if (unreadable) {
            throw new Error('unreadable');
        }

        return items.get(key) ?? null;
    };

    const setItem = (key: string, value: string): void => {
        if (full) {
            throw new Error('quota');
        }

        items.set(key, value);
    };

    beforeEach(() => {
        full = false;
        unreadable = false;
        own = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
        items.clear();

        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            value: { getItem, setItem }
        });

        reloadStash();
    });

    afterEach(() => {
        unreadable = false;
        items.clear();
        reloadStash();

        if (own === undefined) {
            Reflect.deleteProperty(globalThis, 'localStorage');
        } else {
            Object.defineProperty(globalThis, 'localStorage', own);
        }
    });

    const shown = (): string[] => useStash.getState().prompts.map((entry) => entry.text);
    const stored = (): string[] => parseStash(items.get(CHAT_STASH_KEY) ?? null).map((entry) => entry.text);

    /* What another window of the same origin does: it writes storage, and this one hears nothing by itself. */
    const elsewhere = (...prompts: StashedPrompt[]): void => void items.set(CHAT_STASH_KEY, JSON.stringify(prompts));

    test('stashing keeps what another window put there', () => {
        stashDraft({ ...EMPTY_DRAFT, text: 'mine' }, 'chat-a');
        elsewhere(prompt('theirs'), ...useStash.getState().prompts);
        stashDraft({ ...EMPTY_DRAFT, text: 'mine again' }, 'chat-a');

        expect(stored()).toEqual(['mine again', 'theirs', 'mine']);
        expect(shown()).toEqual(stored());
    });

    test('a prompt that did not fit in storage stays here, and goes along with the next one beside what another window put there', () => {
        full = true;
        stashDraft({ ...EMPTY_DRAFT, text: 'first' }, 'chat-a');
        expect(shown()).toEqual(['first']);
        expect(stored()).toEqual([]);

        full = false;
        elsewhere(prompt('theirs'));
        reloadStash();
        expect(shown()).toEqual(['first', 'theirs']);

        stashDraft({ ...EMPTY_DRAFT, text: 'mine again' }, 'chat-a');
        expect(stored()).toEqual(['mine again', 'first', 'theirs']);

        elsewhere(prompt('theirs'));
        reloadStash();
        expect(shown()).toEqual(['theirs']);
    });

    test('a read that fails takes no prompt away, and the prompt of that moment goes along with the next one', () => {
        stashDraft({ ...EMPTY_DRAFT, text: 'first' }, 'chat-a');
        elsewhere(prompt('theirs'), ...useStash.getState().prompts);

        unreadable = true;
        stashDraft({ ...EMPTY_DRAFT, text: 'second' }, 'chat-a');
        expect(shown()).toContain('second');
        expect(shown()).toContain('first');
        expect(stored()).toEqual(['theirs', 'first']);

        unreadable = false;
        stashDraft({ ...EMPTY_DRAFT, text: 'third' }, 'chat-a');
        expect(stored().toSorted()).toEqual(['first', 'second', 'theirs', 'third']);
        expect(shown()).toEqual(stored());
    });

    test('deleting takes only that prompt out of what another window left', () => {
        elsewhere(prompt('a'), prompt('b'));
        reloadStash();
        elsewhere(prompt('theirs'), prompt('a'), prompt('b'));
        forgetStashed('a');

        expect(stored()).toEqual(['theirs', 'b']);
    });

    test('a reload shows what another window wrote', () => {
        elsewhere(prompt('theirs'));
        expect(shown()).toEqual([]);
        reloadStash();
        expect(shown()).toEqual(['theirs']);
    });
});

test('a draft with pills goes on the shelf as the labels a person can read, its files in the order they count', () => {
    const a = { name: 'a.png', mime: 'image/png', data: 'AAAA' };
    const b = { name: 'b.png', mime: 'image/png', data: 'AAAA' };

    const stashed = stashedFrom(
        { ...EMPTY_DRAFT, text: 'see [image]', attachments: [a, b], imageRefs: [{ from: 4, to: 11, key: uploadKey(b) }] },
        'id-1',
        5,
        'chat-a'
    )!;

    expect(stashed.text).toBe('see [Image #1]');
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
