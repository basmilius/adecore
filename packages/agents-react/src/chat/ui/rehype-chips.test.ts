import { describe, expect, test } from 'bun:test';
import { fileToken, imageToken, numberedFiles, numberedImages } from '@adecore/agent-contracts';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import type { PluggableList } from 'unified';
import { CHAT_IMAGE_CASES } from '../attachment-labels.fixture.test';
import { labelPills } from '../label-pills';
import { CHIP_TAG, messagePills, rehypeChips, remarkImageChips, type ChipOptions } from './rehype-chips';
import { remarkHtmlAsText } from './remark-html-as-text';

interface Rendered {
    type: string;
    props: { children?: ReactNode; 'data-chip'?: string; 'data-value'?: string };
}

/* The elements react-markdown hands React, flattened, without rendering them into a DOM. */
function elementsOf(node: ReactNode): Rendered[] {
    if (Array.isArray(node)) {
        return node.flatMap(elementsOf);
    }

    if (!isValidElement(node)) {
        return [];
    }

    const element = node as ReactElement<Rendered['props']>;
    const own = typeof element.type === 'string' ? [{ type: element.type, props: element.props }] : [];

    return [...own, ...elementsOf(element.props.children)];
}

function chips(text: string, options: ChipOptions): { type: string; chip?: string; value?: string; text: ReactNode }[] {
    return elementsOf(ReactMarkdown({ children: text, rehypePlugins: [[rehypeChips, options]] }))
        .filter((element) => element.props['data-chip'] !== undefined)
        .map((element) => ({ type: element.type, chip: element.props['data-chip'], value: element.props['data-value'], text: element.props.children }));
}

describe('rehypeChips', () => {
    test('cuts the picked mentions and skills out of the text', () => {
        expect(chips('Open @src/a.ts, then run $review.', { mentions: ['src/a.ts'], skills: ['review'] })).toEqual([
            { type: CHIP_TAG, chip: 'mention', value: 'src/a.ts', text: '@src/a.ts' },
            { type: CHIP_TAG, chip: 'skill', value: 'review', text: '$review' }
        ]);
    });

    test('finds a chip inside emphasis and a list', () => {
        expect(chips('- **@src/a.ts**', { mentions: ['src/a.ts'] }).map((chip) => chip.value)).toEqual(['src/a.ts']);
    });

    test('leaves inline code and a fence alone', () => {
        expect(chips('See `@src/a.ts`\n\n```\n@src/a.ts\n```', { mentions: ['src/a.ts'] })).toEqual([]);
    });

    test('cuts a reference out by its name and carries its id', () => {
        expect(chips('Draw a sun in #Onderzoek Q3, not in `#Onderzoek Q3`.', { references: [{ id: 'view-q3', name: 'Onderzoek Q3' }] })).toEqual([
            { type: CHIP_TAG, chip: 'reference', value: 'view-q3', text: '#Onderzoek Q3' }
        ]);
    });

    test('draws nothing for a token nobody picked', () => {
        expect(chips('Open @src/b.ts', { mentions: ['src/a.ts'] })).toEqual([]);
        expect(chips('Open @src/a.ts', {})).toEqual([]);
    });
});

/* What `MessageMarkdown` runs over a message that names files. */
const messagePlugins = (imageCount: number, fileCount: number): PluggableList => [
    remarkGfm,
    remarkHtmlAsText,
    [remarkImageChips, { imageCount, fileCount }],
    remarkBreaks
];

