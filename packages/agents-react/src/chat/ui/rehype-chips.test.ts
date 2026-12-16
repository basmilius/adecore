import { describe, expect, test } from 'bun:test';
import { fileToken, imageToken, numberedFiles, numberedImages } from '@adecore/agent-contracts';
import { CHAT_IMAGE_CASES } from '@adecore/agent-contracts/testing';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import { CHIP_TAG, rehypeChips, remarkImageChips, type ChipOptions } from './rehype-chips';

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

describe('pictures and files in a message', () => {
    test.each(CHAT_IMAGE_CASES.map((entry) => [entry.name, entry] as const))('%s', (_name, entry) => {
        const imageCount = numberedImages(entry.attachments).length;
        const fileCount = numberedFiles(entry.attachments).length;
        const elements = elementsOf(ReactMarkdown({ children: entry.text, remarkPlugins: [[remarkImageChips, { imageCount, fileCount }], remarkBreaks] }));
        const named = elements.filter((element) => element.type === CHIP_TAG);

        expect(named.map(({ props }) => [props['data-chip'], props['data-value'], props.children])).toEqual(
            entry.expected.map(({ n, kind }) => [kind, String(n), kind === 'image' ? imageToken(n) : fileToken(n)])
        );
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
