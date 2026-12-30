import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { shownChips } from '../draft-chips';
import type { ReferenceToken } from '../mentions';
import { MessageMarkdown } from './Markdown';
import { ReferenceLookupContext } from './reference-lookup';

interface Picks {
    mentions?: string[];
    skills?: string[];
    references?: readonly ReferenceToken[];
}

const plan: ReferenceToken = { id: 'plan', name: 'Plan' };
const second: ReferenceToken = { id: 'plan-2', name: 'Plan 2' };
const draft: ReferenceToken = { id: 'draft', name: 'Plan *draft*' };

function html(text: string, picks: Picks, files = 0): string {
    const items = (picks.references ?? []).map((token) => ({ ...token, kind: 'note' as const, group: 'views' as const }));

    return renderToStaticMarkup(
        <ReferenceLookupContext value={{ items, open: null }}>
            <MessageMarkdown
                text={text}
                {...picks}
                files={files === 0 ? undefined : Array.from({ length: files }, (_, index) => ({ id: `file-${index}`, pill: `file ${index + 1}` }))}
            />
        </ReferenceLookupContext>
    );
}

function chipsIn(markup: string): string[] {
    return [...markup.matchAll(/data-chip-value="([^"]*)"/g)].map((match) => match[1]!);
}

function composerChips(text: string, { mentions = [], skills = [], references = [] }: Picks): string[] {
    return shownChips({ text, mentions, skills }, references).map((range) => range.value);
}

