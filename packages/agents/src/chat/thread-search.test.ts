import { expect, test } from 'bun:test';
import type { ChatItem } from '@adecore/agent-contracts';
import { mayMatch, readText, searchThreadItems, searchWords } from './thread-search.ts';

function user(id: string, text: string): ChatItem {
    return { id, kind: 'user', createdAt: 1, turnId: 't1', text };
}

function assistant(id: string, text: string, parentToolUseId?: string): ChatItem {
    return {
        id,
        kind: 'assistant',
        createdAt: 2,
        turnId: 't1',
        streaming: false,
        text,
        ...(parentToolUseId === undefined ? {} : { parentToolUseId })
    };
}

test('matches without regard to case and names who said it', () => {
    const hits = searchThreadItems([user('u', 'Where is the Cache?'), assistant('a', 'The cache is per machine.')], 'CACHE', { limit: 10 });

    expect(hits.map((hit) => [hit.itemId, hit.author])).toEqual([
        ['a', 'agent'],
        ['u', 'person']
    ]);
    expect(hits[1]).toMatchObject({ createdAt: 1, turnId: 't1' });
});

test('skips what a subagent said and every kind of item that is no message', () => {
    const items: ChatItem[] = [
        assistant('child', 'cache in a subagent', 'tool-1'),
        { id: 'turn', kind: 'turn', createdAt: 0, turnId: 't1', state: 'done', endedAt: 1, costUsd: 0 },
        assistant('own', 'cache in the main thread')
    ];

    expect(searchThreadItems(items, 'cache', { limit: 10 }).map((hit) => hit.itemId)).toEqual(['own']);
});

test('treats the query as plain text', () => {
    expect(searchThreadItems([user('u', 'a (b) c'), user('v', 'a b c')], '(b)', { limit: 10 }).map((hit) => hit.itemId)).toEqual(['u']);
});

test('stops at the limit, with the newest hits first', () => {
    const items = [user('1', 'x'), user('2', 'x'), user('3', 'x')];
    expect(searchThreadItems(items, 'x', { limit: 2 }).map((hit) => hit.itemId)).toEqual(['3', '2']);
    expect(searchThreadItems(items, 'x', { limit: 0 })).toEqual([]);
});

test('cuts the snippet to one line of context around the match, on word boundaries', () => {
    const text = `${'word '.repeat(40)}\nNEEDLE ${'word '.repeat(40)}`;
    const [hit] = searchThreadItems([user('u', text)], 'needle', { limit: 1 });
    expect(hit!.snippet).not.toContain('\n');
    expect(hit!.snippet.startsWith('…word')).toBe(true);
    expect(hit!.snippet.endsWith('word…')).toBe(true);
    expect(hit!.snippet.slice(hit!.matchStart, hit!.matchStart + hit!.matchLength)).toBe('NEEDLE');
    expect(hit!.matchStart).toBeLessThanOrEqual(1 + 60);
    expect(hit!.snippet.length).toBeLessThanOrEqual(1 + 60 + 6 + 60 + 1);
});

test('does not open or close the snippet on half a word', () => {
    const text = `${'x'.repeat(30)} alpha beta${'y'.repeat(50)} NEEDLE ${'z'.repeat(50)}gamma delta`;
    const [hit] = searchThreadItems([user('u', text)], 'needle', { limit: 1 });
    expect(hit!.snippet.startsWith('…')).toBe(true);
    expect(hit!.snippet.slice(1).startsWith('y')).toBe(false);
    expect(hit!.snippet).not.toMatch(/z…$/);
});

test('drops emphasis and code markers from the snippet and keeps the match in place', () => {
    const [hit] = searchThreadItems([user('u', 'a **bold** claim about `code` and the NEEDLE here')], 'needle', { limit: 1 });
    expect(hit!.snippet).toBe('a bold claim about code and the NEEDLE here');
    expect(hit!.snippet.slice(hit!.matchStart, hit!.matchStart + hit!.matchLength)).toBe('NEEDLE');
});

test('a match at the start or end of a short text has no ellipsis', () => {
    const [hit] = searchThreadItems([user('u', 'find me')], 'find', { limit: 1 });
    expect(hit).toMatchObject({ snippet: 'find me', matchStart: 0, matchLength: 4 });
});

