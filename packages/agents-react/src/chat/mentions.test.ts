import { describe, expect, test } from 'bun:test';
import {
    CHIPS_CLIPBOARD_TYPE,
    chipRanges,
    chipText,
    clipboardChipsOf,
    hasClipboardChips,
    namedReferenceRanges,
    queryOutsideChips,
    readClipboardChips,
    tokenizeNamedReferences,
    writeClipboardChips,
    findMentionQuery,
    findReferenceQuery,
    findSkillQuery,
    insertMention,
    insertReference,
    insertSkill,
    mentionPick,
    namedChipRanges,
    NO_MENTION_SEARCH,
    pastedMentions,
    presentMentions,
    presentReferences,
    presentSkills,
    spellReferenceLinks,
    tokenizeChips,
    withoutRanges
} from './mentions';

describe('findMentionQuery', () => {
    test('opens on an @ that starts a word and follows it to the caret', () => {
        expect(findMentionQuery('look at @src/ch', 15)).toEqual({ start: 8, query: 'src/ch' });
        expect(findMentionQuery('@', 1)).toEqual({ start: 0, query: '' });
    });

    test('stays closed for an email, a closed word or a caret inside a word', () => {
        expect(findMentionQuery('mail bas@x', 10)).toBeNull();
        expect(findMentionQuery('@done and more', 14)).toBeNull();
        expect(findMentionQuery('@src/chat', 4)).toBeNull();
    });

    test('goes on into a folder that starts with an @, and into no other word that holds one', () => {
        expect(findMentionQuery('see @app/@mo', 12)).toEqual({ start: 4, query: 'app/@mo' });
        expect(findMentionQuery('@app/@modal/@s', 14)).toEqual({ start: 0, query: 'app/@modal/@s' });
        expect(findMentionQuery('@bas@host', 9)).toBeNull();
        expect(findMentionQuery('see app/@mo', 11)).toBeNull();
        expect(findMentionQuery('/@mo', 4)).toBeNull();
    });
});

describe('mentionPick', () => {
    test('picks the file the current query found', () => {
        const search = { query: 'pack', files: ['package.json', 'packages/a.ts'] };
        expect(mentionPick(1, search, 'pack')).toEqual({ kind: 'file', path: 'packages/a.ts' });
    });

    test('picks no file while the answer for the query typed since is on its way', () => {
        // `@` answered at once, then `@pack` and Enter came before its debounced search did.
        const search = { query: '', files: ['README.md', 'src/main.ts'] };
        expect(mentionPick(0, search, 'pack')).toBeNull();
        expect(mentionPick(0, NO_MENTION_SEARCH, '')).toBeNull();
    });

    test('picks a model or an account above the files, also while the files are stale', () => {
        const opus = { kind: 'model' as const, cli: 'claude', id: 'claude-opus-5-5' };
        const work = { kind: 'account' as const, cli: 'codex', id: 'work' };
        const stale = { query: 'o', files: ['one.ts'] };

        expect(mentionPick(0, stale, 'op', [opus, work])).toEqual(opus);
        expect(mentionPick(1, stale, 'op', [opus, work])).toEqual(work);
        expect(mentionPick(2, stale, 'op', [opus, work])).toBeNull();
        expect(mentionPick(2, { query: 'op', files: ['one.ts'] }, 'op', [opus, work])).toEqual({ kind: 'file', path: 'one.ts' });
    });
});

