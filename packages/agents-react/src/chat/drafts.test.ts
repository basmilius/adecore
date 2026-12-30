import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { CHAT_ATTACHMENTS_MAX_COUNT } from '@adecore/agent-contracts';
import { lendLocalStorage } from '../local-storage.fixture.test';
import { shownChips } from './draft-chips';
import {
    DRAFT_WRITE_DELAY_MS,
    draftWithLineFeeds,
    EMPTY_DRAFT,
    flushDrafts,
    giveBackUnsent,
    joinDrafts,
    offerDraft,
    outgoingMessage,
    packDraft,
    readDraft,
    sentDraft,
    takeBackIntoDraft,
    takeDraftOffers,
    useDrafts,
    unpackDraft,
    withText,
    writeDraft,
    writeDraftSoon,
    type ChatDraft
} from './drafts';
import { draftPills, FILE_PLACEHOLDER, fromWire, IMAGE_PLACEHOLDER, placeholderOf, toWire, uploadKey, type ImageRef } from './image-refs';
import { composerMarkdown } from './label-pills';
import { chipRanges, presentReferences } from './mentions';
import { promptPicks } from './ui/composer/prompt-picks';

describe('text offered to a chat prompt', () => {
    test('goes under what was typed, never over it', () => {
        expect(withText(EMPTY_DRAFT, 'Results').text).toBe('Results');
        expect(withText({ ...EMPTY_DRAFT, text: 'Look at this  \n' }, 'Results').text).toBe('Look at this\n\nResults');
    });

    test('a composer on screen takes it, and only the one of that chat', () => {
        const taken: string[] = [];
        const off = takeDraftOffers('chat-a', (text) => taken.push(text));
        const other = takeDraftOffers('chat-b', () => taken.push('wrong'));
        offerDraft('chat-a', 'Results');
        expect(taken).toEqual(['Results']);
        off();
        other();
    });
});

test('a composer takes what is offered again once the second one of its chat goes', () => {
    const taken: string[] = [];
    const first = takeDraftOffers('chat-a', (text) => taken.push(`first ${text}`));
    const second = takeDraftOffers('chat-a', (text) => taken.push(`second ${text}`));
    offerDraft('chat-a', 'one');
    second();
    offerDraft('chat-a', 'two');
    first();
    expect(taken).toEqual(['second one', 'first two']);
});

function shownIn({ text, mentions, skills, referenceNames = {} }: ChatDraft): string[] {
    return shownChips(
        { text, mentions, skills },
        Object.entries(referenceNames).map(([id, name]) => ({ id, name }))
    )
        .filter(({ kind }) => kind === 'reference')
        .map(({ value }) => value);
}