function textsFound(text: string, query: string): boolean {
    return searchThreadItems([assistant('a', text)], query, { limit: 1 }).length === 1;
}

test('finds words the Markdown marks stand between', () => {
    expect(textsFound('The **cache** expires', 'cache expires')).toBe(true);
    expect(textsFound('the `cache` expires', 'the cache expires')).toBe(true);
    expect(textsFound('read [the docs](https://example.com/a) first', 'the docs first')).toBe(true);
    expect(textsFound('the ~~old~~ *new* cache', 'old new cache')).toBe(true);
    expect(textsFound('## Cache\n\n- it\n- expires', 'cache it expires')).toBe(true);
    expect(textsFound('| cache | expires |\n| --- | --- |\n| a<br>b | c |', 'cache expires a b c')).toBe(true);
    expect(textsFound('AT&amp;T and a \\* star', 'AT&T and a * star')).toBe(true);
});

test('finds a word that markup splits in two', () => {
    expect(textsFound('that is **un**believable', 'unbelievable')).toBe(true);
    expect(textsFound('two [PR](https://example.com/1)s wait', 'PRs wait')).toBe(true);
    expect(textsFound('two [PR](https://example.com/a_(b))s wait', 'PRs wait')).toBe(true);
    expect(textsFound('two [PR](https://example.com/1 "the first")s wait', 'PRs wait')).toBe(true);
    expect(textsFound('two [PR][one]s wait\n\n[one]: https://example.com/1', 'PRs wait')).toBe(true);
    expect(textsFound('caf&eacute; open', 'café open')).toBe(true);
});

test('takes any run of white space as one space, in the text and in the query', () => {
    expect(textsFound('the cache\nexpires', 'cache expires')).toBe(true);
    expect(textsFound('the cache\n\n  expires', 'cache expires')).toBe(true);
    expect(textsFound('the cache expires', 'cache \n expires')).toBe(true);
});

test('does not find what only the source holds', () => {
    expect(textsFound('read [the docs](https://example.com/needle)', 'needle')).toBe(false);
    expect(textsFound('read [the docs][ref]\n\n[ref]: https://example.com/needle', 'needle')).toBe(false);
    expect(textsFound('a **bold** claim', '**')).toBe(false);
});

test('keeps what a person reads as it stands', () => {
    expect(textsFound('see https://example.com/needle', 'needle')).toBe(true);
    expect(textsFound('pass `**kwargs` to the file_path', '**kwargs to the file_path')).toBe(true);
    expect(textsFound('```ts\nconst a = b ** 2;\n```', 'b ** 2')).toBe(true);
    expect(textsFound('the <span> element', 'the <span> element')).toBe(true);
    expect(textsFound('20~30 s, or 40~50 s', '20~30 s, or 40~50')).toBe(true);
    expect(textsFound('20~30 s, or 40~50 s', '2030')).toBe(false);
    expect(textsFound('![a red chart](chart.png)', 'red chart')).toBe(true);
});

test('finds a message by the address its link goes to', () => {
    const [hit] = searchThreadItems([assistant('a', 'merged [#198](https://example.com/pull/198) today')], 'https://example.com/pull', { limit: 1 });

    expect(hit!.snippet.slice(hit!.matchStart, hit!.matchStart + hit!.matchLength)).toBe('https://example.com/pull');
    expect(textsFound('merged [#198](https://example.com/pull/198) today', 'example.com/pull')).toBe(true);
    expect(textsFound('read [the docs][ref]\n\n[ref]: https://example.com/needle', 'https://example.com/needle')).toBe(true);
});

test('finds a path or a name that Markdown takes marks from', () => {
    expect(textsFound('look at src/__tests__/lexer.ts please', 'src/__tests__/lexer.ts')).toBe(true);
    expect(textsFound('rename __init__ to init', '__init__')).toBe(true);
    expect(textsFound('the glob packages/*/src/*.ts fails', 'packages/*/src/*.ts')).toBe(true);
    expect(textsFound('it is in C:\\Users\\sam\\_cache', 'C:\\Users\\sam\\_cache')).toBe(true);
});