describe('namedChipRanges', () => {
    test('finds a model and an account, and leaves closing punctuation out', () => {
        const text = 'use @model:claude/claude-opus-5-5, then @account:codex/work.';

        expect(namedChipRanges(text)).toEqual([
            { from: 4, to: 33, kind: 'model', value: 'claude/claude-opus-5-5' },
            { from: 40, to: 59, kind: 'account', value: 'codex/work' }
        ]);
    });

    test('keeps a slash and a closing bracket that belong to the id', () => {
        expect(namedChipRanges('@model:nanogpt/anthropic/claude-x and (@model:claude/claude-opus-5-5[1m])').map((range) => range.value)).toEqual([
            'nanogpt/anthropic/claude-x',
            'claude/claude-opus-5-5[1m]'
        ]);
    });

    test('leaves a token in code, inside a word or without an id as text', () => {
        const text = '`@model:claude/x` mail@model:claude/x @model:claude/';

        expect(namedChipRanges(text, [{ from: 0, to: 17 }])).toEqual([]);
    });

    test('sits beside a file chip', () => {
        const segments = tokenizeChips('@a.ts with @model:codex/gpt-5', ['a.ts']);

        expect(segments).toEqual([
            { kind: 'mention', path: 'a.ts' },
            { kind: 'text', text: ' with ' },
            { kind: 'model', cli: 'codex', id: 'gpt-5' }
        ]);
        expect(segments.map(chipText).join('')).toBe('@a.ts with @model:codex/gpt-5');
    });

    test('reads a model on an account, and spells it the same way back', () => {
        const text = 'run @model:claude:claude_work/claude-opus-5-5.';
        const segments = tokenizeChips(text, []);

        expect(namedChipRanges(text)).toEqual([{ from: 4, to: 45, kind: 'model', value: 'claude:claude_work/claude-opus-5-5' }]);
        expect(segments[1]).toEqual({ kind: 'model', cli: 'claude', id: 'claude-opus-5-5', account: 'claude_work' });
        expect(segments.map(chipText).join('')).toBe(text);
    });

    test('leaves an account on an account as text', () => {
        expect(namedChipRanges('@account:claude:claude_work/claude_home')).toEqual([]);
    });
});

describe('insertMention', () => {
    test('swaps the query for the path plus a space and moves the caret behind it', () => {
        const mention = findMentionQuery('see @cmp now', 8)!;
        expect(insertMention('see @cmp now', mention, 'src/Composer.tsx')).toEqual({ text: 'see @src/Composer.tsx  now', caret: 22 });
    });
});

describe('findReferenceQuery', () => {
    test('opens on a # with a letter right after it, also a letter outside ASCII', () => {
        expect(findReferenceQuery('draw in #Sch', 12)).toEqual({ start: 8, query: 'Sch' });
        expect(findReferenceQuery('#Ébauche', 8)).toEqual({ start: 0, query: 'Ébauche' });
    });

    test('opens on a bare #, before anything is typed after it', () => {
        expect(findReferenceQuery('#', 1)).toEqual({ start: 0, query: '' });
        expect(findReferenceQuery('see #', 5)).toEqual({ start: 4, query: '' });
    });

    test('leaves a heading, a number and a color as no query of its own', () => {
        expect(findReferenceQuery('# Title', 7)).toBeNull();
        expect(findReferenceQuery('# ', 2)).toBeNull();
        expect(findReferenceQuery('issue #123', 10)).toBeNull();
        expect(findReferenceQuery('a#b', 3)).toBeNull();
    });
});

describe('insertReference', () => {
    test('puts the whole name in, spaces and all, where the first word was typed', () => {
        const query = findReferenceQuery('see #Onder now', 10)!;
        expect(insertReference('see #Onder now', query, 'Onderzoek Q3')).toEqual({ text: 'see #Onderzoek Q3  now', caret: 18 });
    });
});