describe('a queued message taken back to edit', () => {
    const upload = (name: string) => ({ name, mime: 'text/plain', data: 'aGVsbG8=' });

    test('fills an empty composer as it was queued', () => {
        const taken = {
            text: 'see @src/a.ts',
            mentions: ['src/a.ts'],
            skills: ['review'],
            chats: ['chat-a'],
            attachments: [upload('a.txt')],
            references: ['view-a']
        };

        expect(takeBackIntoDraft(EMPTY_DRAFT, taken)).toEqual({ draft: taken, rejected: [] });
    });

    test('goes above what was typed since, with a blank line between, joins its mentions, chats and files', () => {
        const current = {
            text: 'and @src/b.ts',
            mentions: ['src/b.ts', 'src/a.ts'],
            skills: [],
            chats: ['chat-b', 'chat-a'],
            attachments: [upload('b.txt')],
            references: ['node-b']
        };

        const taken = {
            text: 'see @src/a.ts\n',
            mentions: ['src/a.ts'],
            skills: ['review'],
            chats: ['chat-a'],
            attachments: [upload('a.txt')],
            references: ['view-a', 'node-b']
        };

        expect(takeBackIntoDraft(current, taken).draft).toEqual({
            text: 'see @src/a.ts\n\nand @src/b.ts',
            mentions: ['src/a.ts', 'src/b.ts'],
            skills: ['review'],
            chats: ['chat-a', 'chat-b'],
            attachments: [upload('a.txt'), upload('b.txt')],
            references: ['view-a', 'node-b']
        });
    });

    test('joins all of it or none: with a file past the limit the draft stays as it was, and the file is named', () => {
        const current = {
            ...EMPTY_DRAFT,
            text: 'typed',
            attachments: Array.from({ length: CHAT_ATTACHMENTS_MAX_COUNT - 1 }, (_, i) => upload(`held-${i}.txt`))
        };
        const merged = takeBackIntoDraft(current, { ...EMPTY_DRAFT, text: 'taken', attachments: [upload('fits.txt'), upload('over.txt')] });
        expect(merged.draft).toBe(current);
        expect(merged.rejected).toEqual([{ name: 'over.txt', reason: `At most ${CHAT_ATTACHMENTS_MAX_COUNT} files per message` }]);
    });

    test('keeps the names both sides spelled their picks with', () => {
        const merged = takeBackIntoDraft(
            { ...EMPTY_DRAFT, text: 'and #Board', references: ['view-b'], referenceNames: { 'view-b': 'Board' } },
            { ...EMPTY_DRAFT, text: 'see #Sketch', references: ['view-a'], referenceNames: { 'view-a': 'Sketch' } }
        ).draft;

        expect(merged.referenceNames).toEqual({ 'view-a': 'Sketch', 'view-b': 'Board' });
    });

    test('keeps the name in the text that comes back over the newer one an emptied box still holds', () => {
        const merged = takeBackIntoDraft(
            { ...EMPTY_DRAFT, references: ['view-a'], referenceNames: { 'view-a': 'Sketch v2' } },
            { ...EMPTY_DRAFT, text: 'see #Sketch', references: ['view-a'], referenceNames: { 'view-a': 'Sketch' } }
        ).draft;

        expect(merged.referenceNames).toEqual({ 'view-a': 'Sketch' });
    });

    test('keeps the name a text still holds over one of a pick that was deleted', () => {
        const old = { ...EMPTY_DRAFT, text: 'see #Old', references: ['view-a'], referenceNames: { 'view-a': 'Old' } };
        const deleted = { ...EMPTY_DRAFT, text: 'more', references: ['view-a'], referenceNames: { 'view-a': 'New' } };

        for (const [above, below] of [
            [old, deleted],
            [deleted, old]
        ] as const) {
            const { draft } = joinDrafts(above, below);
            expect(draft.referenceNames).toEqual({ 'view-a': 'Old' });
            expect(draft.text).toContain('#Old');
        }
    });

    test('numbers a name that both texts hold for another thing, so each still finds its own', () => {
        const draftOf = (id: string, text = 'see #Plan'): ChatDraft => ({ ...EMPTY_DRAFT, text, references: [id], referenceNames: { [id]: 'Plan' } });
        const { draft } = joinDrafts(draftOf('one'), draftOf('two', '#Plan first'));
        const { draft: three } = joinDrafts(draft, draftOf('three'));

        expect(three.text).toBe('see #Plan\n\n#Plan 2 first\n\nsee #Plan 3');
        expect(three.referenceNames).toEqual({ one: 'Plan', two: 'Plan 2', three: 'Plan 3' });
        const tokens = Object.entries(three.referenceNames!).map(([id, name]) => ({ id, name }));
        expect(presentReferences(three.text, three.references, tokens)).toEqual(['one', 'two', 'three']);
    });

    test('takes no number that already stands in a text, nor a name a deleted pick still holds', () => {
        const idsIn = ({ text, references, referenceNames = {} }: ChatDraft): string[] =>
            presentReferences(
                text,
                references,
                Object.entries(referenceNames).map(([id, name]) => ({ id, name }))
            );
        const plan = { ...EMPTY_DRAFT, text: 'see #Plan', references: ['two'], referenceNames: { two: 'Plan' } };

        const counted = joinDrafts({ ...EMPTY_DRAFT, text: '#Plan 2 weeks', references: ['one'], referenceNames: { one: 'Plan' } }, plan).draft;
        expect(counted.text).toBe('#Plan 2 weeks\n\nsee #Plan 3');
        expect(idsIn(counted)).toEqual(['one', 'two']);

        const deleted = { ...EMPTY_DRAFT, text: '#Plan', references: ['one', 'two'], referenceNames: { one: 'Plan', two: 'Old' } };
        expect(idsIn(joinDrafts(deleted, plan).draft)).toEqual(['one', 'two']);
        expect(idsIn(joinDrafts(plan, { ...deleted, text: 'nothing' }).draft)).toEqual(['two']);

        // An id is the host's own, whatever an object already calls by that name.
        const named = { ...plan, references: ['constructor'], referenceNames: { constructor: 'Plan' } } as unknown as ChatDraft;
        expect(joinDrafts({ ...EMPTY_DRAFT, text: 'first' }, named).draft.text).toBe('first\n\nsee #Plan');
    });

    test('gives the longer name a number where the shorter one stands before the same words', () => {
        const plan = { ...EMPTY_DRAFT, text: '#Plan 2 weeks', references: ['one'], referenceNames: { one: 'Plan' } };
        const second = { ...EMPTY_DRAFT, text: 'see #Plan 2', references: ['two'], referenceNames: { two: 'Plan 2' } };
        const idsIn = ({ text, references, referenceNames = {} }: ChatDraft): string[] =>
            presentReferences(
                text,
                references,
                Object.entries(referenceNames).map(([id, name]) => ({ id, name }))
            );

        const { draft } = joinDrafts(plan, second);
        expect(draft.text).toBe('#Plan 2 weeks\n\nsee #Plan 2 2');
        expect(idsIn(draft)).toEqual(['one', 'two']);

        // The words of a person stay as typed, also where the longer name stands above them.
        const { draft: turned } = joinDrafts(second, plan);
        expect(turned.text).toBe('see #Plan 2 2\n\n#Plan 2 weeks');
        expect(idsIn(turned)).toEqual(['two', 'one']);

        const deleted = joinDrafts(plan, { ...second, text: 'nothing' }).draft;
        expect(idsIn(deleted)).toEqual(['one']);
    });

    test('checks a number against the text as it reads once its shared names are renamed', () => {
        const above = { ...EMPTY_DRAFT, text: 'see #Plan', references: ['one'], referenceNames: { one: 'Plan' } };
        const below = { ...EMPTY_DRAFT, text: 'check #Old 2 and #Plan', references: ['one', 'two'], referenceNames: { one: 'Old', two: 'Plan' } };
        const { draft } = joinDrafts(above, below);

        expect(draft.text).toBe('see #Plan\n\ncheck #Plan 2 and #Plan 3');
        expect(draft.referenceNames).toEqual({ one: 'Plan', two: 'Plan 3' });
    });

    test('renames no word of a file mention, code or a pill', () => {
        const a = { name: 'a.png', mime: 'image/png', data: 'aGVsbG8=' };
        const text = 'see #Plan 2 in @docs #Plan 2.md and `echo #Plan 2` with [image]\n\n```sh\nrun #Plan 2\n```';
        const from = text.indexOf('[image]');

        const above = {
            ...EMPTY_DRAFT,
            text,
            mentions: ['docs #Plan 2.md'],
            attachments: [a],
            imageRefs: [{ from, to: from + 7, key: uploadKey(a) }],
            references: ['two', 'pill'],
            referenceNames: { two: 'Plan 2', pill: 'x [image]' }
        };

        const below = { ...EMPTY_DRAFT, text: '#Plan 2 weeks', references: ['one'], referenceNames: { one: 'Plan' } };
        const { draft } = joinDrafts(above, below);

        expect(draft.text).toBe(`${text.replace('#Plan 2', '#Plan 2 2')}\n\n#Plan 2 weeks`);
        expect(chipRanges(draft.text, draft.mentions).map(({ value }) => value)).toEqual(['docs #Plan 2.md']);
        expect(draft.imageRefs!.map((ref) => draft.text.slice(ref.from, ref.to))).toEqual(['[image]']);
    });

    test('leaves a pill alone that a name reaches over', () => {
        const a = { name: 'a.png', mime: 'image/png', data: 'aGVsbG8=' };
        const imageRefs = [{ from: 8, to: 15, key: uploadKey(a) }];
        const names = { one: 'Plan [image]' };
        const below = { ...EMPTY_DRAFT, text: 'a #Plan [image]', attachments: [a], imageRefs, references: ['one'], referenceNames: names };
        const { draft } = joinDrafts({ ...EMPTY_DRAFT, text: '#Old', references: ['one'], referenceNames: { one: 'Old' } }, below);

        expect(draft.text).toBe('#Old\n\na #Plan [image]');
        expect(draft.imageRefs).toHaveLength(1);
    });

    test('reads the texts a few times, however many numbers stand in them', () => {
        const lines = Array.from({ length: 800 }, (_, i) => `#A ${i + 2}`).join('\n');
        const above = { ...EMPTY_DRAFT, text: lines, references: ['one'], referenceNames: { one: 'A' } };
        const below = { ...EMPTY_DRAFT, text: 'see #A', references: ['two'], referenceNames: { two: 'A' } };
        const searches = spyOn(String.prototype, 'indexOf');
        const { draft } = joinDrafts(above, below);
        const count = searches.mock.calls.length;
        searches.mockRestore();

        expect(draft.referenceNames).toEqual({ one: 'A', two: 'A 802' });
        // One reading looks for each of the two names from each of the 800 places.
        expect(count).toBeLessThan(20_000);
    });

    test('numbers a name that would make a file mention of the other draft swallow it', () => {
        const above = {
            ...EMPTY_DRAFT,
            text: 'see #Plan and @docs #Plan.md',
            mentions: ['docs #Plan.md'],
            references: ['view-a'],
            referenceNames: { 'view-a': 'Plan' }
        };

        const below = { ...EMPTY_DRAFT, text: 'see @docs #Old.md', mentions: ['docs'], references: ['view-a'], referenceNames: { 'view-a': 'Old' } };
        const { draft } = joinDrafts(above, below);

        expect(draft.text).toBe('see #Plan 2 and @docs #Plan.md\n\nsee @docs #Plan 2.md');
        expect(draft.referenceNames).toEqual({ 'view-a': 'Plan 2' });

        const chips = chipRanges(draft.text, draft.mentions, [], [], [{ id: 'view-a', name: 'Plan 2' }]);
        expect(chips.map(({ value }) => value)).toEqual(['view-a', 'docs #Plan.md', 'docs', 'view-a']);
    });

    test('leaves the words of a reference that no number keeps out of a file mention', () => {
        const above = {
            ...EMPTY_DRAFT,
            text: 'see #Plan in @docs #Plan',
            mentions: ['docs #Plan'],
            references: ['view-a'],
            referenceNames: { 'view-a': 'Plan' }
        };
        const below = { ...EMPTY_DRAFT, text: '@docs #Old', mentions: ['docs'], references: ['view-a'], referenceNames: { 'view-a': 'Old' } };
        const { draft } = joinDrafts(above, below);

        expect(draft.text).toBe('see #Plan in @docs #Plan\n\n@docs Old');
        expect(shownIn(draft)).toEqual(['view-a']);
    });

    test('keeps a reference in indented text on its view, as anywhere the editor draws a chip', () => {
        const plan = (id: string, text = '    #Plan'): ChatDraft => ({ ...EMPTY_DRAFT, text, references: [id], referenceNames: { [id]: 'Plan' } });
        const two = joinDrafts(plan('a'), plan('b')).draft;

        expect(two.text).toBe('    #Plan\n\n    #Plan 2');
        expect(shownIn(two)).toEqual(['a', 'b']);
        expect(shownIn(joinDrafts(two, plan('c', 'see #Plan')).draft)).toEqual(['a', 'b', 'c']);
    });

    test('joins and sends every file and skill of both, also one whose chip is hidden in the joined text', () => {
        const picksIn = (draft: ChatDraft) => promptPicks(draft, { items: [], chatsOnly: false });
        const above = { ...EMPTY_DRAFT, text: 'read @Makefile (old)', mentions: ['Makefile'] };
        const files = joinDrafts(above, { ...above, mentions: ['Makefile (old)'] }).draft;
        expect(picksIn(files).mentions?.toSorted()).toEqual(['Makefile', 'Makefile (old)']);

        // Under a list the indent is the item's, so what was drawn in it is a code span now.
        const code = { ...EMPTY_DRAFT, text: '    `run @src/a.ts $review now`', mentions: ['src/a.ts'], skills: ['review'] };
        const list = joinDrafts({ ...EMPTY_DRAFT, text: '- item' }, code).draft;
        expect(picksIn(list)).toMatchObject({ mentions: ['src/a.ts'], skills: ['review'] });
    });

    test('gives a pick that was deleted no part in the join', () => {
        const above = {
            ...EMPTY_DRAFT,
            text: 'see #Plan',
            references: ['a', 'b'],
            referenceNames: { b: 'Plan', a: 'Plan' }
        };

        const below = { ...EMPTY_DRAFT, text: 'and #Plan', references: ['b'], referenceNames: { b: 'Plan' } };
        const { draft } = joinDrafts(above, below);

        expect(draft.text).toBe('see #Plan\n\nand #Plan 2');
        expect(shownIn(draft)).toEqual(['a', 'b']);

        const gone = joinDrafts({ ...above, references: ['c'], referenceNames: { c: 'Plan' }, text: 'nothing' }, below).draft;
        expect(gone.references).toEqual(['b']);
        expect(gone.referenceNames).toEqual({ b: 'Plan' });
    });

    test('ends where one name holds the other', () => {
        const above = { ...EMPTY_DRAFT, text: '    #Release #Plan', references: ['a'], referenceNames: { a: 'Release #Plan' } };
        const below = { ...EMPTY_DRAFT, text: 'see #Release #Plan', references: ['b'], referenceNames: { b: 'Plan' } };

        expect(shownIn(joinDrafts(above, below).draft)).toEqual(['a', 'b']);
        expect(shownIn(joinDrafts(below, above).draft)).toEqual(['b', 'a']);
    });

    test('leaves the words of a reference that falls in an open fence, which no later join can point elsewhere', () => {
        const plan = (id: string, text: string): ChatDraft => ({ ...EMPTY_DRAFT, text, references: [id], referenceNames: { [id]: 'Plan' } });
        const open = joinDrafts({ ...EMPTY_DRAFT, text: '```\ncode' }, plan('a', 'see #Plan')).draft;
        expect(open.text).toBe('```\ncode\n\nsee Plan');

        const sharp = { ...EMPTY_DRAFT, text: 'check #C# or #F#', references: ['a', 'b'], referenceNames: { a: 'C#', b: 'F#' } };
        expect(joinDrafts({ ...EMPTY_DRAFT, text: '```\ncode' }, sharp).draft.text).toBe('```\ncode\n\ncheck C# or F#');

        const more = joinDrafts(plan('c', '#Plan\n\n```'), open).draft;
        expect(shownIn(more)).toEqual(['c']);
    });

    test('makes no reference of words that were typed in the other draft', () => {
        const picked = { ...EMPTY_DRAFT, text: 'see #Plan', references: ['a'], referenceNames: { a: 'Plan' } };

        expect(joinDrafts(picked, { ...EMPTY_DRAFT, text: 'the tag #Plan' }).draft.text).toBe('see #Plan 2\n\nthe tag #Plan');
        // A message from before the names were kept points at it all the same.
        expect(joinDrafts({ ...EMPTY_DRAFT, text: 'on #Plan', references: ['a'] }, picked).draft.text).toBe('on #Plan\n\nsee #Plan');
    });

    test('shows the same chips once the white space around a message is gone', () => {
        for (const text of ['  - topic\n\n      - #Plan', '    echo #Plan']) {
            const draft = { ...EMPTY_DRAFT, text, references: ['one'], referenceNames: { one: 'Plan' } };
            const back = sentDraft({ ...outgoingMessage(draft), references: ['one'], referenceNames: { one: 'Plan' } }, []);

            expect(shownChips(back, [{ id: 'one', name: 'Plan' }]).map(({ value }) => value)).toEqual(['one']);
            expect(shownChips(draft, [{ id: 'one', name: 'Plan' }]).map(({ value }) => value)).toEqual(['one']);
        }
    });

    test('looks for a name in code once, however many other names stand between', () => {
        const above = {
            ...EMPTY_DRAFT,
            text: Array.from({ length: 1600 }, () => '#A `echo #B now`').join('\n'),
            references: ['one'],
            referenceNames: { one: 'A' }
        };

        const below = { ...EMPTY_DRAFT, text: 'see #B', references: ['two'], referenceNames: { two: 'B' } };
        const searches = spyOn(String.prototype, 'indexOf');
        const { draft } = joinDrafts(above, below);
        const count = searches.mock.calls.length;
        searches.mockRestore();

        expect(draft.referenceNames).toEqual({ one: 'A', two: 'B' });
        expect(count).toBeLessThan(20_000);
    });

    test('reads a long chain of names a bounded number of times, and points none at another view', () => {
        const nameOf = (last: number): string => Array.from({ length: last + 1 }, (_, i) => `N${last - i}`).join(' #');
        const ids = Array.from({ length: 120 }, (_, i) => `view-${i}`);
        const referenceNames = Object.fromEntries(ids.map((id, i) => [id, nameOf(i)]));
        const chain = { ...EMPTY_DRAFT, text: ids.map((id) => `#${referenceNames[id]}`).join('\n'), references: ids, referenceNames };
        const readings = spyOn(composerMarkdown, 'parse');
        const { draft } = joinDrafts({ ...EMPTY_DRAFT, text: `typed #${nameOf(120)}` }, chain);
        const count = readings.mock.calls.length;
        readings.mockRestore();

        expect(count).toBeLessThan(20);
        expect(shownIn(draft)).toEqual(ids.filter((id) => draft.references.includes(id)));
    });

    test('numbers a name against the ones a message from the queue was sent with', () => {
        const queued = { text: 'see #Plan', references: ['one'], referenceNames: { one: 'Plan' } };
        const typed = { ...EMPTY_DRAFT, text: 'and #Plan', references: ['two'], referenceNames: { two: 'Plan' } };

        expect(takeBackIntoDraft(typed, sentDraft(queued, [])).draft).toMatchObject({
            text: 'see #Plan\n\nand #Plan 2',
            referenceNames: { one: 'Plan', two: 'Plan 2' }
        });

        // One queued before the names were kept comes back as it did.
        expect(sentDraft({ text: 'see #Plan', references: ['one'] }, [])).not.toHaveProperty('referenceNames');
    });

    test('gives two names of one thing the same spelling, and its files stay in place', () => {
        const a = { name: 'a.png', mime: 'image/png', data: 'aGVsbG8=' };
        const above = { ...EMPTY_DRAFT, text: 'see #Old', references: ['view-a'], referenceNames: { 'view-a': 'Old' } };
        const text = '#New name and [image]';

        const below = {
            ...EMPTY_DRAFT,
            text,
            attachments: [a],
            imageRefs: [{ from: text.indexOf('['), to: text.length, key: uploadKey(a) }],
            references: ['view-a'],
            referenceNames: { 'view-a': 'New name' }
        };

        const { draft } = joinDrafts(above, below);
        expect(draft.text).toBe('see #Old\n\n#Old and [image]');
        expect(draft.referenceNames).toEqual({ 'view-a': 'Old' });
        expect(draft.imageRefs!.map((ref) => draft.text.slice(ref.from, ref.to))).toEqual(['[image]']);
    });
});