describe('pictures and files in a message', () => {
    // The table the composer's tests read as well, so a draft shows the pills its message will.
    test.each(CHAT_IMAGE_CASES.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        const imageCount = numberedImages(entry.attachments).length;
        const fileCount = numberedFiles(entry.attachments).length;
        const elements = elementsOf(ReactMarkdown({ children: entry.text, remarkPlugins: messagePlugins(imageCount, fileCount) }));
        const named = elements.filter((element) => element.type === CHIP_TAG);

        expect(named.map(({ props }) => [props['data-chip'], props['data-value'], props.children])).toEqual(
            entry.expected.map(({ n, kind }) => [kind, String(n), kind === 'image' ? imageToken(n) : fileToken(n)])
        );
        expect(messagePills(entry.text, { images: imageCount, files: fileCount })).toEqual(entry.expected.map(({ n, kind }) => ({ kind, n })));
    });

    const drawn = (text: string, imageCount = 1, fileCount = 1): Array<[string | undefined, ReactNode]> =>
        elementsOf(ReactMarkdown({ children: text, remarkPlugins: messagePlugins(imageCount, fileCount) }))
            .filter((element) => element.type === CHIP_TAG)
            .map(({ props }) => [props['data-chip'], props.children]);

    test.each([
        ['indented code', 'example:\n\n    [Image #1]'],
        ['inline code over two lines', 'see `line\n[Image #1]`'],
        ['the text of a link', 'see [Image #1](foo)'],
        ['a quote in a list item', '- > [Image #1]'],
        ['the line right after a quote', '> you said\nsee [File #1]']
    ])('a label in %s is no pill, in the message and in the draft', (_name, text) => {
        expect(drawn(text)).toEqual([]);
        expect(labelPills(text, { images: 1, files: 1 })).toEqual([]);
    });

    test('a closing fence indented too far closes nothing, so the label after it is code', () => {
        expect(drawn('~~~\ncode\n    ~~~\n[File #1]\n~~~\n[Image #1]')).toEqual([['image', '[Image #1]']]);
    });

    // Each through the real renderer, and the composer's grammar reads each the same.
    const proofs: Array<[name: string, text: string, pill: boolean]> = [
        ['a link whose definition has a title over two lines', '[File #2][x]\n\n[x]: /abc "first\nsecond"', false],
        ['the title of a definition on the line after its destination', '[x]: /a\n  "see [File #2]"', false],
        ['an indented line under a break in a list item', '- ***\n      [File #2]', false],
        ['a link whose name only quoted code defines', '[File #2][x]\n\n> ~~~\n> [x]: /abc\n> ~~~', true],
        ['a link whose name only quoted indented code defines', '[File #2][x]\n\n>     [x]: /abc', true],
        ['the line after a quoted break', '> ***\n[File #2]', true],
        ['the line after a quoted heading by underline', '> you said\n> ---\n[File #2]', true],
        ['parentheses with a backslash before a space', '[File #2](a\\ b)', true]
    ];

    test.each(proofs)('%s', (_name, text, pill) => {
        expect(drawn(text, 2, 2)).toEqual(pill ? [['file', '[File #2]']] : []);
        expect(labelPills(text, { images: 2, files: 2 })).toHaveLength(pill ? 1 : 0);
    });

    test('a link by reference draws no pill', () => {
        expect(drawn('see [Image #1][spec] and [File #1]\n\n[spec]: https://example.com')).toEqual([['file', '[File #1]']]);
        expect(drawn('[File #1][x]\n\n> [x]: /abc')).toEqual([]);
    });

    test('a name spelled like a label defines nothing: the label is a pill, and the line that would define it is drawn as written', () => {
        const text = 'see [Image #1] and [File #1][]\n\n[Image #1]: https://example.com\n[file #1]: /abc';
        const html = renderToStaticMarkup(
            ReactMarkdown({ children: text, remarkPlugins: [remarkGfm, [remarkImageChips, { imageCount: 1, fileCount: 1 }], remarkBreaks] })
        );

        expect(drawn(text)).toEqual([
            ['image', '[Image #1]'],
            ['file', '[File #1]'],
            ['image', '[Image #1]']
        ]);
        expect(html).not.toContain('<a ');
        expect(html).toContain(': https://example.com');
        expect(html).toContain('[file #1]: /abc');
    });

    test('the tree decides: no pill in a quote, code or a link', () => {
        const source = 'see [Image #1]';
        const text = () => ({ type: 'text', value: source, position: { start: { offset: 0 }, end: { offset: source.length } } });
        const run = remarkImageChips({ imageCount: 1 });

        for (const type of ['blockquote', 'link', 'linkReference', 'code', 'inlineCode']) {
            const tree = { type: 'root', children: [{ type, children: [{ type: 'paragraph', children: [text()] }] }] };

            run(tree, { value: source });
            expect(JSON.stringify(tree)).not.toContain('dataChip');
        }

        const sentence = { type: 'root', children: [{ type: 'paragraph', children: [text()] }] };

        run(sentence, { value: source });
        expect(JSON.stringify(sentence)).toContain('dataChip');
    });

    test('a reader that was handed no files leaves their labels as text', () => {
        const elements = elementsOf(
            ReactMarkdown({ children: 'see [File #1] and [Image #1]', remarkPlugins: [[remarkImageChips, { imageCount: 1 }], remarkBreaks] })
        );

        expect(elements.filter((element) => element.type === CHIP_TAG).map(({ props }) => props.children)).toEqual(['[Image #1]']);
    });

    test('keeps the offsets of both kinds through entities, emphasis and neighboring chips', () => {
        const elements = elementsOf(
            ReactMarkdown({
                children: 'A &amp; B [File #1][Image #1] **[File #2]** &lt;[File #1]&gt; @file',
                remarkPlugins: [[remarkImageChips, { imageCount: 1, fileCount: 2 }], remarkBreaks],
                rehypePlugins: [[rehypeChips, { mentions: ['file'] }]]
            })
        );

        expect(elements.filter((element) => element.type === CHIP_TAG).map(({ props }) => [props['data-chip'], props['data-value']])).toEqual([
            ['file', '1'],
            ['image', '1'],
            ['file', '2'],
            ['file', '1'],
            ['mention', 'file']
        ]);
    });

    test('keeps the original offsets through entities, emphasis and neighboring chips', () => {
        const elements = elementsOf(
            ReactMarkdown({
                children: 'A &amp; B [Image #1][Image #2] **[Image #1]** @file',
                remarkPlugins: [[remarkImageChips, { imageCount: 2 }], remarkBreaks],
                rehypePlugins: [[rehypeChips, { mentions: ['file'] }]]
            })
        );

        expect(elements.filter((element) => element.type === CHIP_TAG).map(({ props }) => props['data-value'])).toEqual(['1', '2', '1', 'file']);
    });
});