describe('references in the text', () => {
    const tokens = [
        { id: 'view-q3', name: 'Onderzoek Q3' },
        { id: 'view-research', name: 'Onderzoek' },
        { id: 'node-sketch', name: 'Sketch' }
    ];

    test('chipRanges finds a name with a space by the id it stands for, the longer name first', () => {
        const text = 'Compare #Onderzoek Q3 with #Onderzoek.';
        const ranges = chipRanges(text, [], [], [], tokens);

        expect(ranges).toEqual([
            { from: 8, to: 21, kind: 'reference', value: 'view-q3' },
            { from: 27, to: 37, kind: 'reference', value: 'view-research' }
        ]);

        expect(ranges.map((range) => text.slice(range.from, range.to))).toEqual(['#Onderzoek Q3', '#Onderzoek']);
    });

    test('a reference in a code span stays text', () => {
        expect(chipRanges('`#Sketch` and #Sketch', [], [], [{ from: 0, to: 9 }], tokens)).toEqual([
            { from: 14, to: 21, kind: 'reference', value: 'node-sketch' }
        ]);
    });

    test('tokenizeChips keeps the name the text spells and spells the text again', () => {
        const text = 'Draw a sun in #Sketch, see @a.ts';
        const segments = tokenizeChips(text, ['a.ts'], [], tokens);

        expect(segments).toEqual([
            { kind: 'text', text: 'Draw a sun in ' },
            { kind: 'reference', id: 'node-sketch', name: 'Sketch' },
            { kind: 'text', text: ', see ' },
            { kind: 'mention', path: 'a.ts' }
        ]);

        expect(segments.map(chipText).join('')).toBe(text);
    });

    test('presentReferences keeps the picked ids still in the text, in text order', () => {
        expect(presentReferences('#Sketch then #Onderzoek Q3', ['view-q3', 'node-sketch', 'view-research'], tokens)).toEqual(['node-sketch', 'view-q3']);
        expect(presentReferences('#Sketch', ['view-q3'], tokens)).toEqual([]);
    });
});

describe('presentMentions', () => {
    test('keeps only chosen paths that still sit whole in the text, in text order', () => {
        expect(presentMentions('fix @b.ts then @a.ts', ['a.ts', 'b.ts', 'gone.ts'])).toEqual(['b.ts', 'a.ts']);
        expect(presentMentions('@a.tsx', ['a.ts'])).toEqual([]);
    });

    test('a path that goes on behind a dot is another file, and a dot that ends a sentence is not', () => {
        expect(presentMentions('open @a.ts.bak please', ['a.ts'])).toEqual([]);
        expect(presentMentions('open @a.ts.', ['a.ts'])).toEqual(['a.ts']);
        expect(presentMentions('open @a.ts... and @a.ts:12', ['a.ts'])).toEqual(['a.ts']);
        expect(presentMentions('@a.ts:12', ['a.ts'])).toEqual(['a.ts']);
        expect(presentMentions('@a.ts.bak and @a.ts', ['a.ts'])).toEqual(['a.ts']);
    });
});

describe('tokenizeChips', () => {
    test('splits text around the chips and prefers the longer path', () => {
        expect(tokenizeChips('open @src/a.ts and @src/a.ts.bak.', ['src/a.ts', 'src/a.ts.bak'])).toEqual([
            { kind: 'text', text: 'open ' },
            { kind: 'mention', path: 'src/a.ts' },
            { kind: 'text', text: ' and ' },
            { kind: 'mention', path: 'src/a.ts.bak' },
            { kind: 'text', text: '.' }
        ]);
    });

    test('plain text without mentions is one segment', () => {
        expect(tokenizeChips('hello', [])).toEqual([{ kind: 'text', text: 'hello' }]);
        expect(tokenizeChips('', ['x'])).toEqual([]);
    });
});

describe('findSkillQuery', () => {
    test('opens on a $ that starts a word whose name starts with a letter', () => {
        expect(findSkillQuery('run $uns', 8)).toEqual({ start: 4, query: 'uns' });
        expect(findSkillQuery('$', 1)).toEqual({ start: 0, query: '' });
        expect(findSkillQuery('**$uns', 6)).toEqual({ start: 2, query: 'uns' });
    });

    test('stays closed for an amount, a closed word or a caret inside a word', () => {
        expect(findSkillQuery('it costs $20', 12)).toBeNull();
        expect(findSkillQuery('$unslop and more', 16)).toBeNull();
        expect(findSkillQuery('paid us$5', 9)).toBeNull();
        expect(findSkillQuery('**$review**', 11)).toBeNull();
    });
});