describe('a draft with quotes', () => {
    const source = { kind: 'reply' as const, itemId: 'answer-1' };
    const text = 'One.\nWhy?\nTwo.\n';
    const quotes = [
        { from: 0, to: 4, answer: { from: 5, to: 9 }, source },
        { from: 10, to: 14, answer: { from: 15, to: 15 }, source }
    ];
    const quoted: ChatDraft = { ...EMPTY_DRAFT, text, quotes };

    test('survives a write and a read', () => {
        writeDraft('chat-quote', quoted);
        expect(readDraft('chat-quote')).toEqual(quoted);
        writeDraft('chat-quote', EMPTY_DRAFT);
    });

    test('keeps its places over the labels when its files are left out', () => {
        const shot = { name: 'a.png', mime: 'image/png', data: 'AAAA' };
        const draft = { ...quoted, text: 'One.\n[image]\nTwo.\n', attachments: [shot], imageRefs: [{ from: 5, to: 12, key: uploadKey(shot) }] };
        draft.quotes = [
            { from: 0, to: 4, answer: { from: 5, to: 12 }, source },
            { from: 13, to: 17, answer: { from: 18, to: 18 }, source }
        ];
        const read = unpackDraft(packDraft(draft, { files: false }));

        expect(read.text).toBe('One.\n[Image #1]\nTwo.\n');
        expect(read.quotes?.map((quote) => read.text.slice(quote.from, quote.to))).toEqual(['One.', 'Two.']);
    });

    test('drops a quote its text no longer holds, and keeps the words', () => {
        expect(unpackDraft({ text: 'One. Why?', quotes })).toEqual({ ...EMPTY_DRAFT, text: 'One. Why?' });
    });

    test('from before `quotes` reads as one point that the whole text answers, its pills moved along', () => {
        const old = {
            text: 'Why [image]?\n\nReally.',
            quote: 'One.\nTwo.',
            quoteSource: 'answer-1',
            attachments: [{ name: 'a.png', mime: 'image/png', data: 'AAAA' }],
            imageRefs: [{ from: 4, to: 11, at: 0 }]
        };
        const read = unpackDraft(old);

        expect(read.text).toBe('One.\nTwo.\nWhy [image]?\n\nReally.');
        expect(read.quotes).toEqual([{ from: 0, to: 9, answer: { from: 10, to: 31 }, source }]);
        expect(read.imageRefs).toMatchObject([{ from: 14, to: 21 }]);
        expect(packDraft(read)).not.toHaveProperty('quote');
    });

    test('takes offered text under its last answer, which stays empty', () => {
        const next = withText(quoted, 'Results');

        expect(next.text).toBe('One.\nWhy?\nTwo.\n\nResults');
        expect(next.quotes).toEqual(quotes);
    });

    test('joins another one below it, each quote over its own words', () => {
        const both = joinDrafts(quoted, quoted).draft;
        expect(both.text).toBe(`${text}\n${text}`);
        expect(both.quotes?.map((quote) => both.text.slice(quote.from, quote.to))).toEqual(['One.', 'Two.', 'One.', 'Two.']);
    });
});

