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
        ['a pipe in a name in a table', '| a |\n| --- |\n| #In|out |', [{ id: 'pipe', name: 'In|out' }], ['pipe']]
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

    const spaced = [second, { id: 'open', name: 'Plan(' }];

    test.each([
        ['a definition', '[todo]: #Plan 2', '[todo]: ', '#Plan 2'],
        ['a link', '[a]( #Plan 2)', '[a]( ', '#Plan 2'],
        ['a picture', '![]( #Plan 2)', '![]( ', '#Plan 2'],
        ['a definition with a file', '[todo]: @docs/my plan.md', '[todo]: ', '@docs/my plan.md'],
        ['a definition with an open parenthesis', '[todo]: #Plan(', '[todo]: ', '#Plan(']
    ])('make no address of a name that is none: %s', (_name, text, before, chip) => {
        const picks = { references: spaced, mentions: ['docs/my plan.md'] };
        const markup = html(text, picks);

        expect(composerChips(text, picks)).toHaveLength(1);
        expect(chipsIn(markup)).toEqual(composerChips(text, picks));
        expect(markup).toContain(`<p>${before}<`);
        expect(markup).toContain(chip.slice(1));
        expect(markup).not.toMatch(/<a |<img /);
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

    test('never take the label of a file into a name', () => {
        const markup = html('#Plan [File #1]', { references: [plan, { id: 'labelled', name: 'Plan [File #1]' }] }, 1);

        expect(chipsIn(markup)).toEqual(['plan']);
        expect(markup).toContain('file 1');
    });
});