describe('insertSkill', () => {
    test('swaps the query for the name plus a space', () => {
        const query = findSkillQuery('run $uns now', 8)!;
        expect(insertSkill('run $uns now', query, 'unslop')).toEqual({ text: 'run $unslop  now', caret: 12 });
    });
});

describe('presentSkills', () => {
    test('keeps only chosen names that still sit whole in the text', () => {
        expect(presentSkills('first $lint then $unslop', ['unslop', 'lint', 'gone'])).toEqual(['lint', 'unslop']);
    });

    test('keeps a name in bold or italics', () => {
        expect(presentSkills('**$review** the *$lint* output', ['lint', 'review'])).toEqual(['review', 'lint']);
        expect(presentMentions('**@src/a.ts**', ['src/a.ts'])).toEqual([]);
    });
});

describe('tokenizeChips with skills', () => {
    test('draws mentions and skills as their own segments', () => {
        expect(tokenizeChips('read @a.ts then $unslop it', ['a.ts'], ['unslop'])).toEqual([
            { kind: 'text', text: 'read ' },
            { kind: 'mention', path: 'a.ts' },
            { kind: 'text', text: ' then ' },
            { kind: 'skill', name: 'unslop' },
            { kind: 'text', text: ' it' }
        ]);
    });
});

describe('chipText', () => {
    test('a chip stands for the sigil the text carries and its value', () => {
        expect(chipText({ kind: 'mention', path: 'src/a.ts' })).toBe('@src/a.ts');
        expect(chipText({ kind: 'skill', name: 'unslop' })).toBe('$unslop');
        expect(chipText({ kind: 'text', text: '  two spaces  ' })).toBe('  two spaces  ');
    });

    test('the segments of a prompt spell that prompt again', () => {
        const long = `${'nested/'.repeat(10)}2026-09-10-tekenview.html`;

        const cases: Array<[string, string[], string[]]> = [
            ['@docs/reports/2026-09-10-tekenview.html this is a test', ['docs/reports/2026-09-10-tekenview.html'], []],
            ['$unslop', [], ['unslop']],
            ['run $unslop over @README.md, then @docs/HANDOFF.md.', ['README.md', 'docs/HANDOFF.md'], ['unslop']],
            ['open @src/a.ts and @src/a.ts.bak.', ['src/a.ts', 'src/a.ts.bak'], []],
            ['line one\n@a.ts opens the next one\n', ['a.ts'], []],
            [`${'a word '.repeat(20)}@${long} and a tail that wraps`, [long], []],
            ['nothing of the chosen is left', ['gone.ts'], ['gone']],
            ['', ['a.ts'], ['unslop']]
        ];

        for (const [text, mentions, skills] of cases) {
            expect(tokenizeChips(text, mentions, skills).map(chipText).join('')).toBe(text);
        }
    });
});

describe('chipRanges', () => {
    test('finds the same tokens tokenizeChips draws, with their offsets', () => {
        const text = 'run $unslop over @README.md, then @docs/HANDOFF.md.';
        const ranges = chipRanges(text, ['README.md', 'docs/HANDOFF.md'], ['unslop']);

        expect(ranges).toEqual([
            { from: 4, to: 11, kind: 'skill', value: 'unslop' },
            { from: 17, to: 27, kind: 'mention', value: 'README.md' },
            { from: 34, to: 50, kind: 'mention', value: 'docs/HANDOFF.md' }
        ]);

        expect(ranges.map((range) => text.slice(range.from, range.to))).toEqual(['$unslop', '@README.md', '@docs/HANDOFF.md']);
        const chips = tokenizeChips(text, ['README.md', 'docs/HANDOFF.md'], ['unslop']).filter((segment) => segment.kind !== 'text');
        expect(chips.map(chipText)).toEqual(ranges.map((range) => text.slice(range.from, range.to)));
    });

    test('lets the longer of two values that share a prefix win', () => {
        expect(chipRanges('open @src/a.ts.bak.', ['src/a.ts', 'src/a.ts.bak'])).toEqual([{ from: 5, to: 18, kind: 'mention', value: 'src/a.ts.bak' }]);
    });

    test('leaves a token inside an excluded range as text', () => {
        // `@a.ts` is a code span from 4 to 11.
        expect(chipRanges('see `@a.ts` and @a.ts', ['a.ts'], [], [{ from: 4, to: 11 }])).toEqual([{ from: 16, to: 21, kind: 'mention', value: 'a.ts' }]);
    });

    test('keeps a token right after a closed code span', () => {
        expect(chipRanges('`x` @a.ts', ['a.ts'], [], [{ from: 0, to: 3 }])).toEqual([{ from: 4, to: 9, kind: 'mention', value: 'a.ts' }]);
    });

    test('finds nothing in empty text or for values that are gone', () => {
        expect(chipRanges('', ['a.ts'])).toEqual([]);
        expect(chipRanges('nothing here', ['gone.ts'], ['gone'])).toEqual([]);
    });
});