test('the views and nodes picked with # survive a write and a read', () => {
    writeDraft('chat-references', { ...EMPTY_DRAFT, text: 'Draw a sun in #Sketch', references: ['view-sketch'] });
    expect(readDraft('chat-references').references).toEqual(['view-sketch']);
    writeDraft('chat-references', EMPTY_DRAFT);
});

describe('pictures named in the text', () => {
    const picture = (name: string) => ({ name, mime: 'image/png', data: 'aGVsbG8=' });

    /* A draft whose text names each of `files` once, in order, with `between` after each. */
    const naming = (files: ReturnType<typeof picture>[], between = ' ') => {
        const imageRefs: ImageRef[] = [];
        let text = '';

        for (const file of files) {
            imageRefs.push({ from: text.length, to: text.length + IMAGE_PLACEHOLDER.length, key: uploadKey(file) });
            text += `${IMAGE_PLACEHOLDER}${between}`;
        }

        return { ...EMPTY_DRAFT, text: text.trimEnd(), attachments: files, imageRefs };
    };

    /* Browser storage for the length of a test; `quota` is the longest value it takes. */
    const withStorage = (quota?: number): Map<string, string> => {
        const storage = lendLocalStorage(quota);
        restore.push(storage.restore);

        return storage.items;
    };

    /* What a reload does: storage keeps what it holds, and the page forgets the rest. */
    const reload = (items: Map<string, string>): void => {
        const stored = [...items];
        writeDraft('chat-images', EMPTY_DRAFT);

        for (const [key, value] of stored) {
            items.set(key, value);
        }
    };

    const restore: Array<() => void> = [];

    afterEach(() => {
        writeDraft('chat-images', EMPTY_DRAFT);

        for (const undo of restore.splice(0)) {
            undo();
        }
    });

    test('a stored draft keeps its pills on the uploads it reads back, and no key', () => {
        const items = withStorage();
        const a = picture('a.png');
        const b = picture('a.png');
        const draft = naming([b, a]);
        writeDraft('chat-images', { ...draft, attachments: [a, b] });

        const stored = [...items.values()].join();
        expect(stored).not.toContain(uploadKey(a));
        expect(stored).not.toContain(uploadKey(b));

        const read = readDraft('chat-images');
        expect(read.attachments).not.toBe(draft.attachments);
        expect(read.imageRefs?.map((ref) => ref.key)).toEqual([uploadKey(read.attachments[1]!), uploadKey(read.attachments[0]!)]);
        expect(toWire(read).text).toBe('[Image #1] [Image #2]');
        expect(toWire(read).attachments).toEqual([b, a]);
    });

    test('a draft stored without its files keeps the labels a person can read, never a key or a range', () => {
        const a = picture('a.png');
        const b = picture('b.png');
        const draft = naming([b, a]);
        // Room for the text, not for the files.
        const items = withStorage(JSON.stringify({ 'chat-images': { ...draft, attachments: [] } }).length + 40);
        writeDraft('chat-images', { ...draft, attachments: [a, b] });

        const stored = [...items.values()].join();
        expect(stored).toContain('[Image #1] [Image #2]');
        expect(stored).not.toContain(IMAGE_PLACEHOLDER);
        expect(stored).not.toContain('imageRefs');
        reload(items);
        expect(readDraft('chat-images')).toMatchObject({ text: '[Image #1] [Image #2]', attachments: [] });
        expect(readDraft('chat-images').imageRefs).toBeUndefined();
    });

    test('a stored draft keeps the pill of a file that is no picture beside the pill of a picture', () => {
        const items = withStorage();
        const pdf = { name: 'spec.pdf', mime: 'application/pdf', data: 'aGVsbG8=' };
        const a = picture('a.png');
        const draft = {
            ...EMPTY_DRAFT,
            text: 'put [image] in [file]',
            attachments: [pdf, a],
            imageRefs: [
                { from: 4, to: 11, key: uploadKey(a) },
                { from: 15, to: 21, key: uploadKey(pdf) }
            ]
        };
        writeDraft('chat-images', draft);

        expect([...items.values()].join()).not.toContain(uploadKey(pdf));

        const read = readDraft('chat-images');
        expect(read.text).toBe('put [image] in [file]');
        expect(read.imageRefs?.map((ref) => ref.key)).toEqual([uploadKey(read.attachments[1]!), uploadKey(read.attachments[0]!)]);
        expect(toWire(read)).toEqual({ text: 'put [Image #1] in [File #1]', attachments: [a, pdf] });
    });

    test('a draft with a file stored without its files keeps the label of the file, never its placeholder', () => {
        const pdf = { name: 'spec.pdf', mime: 'application/pdf', data: 'aGVsbG8='.repeat(40) };
        const draft = { ...EMPTY_DRAFT, text: 'read [file]', attachments: [pdf], imageRefs: [{ from: 5, to: 11, key: uploadKey(pdf) }] };
        // Room for the text, not for the file.
        const items = withStorage(JSON.stringify({ 'chat-images': { ...draft, attachments: [] } }).length + 40);
        writeDraft('chat-images', draft);

        const stored = [...items.values()].join();
        expect(stored).toContain('read [File #1]');
        expect(stored).not.toContain(FILE_PLACEHOLDER);
        reload(items);
        expect(readDraft('chat-images')).toMatchObject({ text: 'read [File #1]', attachments: [] });
    });

    test('files storage has no room for are in the draft while the page lives, unless another window wrote it since', () => {
        const draft = naming([picture('a.png'), picture('b.png')]);
        const items = withStorage(JSON.stringify({ 'chat-images': { ...draft, attachments: [] } }).length + 40);
        writeDraft('chat-images', draft);
        expect(readDraft('chat-images')).toEqual(draft);

        const [key] = items.keys();
        items.set(key!, JSON.stringify({ 'chat-images': { text: 'typed elsewhere' } }));
        expect(readDraft('chat-images')).toMatchObject({ text: 'typed elsewhere', attachments: [] });
    });

    test('two messages that each name a "file 1" read 1 and 2 once joined, and their pictures count apart', () => {
        const first = { name: 'first.pdf', mime: 'application/pdf', data: 'aGVsbG8=' };
        const second = { name: 'second.txt', mime: 'text/plain', data: 'aGVsbG8=' };
        const shot = picture('shot.png');
        const current = {
            ...EMPTY_DRAFT,
            text: 'and [file] with [image]',
            attachments: [second, shot],
            imageRefs: [
                { from: 4, to: 10, key: uploadKey(second) },
                { from: 16, to: 23, key: uploadKey(shot) }
            ]
        };
        const message = { text: 'see [File #1]\n' };
        const merged = takeBackIntoDraft(current, sentDraft(message, [first])).draft;

        expect(merged.text).toBe('see [file]\n\nand [file] with [image]');
        expect(toWire(merged)).toEqual({ text: 'see [File #1]\n\nand [File #2] with [Image #1]', attachments: [first, second, shot] });
    });

    test('text offered to a chat without a composer goes under the text and leaves its pills standing', () => {
        withStorage();
        const a = picture('a.png');
        writeDraft('chat-images', naming([a]));
        offerDraft('chat-images', 'Compare with [Image #1]');

        const read = readDraft('chat-images');
        expect(read.text).toBe('[image]\n\nCompare with [Image #1]');
        expect(read.imageRefs).toEqual([{ from: 0, to: 7, key: uploadKey(read.attachments[0]!) }]);
    });

    test('two messages that each name an "image 1" read 1 and 2 once joined', () => {
        const first = picture('first.png');
        const second = picture('second.png');
        const current = { ...naming([second]), text: 'and [image]', imageRefs: [{ from: 4, to: 11, key: uploadKey(second) }] };
        const message = { text: 'see [Image #1]\n' };
        const merged = takeBackIntoDraft(current, sentDraft(message, [first])).draft;

        expect(merged.text).toBe('see [image]\n\nand [image]');
        expect(merged.imageRefs?.map((ref) => ref.key)).toEqual([uploadKey(first), uploadKey(second)]);
        expect(toWire(merged)).toEqual({ text: 'see [Image #1]\n\nand [Image #2]', attachments: [first, second] });
    });

    test('a message taken into an empty composer keeps its pills where they were', () => {
        const a = picture('a.png');
        const taken = sentDraft({ text: 'see [Image #1]' }, [a]);
        expect(takeBackIntoDraft({ ...EMPTY_DRAFT, text: '  ' }, taken).draft.imageRefs).toEqual(taken.imageRefs);
    });

    test('a message with a pill whose file does not fit is not joined at all, so no placeholder is left that names nothing', () => {
        const held = Array.from({ length: CHAT_ATTACHMENTS_MAX_COUNT }, (_, i) => picture(`held-${i}.png`));
        const over = picture('over.png');
        const current = { ...EMPTY_DRAFT, text: 'typed', attachments: held };
        const merged = takeBackIntoDraft(current, naming([over]));

        expect(merged.rejected.map((entry) => entry.name)).toEqual(['over.png']);
        expect(merged.draft).toBe(current);
        expect(toWire(merged.draft).text).not.toContain(IMAGE_PLACEHOLDER);
    });

    describe('a message the host did not take', () => {
        test('comes back as the draft it was, above what was typed since', () => {
            const a = picture('a.png');
            const b = picture('b.png');
            const unsent = {
                ...naming([a]),
                text: 'sent [image]',
                imageRefs: [{ from: 5, to: 12, key: uploadKey(a) }]
            };
            const since = { ...naming([b]), text: 'since [image]', imageRefs: [{ from: 6, to: 13, key: uploadKey(b) }] };
            const back = giveBackUnsent(since, unsent);

            expect(back.rejected).toEqual([]);
            expect(back.draft).toMatchObject({ text: 'sent [image]\n\nsince [image]', attachments: [a, b] });
            expect(toWire(back.draft).text).toBe('sent [Image #1]\n\nsince [Image #2]');
        });

        test('into an empty box it is the draft it was, with nothing joined', () => {
            const a = picture('a.png');
            const unsent = { ...naming([a]), referenceNames: { 'view-a': 'Sketch' } };
            expect(giveBackUnsent(EMPTY_DRAFT, unsent)).toEqual({ draft: unsent, rejected: [] });
        });

        test('the length limit counts the text the send hands over: trimmed, pills as labels', () => {
            const a = picture('a.png');
            const draft = { ...naming([a]), text: '  [image] and more \n\n', imageRefs: [{ from: 2, to: 9, key: uploadKey(a) }] };
            expect(outgoingMessage(draft).text).toBe('[Image #1] and more');
        });

        test('counts the room that files still being read are spoken for, also in a box that looks empty', () => {
            const a = picture('a.png');
            const reading = { count: CHAT_ATTACHMENTS_MAX_COUNT, bytes: 0 };

            expect(giveBackUnsent(EMPTY_DRAFT, naming([a]), reading)).toEqual({ draft: EMPTY_DRAFT, rejected: [expect.objectContaining({ name: 'a.png' })] });
            expect(giveBackUnsent(EMPTY_DRAFT, naming([a]), { count: CHAT_ATTACHMENTS_MAX_COUNT - 1, bytes: 0 }).rejected).toEqual([]);
        });

        test('names the files that no longer fit rather than drop them unseen', () => {
            const eight = Array.from({ length: CHAT_ATTACHMENTS_MAX_COUNT }, (_, i) => picture(`sent-${i}.png`));
            const back = giveBackUnsent({ ...EMPTY_DRAFT, attachments: [picture('added.png')] }, naming(eight));

            expect(back.rejected.map((entry) => entry.name)).toEqual([`sent-${CHAT_ATTACHMENTS_MAX_COUNT - 1}.png`]);
        });
    });
});

