import { describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import { rehypeFadeWords, wordSegments } from './rehype-fade';
import { elementsOf, type Rendered } from './rendered-elements.fixture.test';

function render(text: string): Rendered[] {
    return elementsOf(ReactMarkdown({ children: text, rehypePlugins: [rehypeFadeWords] }));
}

function spans(text: string): { key: string | null; word: ReactNode }[] {
    return render(text)
        .filter((element) => element.type === 'span')
        .map((element) => ({ key: element.key, word: element.props.children }));
}

describe('wordSegments', () => {
    test('keeps the whitespace between words as segments of its own', () => {
        expect(wordSegments('Hello  big\nworld ')).toEqual(['Hello', '  ', 'big', '\n', 'world', ' ']);
    });
});

describe('rehypeFadeWords', () => {
    test('wraps every word and leaves code alone', () => {
        const rendered = render('Run `bun test` now.\n\n```\ncode here\n```');
        expect(rendered.filter((element) => element.type === 'span').map((element) => element.props.children)).toEqual(['Run', 'now.']);
        expect(rendered.find((element) => element.type === 'code' && element.props.children === 'bun test')).toBeDefined();
        expect(rendered.find((element) => element.type === 'code' && element.props.children === 'code here\n')).toBeDefined();
    });

    test('the spans already there keep their keys when more text arrives', () => {
        const before = spans('Hello **bold** wor');
        const after = spans('Hello **bold** world, and more text');
        expect(after.slice(0, before.length - 1)).toEqual(before.slice(0, -1));
        expect(after[before.length - 1]!.key).toBe(before.at(-1)!.key);
    });
});