describe('pastedMentions', () => {
    test('reads the paths of a text that is only @paths, one per line or space apart', () => {
        expect(pastedMentions('@README.md\n@src/sample.txt\n')).toEqual(['README.md', 'src/sample.txt']);
        expect(pastedMentions('@a.ts @a.ts @b.ts')).toEqual(['a.ts', 'b.ts']);
        expect(pastedMentions('@app/@modal/page.tsx')).toEqual(['app/@modal/page.tsx']);
        expect(pastedMentions('@bas@host')).toEqual([]);
    });

    test('leaves any other text alone', () => {
        expect(pastedMentions('')).toEqual([]);
        expect(pastedMentions('look at @README.md')).toEqual([]);
        expect(pastedMentions('mail me@example.com')).toEqual([]);
        expect(pastedMentions('@')).toEqual([]);
    });
});

test('mention drags read neutral and transitional formats and write both for older receivers', async () => {
    const { MENTION_DRAG_TYPE, LEGACY_MENTION_DRAG_TYPE, carriesMentions, droppedMentions, writeMentionDrag } = await import('./mentions');
    const values = new Map<string, string>();

    const data = {
        getData: (type: string) => values.get(type) ?? '',
        setData: (type: string, value: string) => {
            values.set(type, value);
        }
    };

    values.set(LEGACY_MENTION_DRAG_TYPE, 'src/a.ts src/b.ts');
    expect(carriesMentions([LEGACY_MENTION_DRAG_TYPE])).toBe(true);
    expect(droppedMentions(data)).toEqual(['src/a.ts', 'src/b.ts']);
    values.set(MENTION_DRAG_TYPE, 'src/new.ts');
    expect(droppedMentions(data)).toEqual(['src/new.ts']);
    writeMentionDrag(data, ['one.ts', 'two.ts']);
    expect(values.get(MENTION_DRAG_TYPE)).toBe('["one.ts","two.ts"]');
    expect(values.get(LEGACY_MENTION_DRAG_TYPE)).toBe('["one.ts","two.ts"]');
    expect(carriesMentions([MENTION_DRAG_TYPE])).toBe(true);
    expect(carriesMentions(['Files'])).toBe(false);
    values.clear();
    expect(droppedMentions(data)).toEqual([]);
    writeMentionDrag(data, ['new.ts'], false);
    expect(values.has(LEGACY_MENTION_DRAG_TYPE)).toBe(false);
});

test('a dragged path with spaces in it comes back whole, beside the others in their order', async () => {
    const { droppedMentions, writeMentionDrag } = await import('./mentions');
    const values = new Map<string, string>();

    const data = {
        getData: (type: string) => values.get(type) ?? '',
        setData: (type: string, value: string) => {
            values.set(type, value);
        }
    };

    writeMentionDrag(data, ['docs/dit is een bestand met spaties.pdf', 'src/main.ts']);
    expect(droppedMentions(data)).toEqual(['docs/dit is een bestand met spaties.pdf', 'src/main.ts']);
});