describe('a draft as the composer holds it', () => {
    const picture = { name: 'a.png', mime: 'image/png', data: 'AAAA' };

    test('holds line feeds alone, with every range over its placeholder', () => {
        const stored = {
            ...EMPTY_DRAFT,
            text: 'one\r\n[image]\r\ntwo',
            attachments: [picture],
            imageRefs: [{ from: 5, to: 12, key: uploadKey(picture) }]
        };
        const held = draftWithLineFeeds(stored);

        expect(held.text).toBe('one\n[image]\ntwo');
        expect(held.imageRefs).toEqual([{ from: 4, to: 11, key: uploadKey(picture) }]);
        expect(toWire(held)).toEqual({ text: 'one\n[Image #1]\ntwo', attachments: [picture] });
    });

    test('is the draft itself when its text holds no other line end', () => {
        const draft = { ...EMPTY_DRAFT, text: 'one\ntwo' };

        expect(draftWithLineFeeds(draft)).toBe(draft);
        expect(draftWithLineFeeds({ ...EMPTY_DRAFT, text: 'one\rtwo' })).toEqual({ ...EMPTY_DRAFT, text: 'one\ntwo' });
    });
});

describe('the text a draft leaves as, beside how the draft was read', () => {
    const kinds = [
        { kind: 'picture', mime: 'image/png', label: 'Image' },
        { kind: 'file', mime: 'application/pdf', label: 'File' }
    ];

    const leads = [
        { name: 'four spaces', lead: '    ' },
        { name: 'a tab', lead: '\t' },
        { name: 'blank lines and then four spaces', lead: '\n  \n    ' },
        { name: 'a blank line and then a tab', lead: '\n\t' }
    ];

    for (const { kind, mime, label } of kinds) {
        for (const { name, lead } of leads) {
            test(`a ${kind} named on a first line indented by ${name} is code in the draft and in what is sent`, () => {
                // The second file stands at the start of an indented line, the first in a sentence below it.
                const first = { name: `first.${kind}`, mime, data: 'AAAA' };
                const second = { name: `second.${kind}`, mime, data: 'AAAA' };
                const placeholder = placeholderOf(first);
                const text = `${lead}${placeholder}\n\nsee ${placeholder}  \n`;
                const sentence = text.lastIndexOf(placeholder);

                const draft = {
                    ...EMPTY_DRAFT,
                    text,
                    attachments: [first, second],
                    imageRefs: [
                        { from: lead.length, to: lead.length + placeholder.length, key: uploadKey(second) },
                        { from: sentence, to: sentence + placeholder.length, key: uploadKey(first) }
                    ]
                };

                expect(draftPills(draft.text, draft.imageRefs, draft.attachments).map((pill) => [pill.n, pill.pill])).toEqual([
                    [2, false],
                    [1, true]
                ]);

                const indent = lead.slice(lead.lastIndexOf('\n') + 1);
                const sent = outgoingMessage(draft).text;
                const files = toWire(draft).attachments;

                // The indentation that makes it code leaves with it; the blank lines before and the white space after do not.
                expect(sent).toBe(`${indent}[${label} #2]\n\nsee [${label} #1]`);
                expect(files).toEqual([first, second]);

                // Whoever reads the message finds one mention, of the first file, and sends it on unchanged.
                const back = fromWire(sent, files);
                expect(back.imageRefs.map((ref) => ref.key)).toEqual([uploadKey(first)]);
                expect(toWire({ ...back, attachments: files })).toEqual({ text: sent, attachments: files });
            });
        }
    }

    for (const { kind, mime, label } of kinds) {
        for (const { name, lead } of leads) {
            test(`a ${kind} in code on a first line indented by ${name} is still code after the message is taken back and sent again`, () => {
                const first = { name: `first.${kind}`, mime, data: 'AAAA' };
                const second = { name: `second.${kind}`, mime, data: 'AAAA' };
                const placeholder = placeholderOf(first);
                const text = `${lead}${placeholder}`;
                const draft = {
                    ...EMPTY_DRAFT,
                    text,
                    attachments: [first, second],
                    imageRefs: [{ from: lead.length, to: text.length, key: uploadKey(second) }]
                };

                expect(draftPills(draft.text, draft.imageRefs, draft.attachments).map((pill) => [pill.n, pill.pill])).toEqual([[2, false]]);

                // Round one: out of the composer.
                const indent = lead.slice(lead.lastIndexOf('\n') + 1);
                const sent = outgoingMessage(draft).text;
                const files = toWire(draft).attachments;
                expect(sent).toBe(`${indent}[${label} #2]`);
                expect(files).toEqual([first, second]);

                // Back out of the queue: no label is a pill, so the draft holds no range.
                const back = fromWire(sent, files);
                expect(back).toEqual({ text: sent, imageRefs: [] });
                const taken = takeBackIntoDraft(EMPTY_DRAFT, sentDraft({ text: sent }, files)).draft;
                expect(taken.imageRefs).toBeUndefined();

                // Round two: the same text and the same files in the same order, and still no mention for whoever reads it.
                expect(outgoingMessage(taken).text).toBe(sent);
                expect(toWire(taken).attachments).toEqual(files);
                expect(fromWire(outgoingMessage(taken).text, toWire(taken).attachments).imageRefs).toEqual([]);

                // And with something typed under it, which is how a message joins a box that was not empty.
                const joined = takeBackIntoDraft({ ...EMPTY_DRAFT, text: 'typed since' }, sentDraft({ text: sent }, files)).draft;
                expect(outgoingMessage(joined).text).toBe(`${sent}\n\ntyped since`);
            });
        }
    }

    test('a label a person typed in indented code leaves as code too, and text without a label leaves trimmed', () => {
        const file = { name: 'a.pdf', mime: 'application/pdf', data: 'AAAA' };

        expect(outgoingMessage({ ...EMPTY_DRAFT, text: '\n    [File #1]  \n', attachments: [file] }).text).toBe('    [File #1]');
        expect(outgoingMessage({ ...EMPTY_DRAFT, text: '\n    typed  \n', attachments: [file] }).text).toBe('typed');
        expect(outgoingMessage({ ...EMPTY_DRAFT, text: '\n    typed (File 1)  \n' }).text).toBe('typed (File 1)');
        expect(outgoingMessage({ ...EMPTY_DRAFT, text: '\n    [File #N] and [Image #  \n', attachments: [file] }).text).toBe('[File #N] and [Image #');
    });

    test('under a quote the indented first line is code as well', () => {
        const file = { name: 'a.pdf', mime: 'application/pdf', data: 'AAAA' };
        const draft = {
            ...EMPTY_DRAFT,
            text: 'you said\n    [file]',
            quotes: [{ from: 0, to: 8, answer: { from: 9, to: 19 } }],
            attachments: [file],
            imageRefs: [{ from: 13, to: 19, key: uploadKey(file) }]
        };

        expect(outgoingMessage(draft).text).toBe('> you said\n\n    [File #1]');
        expect(fromWire(outgoingMessage(draft).text, [file]).imageRefs).toEqual([]);
    });

    test('a pill on a first line that is no code leaves without the spaces before it, which mean nothing', () => {
        const file = { name: 'a.pdf', mime: 'application/pdf', data: 'AAAA' };
        const draft = { ...EMPTY_DRAFT, text: '\n  [file] here ', attachments: [file], imageRefs: [{ from: 3, to: 9, key: uploadKey(file) }] };

        expect(outgoingMessage(draft).text).toBe('[File #1] here');
        expect(fromWire(outgoingMessage(draft).text, [file]).imageRefs).toHaveLength(1);
    });

    test('a list item on the first line keeps its place, which the lines under it count from', () => {
        const first = { name: 'a.pdf', mime: 'application/pdf', data: 'AAAA' };
        const second = { name: 'b.pdf', mime: 'application/pdf', data: 'AAAA' };
        // Six columns are the item's own paragraph while its marker stands two columns in, and code once it stands at the edge.
        const text = '  - [file]\n\n      [file]';

        const draft = {
            ...EMPTY_DRAFT,
            text,
            attachments: [first, second],
            imageRefs: [
                { from: 4, to: 10, key: uploadKey(first) },
                { from: 18, to: 24, key: uploadKey(second) }
            ]
        };

        expect(draftPills(draft.text, draft.imageRefs, draft.attachments).map((pill) => pill.pill)).toEqual([true, true]);
        expect(outgoingMessage(draft).text).toBe('  - [File #1]\n\n      [File #2]');
        expect(fromWire(outgoingMessage(draft).text, [first, second]).imageRefs).toHaveLength(2);
    });
});