describe('the chips of a sent message', () => {
    const cases: Array<[name: string, text: string, references: ReferenceToken[], expected: string[]]> = [
        ['an entity after a name', '#Plan &#50; and #Plan 2', [plan, second], ['plan', 'plan-2']],
        ['markup in a name', '#Plan *draft*', [plan, draft], ['draft']],
        ['markup in a name, more than once', '#Plan *draft*, #Plan and #Plan *draft*', [plan, draft], ['draft', 'plan', 'draft']],
        ['markup before a name with markup', '*see #Plan *draft*', [plan, draft], ['draft']],
        ['an escape in what follows a name', '#Plan \\2', [plan, second], ['plan']],
        ['an escaped sigil', '\\#Plan and #Plan', [plan], ['plan']],
        ['a sigil written as an entity', '&#35;Plan and #Plan', [plan], ['plan']],
        [
            'an entity spelled in a name',
            '#R&amp;D and #R&D',
            [
                { id: 'spelled', name: 'R&amp;D' },
                { id: 'plain', name: 'R&D' }
            ],
            ['spelled', 'plain']
        ],
        ['a name broken over two lines', '#Plan\n2 and\n#Plan 2', [plan, second], ['plan', 'plan-2']],
        ['a hard break after a name', '#Plan  \n2', [plan, second], ['plan']],
        ['emphasis around a sentence', '**see #Plan 2 now**', [plan, second], ['plan-2']],
        ['emphasis right against a name', '**#Plan** and #Plan', [plan], ['plan']],
        ['inline code', '`#Plan 2` and #Plan', [plan, second], ['plan']],
        ['a fence', '```\n#Plan 2\n```\n#Plan', [plan, second], ['plan']],
        ['the words of a link', '[see #Plan *draft*](https://example.com)', [plan, draft], ['draft']],
        ['a list and a quote', '- #Plan *draft*\n\n> #Plan', [plan, draft], ['draft', 'plan']],
        ['a tag', '<b> #Plan *draft* </b>', [plan, draft], ['draft']],
        ['a block of HTML', '<div>\n#Plan *draft*\n</div>', [plan, draft], ['draft']],
        ['a tag in a name', 'Sort the #List<T> first', [{ id: 'list', name: 'List<T>' }], ['list']],
        ['a link by reference in a name', 'See #Notes [x]\n\n[x]: https://example.com', [{ id: 'notes', name: 'Notes [x]' }], ['notes']],
        ['an address in a name', 'See #Fix https://example.com/a_b now', [{ id: 'fix', name: 'Fix https://example.com/a_b' }], ['fix']]
    ];

    test.each(cases)('are those of the composer with %s', (_name, text, references, expected) => {
        expect(composerChips(text, { references })).toEqual(expected);
        expect(chipsIn(html(text, { references }))).toEqual(expected);
    });

    test('hold a file and a skill Markdown would have changed', () => {
        const picks = { mentions: ['src/__init__.py', 'src/*.ts'], skills: ['my_own_skill'] };
        const text = 'Read @src/__init__.py and @src/*.ts with $my_own_skill';

        expect(composerChips(text, picks)).toEqual(['src/__init__.py', 'src/*.ts', 'my_own_skill']);
        expect(chipsIn(html(text, picks))).toEqual(['src/__init__.py', 'src/*.ts', 'my_own_skill']);
    });

    test('leave the Markdown around a model to Markdown', () => {
        const bold = html('#Plan **use @model:codex/gpt-5** now', { references: [plan] });
        const link = html('#Plan [@model:codex/gpt-5](https://example.com)', { references: [plan] });

        expect(chipsIn(bold)).toEqual(['plan', 'codex/gpt-5']);
        expect(bold).toContain('<strong>use ');
        expect(chipsIn(link)).toEqual(['plan', 'codex/gpt-5']);
        expect(link).toContain('href="https://example.com"');
    });

    const odd: Picks = {
        mentions: ['app/[id]/page.tsx', 'docs/my plan.md', 'src/a)b.ts'],
        references: ['Plan', 'Plan 2', 'Plan (v2)', 'Plan(', 'Plan [draft]', 'Plan) 2', 'Plan "draft"', 'Plan "', 'In|out', 'A | No', 'a-->b'].map((name) => ({
            id: name,
            name
        }))
    };

    const addresses = (markup: string): string[] => [...markup.matchAll(/ (?:href|src|title)="[^"]*"/g)].map((match) => match[0]);
    const wordsOf = (markup: string): string => markup.replace(/<[^>]*>/g, ' ').replace(/[^\p{L}\p{N}]+/gu, '');

    // Without the icons of file chips, which are references into a sprite.
    const linked = (markup: string): string => markup.replace(/<svg.*?<\/svg>/g, '');

    // Without picks a message is plain Markdown, which says what its addresses and its words are.
    test.each([
        '[todo]: #Plan 2',
        '[todo]: #Plan(',
        '[todo]: @docs/my plan.md',
        '[a]( #Plan 2)',
        '![]( #Plan 2)',
        '[review #Plan [draft] ]: TODO',
        '[file @app/[id]/page.tsx ]: TODO',
        '[Plan]( #Plan (v2) )',
        '![Plan]( #Plan (v2) )',
        '[Plan]: #Plan (v2)\n\nSee [Plan]',
        '[a]( #Plan) 2)',
        '[a]( @src/a)b.ts)',
        '[Plan]( #Plan "draft" )',
        '[a](https://example.com " #Plan &amp; more")',
        '<!-- #a-->b -->',
        '| #In|out |\n| - |\n| a | b |',
        '| a | b | c |\n| - | - | - |\n| #A | No | yes | 3 |',
        'See #Plan and #Plan.team@example.com',
        '[ #Plan and #Plan.team@example.com'
    ])('change no link, picture or table, and lose no word: %s', (text) => {
        const drawn = html(text, odd);
        const plain = html(text, {});

        expect(composerChips(text, odd)).not.toEqual([]);
        expect(addresses(linked(drawn))).toEqual(addresses(linked(plain)));
        expect(wordsOf(drawn)).toBe(wordsOf(plain));
        expect(drawn).not.toMatch(/[\uE000-\uF8FF]|%EE|%EF/i);
    });

    test.each([
        ['Calculate 3*$release*4, then use $release', '3*'],
        ['foo*$release*', 'foo*']
    ])('keep the characters around a skill that are no emphasis: %s', (text, kept) => {
        const markup = html(text, { skills: ['release'] });

        expect(markup).toContain(kept);
        expect(markup).not.toContain('<em>');
    });

    test('are found after Markdown in a message whose links would change', () => {
        expect(chipsIn(html('[todo]: #Plan 2 for **@docs/my plan.md**', odd))).toEqual(['Plan 2', 'docs/my plan.md']);
    });

    test('stay those of the composer beside a link', () => {
        const link = '[the *site*](https://example.com "Site")';

        for (const [text, references, expected] of [
            [`#Plan &#50; and #Plan 2, see ${link}`, [plan, second], ['plan', 'plan-2']],
            [`${link} and #Plan *draft*`, [plan, draft], ['draft']]
        ] as const) {
            const markup = html(text, { references });

            expect(chipsIn(markup)).toEqual([...expected]);
            expect(markup).toContain('href="https://example.com"');
        }
    });

    test.each(['\n', '\n\n', ' '])('take no more white space than a name that ends in a space holds: %j', (behind) => {
        const markup = html(`See #Notes ${behind}next`, { references: [{ id: 'notes', name: 'Notes ' }] });

        expect(chipsIn(markup)).toEqual(['notes']);
        expect(markup).toMatch({ '\n': /<br\/>\s*next/, '\n\n': /<\/p>\s*<p>next/, ' ': /<\/span> next/ }[behind]!);
    });

    test('hold a file and a skill right against bold and italic text', () => {
        expect(chipsIn(html('**@src/a.ts** and *$review*', { mentions: ['src/a.ts'], skills: ['review'] }))).toEqual(['src/a.ts', 'review']);
    });

    test('leave addresses, descriptions and code as they were typed', () => {
        const markup = html('[a](<https://example.com/ #Plan>) ![x #Plan](/x.png)\n\n    see #Plan', { references: [plan] });

        expect(chipsIn(markup)).toEqual([]);
        expect(markup).toContain('href="https://example.com/%20#Plan"');
        expect(markup).toContain('alt="x #Plan"');
        expect(markup).toContain('see #Plan');
        expect(markup).not.toMatch(/[\uE000-\uF8FF]/);
    });

    test('keep a link by reference whose name holds one', () => {
        const markup = html('[see #Plan][]\n\n[see #Plan]: https://example.com', { references: [plan] });

        expect(markup).toContain('href="https://example.com"');
        expect(chipsIn(markup)).toEqual(['plan']);
    });

    test('keep a link by reference whose name holds more than one space', () => {
        const wide = { id: 'wide', name: 'Plan  2' };
        const markup = html('[see #Plan  2][]\n\n[see #Plan  2]: https://example.com', { references: [wide] });

        expect(markup).toContain('href="https://example.com"');
        expect(chipsIn(markup)).toEqual(['wide']);
    });

    test('leave an icon of the private use area in the text alone', () => {
        const markup = html('\uE000\uE000 #Plan \uE001', { references: [plan] });

        expect(markup).toContain('\uE000\uE000 ');
        expect(markup).toContain(' \uE001');
        expect(chipsIn(markup)).toEqual(['plan']);
    });

    test('stand beside the pills of the files the text names, also behind an entity', () => {
        const markup = html('#Plan *draft* &amp; [File #1] and #Plan', { references: [plan, draft] }, 1);

        expect(chipsIn(markup)).toEqual(['draft', 'plan']);
        expect(markup).toContain('file 1');
        expect(markup).not.toContain('[File #1]');
    });

    test('stand after a label at the start of a line, which Markdown reads as the name of a link', () => {
        const markup = html('[File #1]: #Plan', { references: [plan] }, 1);

        expect(chipsIn(markup)).toEqual(['plan']);
        expect(markup).toContain('file 1');
    });

    test('cost no label its pill behind a bare address', () => {
        const markup = html('https://example.com for @src/__init__.py [File #1]', { mentions: ['src/__init__.py'] }, 1);

        expect(markup).toContain('file 1');
        expect(markup).not.toContain('[File #1]');
    });

    test('never take the label of a file into a name', () => {
        const markup = html('#Plan [File #1]', { references: [plan, { id: 'labelled', name: 'Plan [File #1]' }] }, 1);

        expect(chipsIn(markup)).toEqual(['plan']);
        expect(markup).toContain('file 1');
    });
});