describe('a query ends at the punctuation that ends a token', () => {
    test('a # or a $ closes on a question mark, a comma or a bracket after the name', () => {
        expect(findReferenceQuery('Is #Admin?', 10)).toBeNull();
        expect(findReferenceQuery('(#Admin)', 8)).toBeNull();
        expect(findSkillQuery('run $review,', 12)).toBeNull();
        expect(findReferenceQuery('Is #Admin', 9)).toEqual({ start: 3, query: 'Admin' });
    });

    test('a path goes on after a dot or a colon and ends on the rest', () => {
        expect(findMentionQuery('@src/a.', 7)).toEqual({ start: 0, query: 'src/a.' });
        expect(findMentionQuery('@src/a.ts?', 10)).toBeNull();
        expect(findMentionQuery('@src/a.ts,', 10)).toBeNull();
    });

    test('a query on a token that is already a chip opens nothing', () => {
        const chips = chipRanges('See #Admin panel and @a.ts', ['a.ts'], [], [], [{ id: 'view', name: 'Admin panel' }]);
        expect(queryOutsideChips(findReferenceQuery('See #Admin panel and @a.ts', 10), chips)).toBeNull();
        expect(queryOutsideChips(findMentionQuery('See #Admin panel and @a.ts', 26), chips)).toBeNull();
        expect(queryOutsideChips({ start: 0, query: 'Adm' }, chips)).toEqual({ start: 0, query: 'Adm' });
    });
});

describe('namedReferenceRanges', () => {
    const items = [
        { id: 'admin', name: 'Admin' },
        { id: 'panel', name: 'Admin panel' },
        { id: 'notes-a', name: 'Notes' },
        { id: 'notes-b', name: 'Notes' }
    ];

    const named = (text: string, referenced: string[] = []) =>
        namedReferenceRanges(text, items, referenced).map((range) => [text.slice(range.from, range.to), range.value]);

    test('takes the longest exact name, so a name with a space is found whole', () => {
        expect(named('Open #Admin panel now')).toEqual([['#Admin panel', 'panel']]);
        expect(named('Open #Admin now')).toEqual([['#Admin', 'admin']]);
    });

    test('a name ends at punctuation or the end of the text, and is matched by case', () => {
        expect(named('Is it #Admin? Yes, #Admin.')).toEqual([
            ['#Admin', 'admin'],
            ['#Admin', 'admin']
        ]);

        expect(named('#admin and #Administrator')).toEqual([]);
    });

    test('a # opens a word: at the start, after a space or an opening bracket or quote', () => {
        expect(named('(#Admin) "#Admin"')).toEqual([
            ['#Admin', 'admin'],
            ['#Admin', 'admin']
        ]);

        expect(named('a#Admin and ##Admin')).toEqual([]);
    });

    test('a name more than one carries stays text unless the thread pointed at one of them', () => {
        expect(named('See #Notes')).toEqual([]);
        expect(named('See #Notes', ['notes-b'])).toEqual([['#Notes', 'notes-b']]);
    });

    test('of several the thread pointed at, the last one wins, wherever it stands among the items', () => {
        expect(named('See #Notes', ['notes-a', 'notes-b'])).toEqual([['#Notes', 'notes-b']]);
        expect(named('See #Notes', ['notes-b', 'notes-a'])).toEqual([['#Notes', 'notes-a']]);
    });

    test('an ambiguous longer name never falls back to a shorter one', () => {
        const ranges = namedReferenceRanges('#Admin panel', [...items, { id: 'panel-2', name: 'Admin panel' }]);
        expect(ranges).toEqual([]);
    });

    test('tokenizeNamedReferences spells the text again', () => {
        const segments = tokenizeNamedReferences('In #Admin panel, done', items);
        expect(segments.map(chipText).join('')).toBe('In #Admin panel, done');
        expect(segments[1]).toEqual({ kind: 'reference', id: 'panel', name: 'Admin panel' });
    });
});