describe('drafts written while typing', () => {
    let writes = 0;
    let items = new Map<string, string>();
    let restoreStorage: () => void;

    beforeEach(() => {
        writes = 0;
        ({ items, restore: restoreStorage } = lendLocalStorage());
        const set = items.set.bind(items);

        items.set = (key, value) => {
            writes += 1;

            return set(key, value);
        };

        jest.useFakeTimers();
    });

    afterEach(() => {
        flushDrafts();
        jest.useRealTimers();
        restoreStorage();
    });

    const stored = (): Record<string, { text: string }> => JSON.parse([...items.values()][0] ?? '{}');
    const typed = (text: string): ChatDraft => ({ ...EMPTY_DRAFT, text });

    test('twenty keystrokes make one write, with the last text', () => {
        for (let i = 1; i <= 20; i++) {
            writeDraftSoon('chat-typing', typed('x'.repeat(i)));
            jest.advanceTimersByTime(5);
        }

        expect(writes).toBe(0);

        jest.advanceTimersByTime(DRAFT_WRITE_DELAY_MS);

        expect(writes).toBe(1);
        expect(stored()['chat-typing']?.text).toBe('x'.repeat(20));
    });

    test('typing that goes on still reaches storage every delay', () => {
        for (let i = 0; i < 40; i++) {
            writeDraftSoon('chat-typing', typed(`text ${i}`));
            jest.advanceTimersByTime(DRAFT_WRITE_DELAY_MS / 4);
        }

        expect(writes).toBe(10);
    });

    test('a flush writes the latest text of every chat that waits, at once', () => {
        writeDraftSoon('chat-a', typed('first'));
        writeDraftSoon('chat-a', typed('first, again'));
        writeDraftSoon('chat-b', typed('second'));
        flushDrafts();

        expect(stored()['chat-a']?.text).toBe('first, again');
        expect(stored()['chat-b']?.text).toBe('second');

        // The timer went with it: nothing is written twice.
        const done = writes;
        jest.advanceTimersByTime(DRAFT_WRITE_DELAY_MS * 2);

        expect(writes).toBe(done);
    });

    test('a write at once replaces what waited for that chat', () => {
        writeDraftSoon('chat-typing', typed('old'));
        writeDraft('chat-typing', EMPTY_DRAFT);
        jest.advanceTimersByTime(DRAFT_WRITE_DELAY_MS);

        expect(stored()['chat-typing']).toBeUndefined();
    });

    test('an empty draft deletes the stored one once it is written', () => {
        writeDraft('chat-typing', typed('kept'));
        writeDraftSoon('chat-typing', EMPTY_DRAFT);
        flushDrafts();

        expect(stored()['chat-typing']).toBeUndefined();
    });

    test('a read sees what waits, and the dot beside the chat follows at once', () => {
        writeDraftSoon('chat-typing', typed('not stored yet'));

        expect(useDrafts.getState().ids).toContain('chat-typing');
        expect(readDraft('chat-typing').text).toBe('not stored yet');
        expect(stored()['chat-typing']?.text).toBe('not stored yet');
    });
});