test('searches the fallback of a UI block rather than its source', () => {
    const text = 'Before\n\n```intelligent-ui\n{"needle":true}\n```\n\nAfter';
    const start = text.indexOf('```');
    const end = text.lastIndexOf('```') + 3;
    const item: ChatItem = {
        ...(assistant('a', text) as Extract<ChatItem, { kind: 'assistant' }>),
        ui: [{ id: 'b1', revision: 1, start, end, fallback: 'Three open tasks', status: 'ready' } as never]
    };

    expect(searchThreadItems([item], 'needle', { limit: 1 })).toEqual([]);
    expect(searchThreadItems([item], 'open tasks After', { limit: 1 })).toHaveLength(1);
});

/* Whether the message as it reads holds the query, with every message parsed. */
function reads(text: string, query: string): boolean {
    return readText(text).search(new RegExp(query.replace(/\s+/g, ' ').replace(/[$()*+.?[\\\]^{|}]/g, '\\$&'), 'i')) !== -1;
}

test('leaves a message unparsed when it holds an entity and not the word', () => {
    const text = 'Use `&lt;div&gt;` &amp; <span title="a &quot;b&quot;"> with &name; and caf&eacute; or &#99;ode';

    expect(mayMatch(text, searchWords('needle'))).toBe(false);
    expect(mayMatch(text, searchWords('café needle'))).toBe(false);
    expect(mayMatch(text, searchWords('café code name'))).toBe(true);
});

test('finds a word whatever stands in it or around it', () => {
    const cases: [text: string, query: string][] = [
        ['a &lt;div&gt; &amp; more', '<div> & more'],
        ['say &quot;hello&quot; &#38; it&#x27;s fine', '"hello" & it\'s'],
        ['&#99;af&eacute; open', 'CAFÉ'],
        ['`&eacute;` stays', '&eacute;'],
        ['&amp;eacute; stays', '&eacute;'],
        ['int *p = &name; ok', '&name;'],
        ['un**be**liev&#97;ble &lt;', 'unbelievable'],
        ['&lt; [PR](<https://example.com/a b>)s wait', 'PRs wait'],
        ['&lt; [PR](https://example.com/a_(b_(c)))s wait', 'PRs wait'],
        ['&lt; [PR](https://example.com "the \\"first\\"")s wait', 'PRs wait'],
        ['&lt; a![b](c.png)d', 'abd'],
        ['&lt; [PR]s wait\n\n[PR]: https://example.com', 'PRs wait'],
        ['&lt; \\[a](**un**believable)', 'unbelievable'],
        ['&lt; ][PR](https://example.com)s wait', 'PRs wait'],
        ['&lt; ΟΔΟΣ', 'οδοσ'],
        ['&lt; οδοσ', 'ΟΔΟΣ'],
        ['Straße &gt; weg', 'STRAßE'],
        ['日本**語** &lt; 𝒳y', '日本語'],
        ['C:\\\\tmp &lt;\nnext line', 'c:\\tmp < next']
    ];

    for (const [text, query] of cases) {
        expect([text, query, reads(text, query)]).toEqual([text, query, true]);
        expect([text, query, textsFound(text, query)]).toEqual([text, query, true]);
    }
});

test('finds in a mix of marks, links and entities what it finds with every message parsed', () => {
    const parts = ['ab', 'Cd', 'é', 'Σ', 'ς', ' ', '\n', '\n\n', '<', '>', '&', '"', "'", '\\', '*', '**', '_', '`', '~~', '<b>', '<br>'];
    const marked = ['&lt;', '&amp;', '&quot;', '&nbsp;', '&eacute;', '&#97;', '&#x42;', '&ab;', '[ab](cd)', '[Cd](<a b>)', '![é](ab "Cd")', '[ab][cd]'];
    const queries = ['ab', 'abab', 'CD', 'abcd', 'éab', 'É', 'σ', 'abΣ', 'a', 'ab cd', '<', '&', '"', '&ab;', 'ab<cd', '\\', 'ab\ncd', '<b>', 'eacute'];
    const all = [...parts, ...marked];
    let seed = 7;

    const next = (below: number): number => {
        seed = (seed * 48271) % 2147483647;

        return seed % below;
    };

    const missed: [string, string][] = [];

    for (let i = 0; i < 400; i++) {
        const text = Array.from({ length: 2 + next(8) }, () => all[next(all.length)]).join('');

        for (const query of queries) {
            if (reads(text, query) && !textsFound(text, query)) {
                missed.push([text, query]);
            }
        }
    }

    expect(missed).toEqual([]);
});