describe('spellReferenceLinks', () => {
    const items = [{ id: 'notes-a', name: 'Notes today' }];

    test('spells a link to a known id under the name it has now, and leaves every other link', () => {
        expect(spellReferenceLinks('See [Notes](#notes-a), [old](#gone) and [docs](https://a.dev/#notes-a)', items)).toEqual({
            text: 'See #Notes today, [old](#gone) and [docs](https://a.dev/#notes-a)',
            ids: ['notes-a']
        });
    });
});

describe('the chips of a copy', () => {
    const transfer = (entries: Record<string, string> = {}) => {
        const values = new Map(Object.entries(entries));

        return { values, getData: (type: string) => values.get(type) ?? '', setData: (type: string, value: string) => void values.set(type, value) };
    };

    test('go beside the plain text and come back from it, without doubles', () => {
        const chips = clipboardChipsOf('@a.ts $go #Admin @a.ts', tokenizeChips('@a.ts $go #Admin @a.ts', ['a.ts'], ['go'], [{ id: 'admin', name: 'Admin' }]));
        expect(chips).toEqual({ text: '@a.ts $go #Admin @a.ts', mentions: ['a.ts'], skills: ['go'], references: [{ id: 'admin', name: 'Admin' }] });
        expect(hasClipboardChips(chips)).toBe(true);
        const data = transfer();
        writeClipboardChips(data, chips);
        expect(data.values.get('text/plain')).toBe(chips.text);
        expect(readClipboardChips(data)).toEqual(chips);
    });

    test('are dropped when the plain text changed since, or the payload is not theirs', () => {
        const chips = { text: 'one', mentions: [], skills: ['go'], references: [] };
        expect(readClipboardChips(transfer({ 'text/plain': 'two', [CHIPS_CLIPBOARD_TYPE]: JSON.stringify(chips) }))).toBeNull();
        expect(readClipboardChips(transfer({ 'text/plain': 'one', [CHIPS_CLIPBOARD_TYPE]: '{' }))).toBeNull();
        expect(readClipboardChips(transfer({ 'text/plain': 'one', [CHIPS_CLIPBOARD_TYPE]: '{"text":"one","mentions":[1],"skills":[]}' }))).toBeNull();
        expect(readClipboardChips(transfer({ 'text/plain': 'one' }))).toBeNull();
        expect(readClipboardChips(transfer({ 'text/plain': 'a\r\nb', [CHIPS_CLIPBOARD_TYPE]: JSON.stringify({ ...chips, text: 'a\nb' }) }))?.text).toBe('a\nb');
    });
});

describe('a picker never reads over a pill', () => {
    const pill = (text: string): Array<{ from: number; to: number }> => {
        const from = text.indexOf('[image]');

        return [{ from, to: from + 7 }];
    };

    test('the text keeps its length, so every place after the pill is where it was', () => {
        const text = 'see [image] here';
        expect(withoutRanges(text, pill(text))).toBe('see         here');
        expect(withoutRanges(text, [])).toBe(text);
    });

    test('a sigil before a pill opens no query that runs through it', () => {
        const text = 'open @src[image]more';
        expect(findMentionQuery(text, text.length)).toEqual({ start: 5, query: 'src[image]more' });
        expect(findMentionQuery(withoutRanges(text, pill(text)), text.length)).toBeNull();
    });

    test('a sigil typed after a pill opens its picker as after a space', () => {
        const text = '[image]@';
        expect(findMentionQuery(text, text.length)).toBeNull();
        expect(findMentionQuery(withoutRanges(text, pill(text)), text.length)).toEqual({ start: 7, query: '' });
    });

    test('ranges that overlap or run past the text are left as they are', () => {
        expect(
            withoutRanges('abcdef', [
                { from: 1, to: 3 },
                { from: 2, to: 4 },
                { from: 5, to: 9 }
            ])
        ).toBe('a  def');
    });
});
