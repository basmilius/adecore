import { describe, expect, test } from 'bun:test';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { remarkHtmlAsText } from './remark-html-as-text';

interface Rendered {
    type: string;
    children: ReactNode;
}

/* The elements react-markdown hands React, flattened, without rendering them into a DOM. */
function elementsOf(node: ReactNode): Rendered[] {
    if (Array.isArray(node)) {
        return node.flatMap(elementsOf);
    }

    if (!isValidElement(node)) {
        return [];
    }

    const element = node as ReactElement<{ children?: ReactNode }>;
    const own = typeof element.type === 'string' ? [{ type: element.type, children: element.props.children }] : [];

    return [...own, ...elementsOf(element.props.children)];
}

function textOf(node: ReactNode): string {
    if (typeof node === 'string') {
        return node;
    }

    if (Array.isArray(node)) {
        return node.map(textOf).join('');
    }

    if (isValidElement(node)) {
        return textOf((node as ReactElement<{ children?: ReactNode }>).props.children);
    }

    return '';
}

function render(text: string): ReactNode {
    return ReactMarkdown({ children: text, remarkPlugins: [remarkGfm, remarkHtmlAsText, remarkBreaks] });
}

describe('remarkHtmlAsText', () => {
    test('keeps an inline tag as the text a person typed', () => {
        const rendered = render('Look at the <span> element');
        expect(textOf(rendered)).toBe('Look at the <span> element');
        expect(elementsOf(rendered).some((element) => element.type === 'span')).toBe(false);
    });

    test('leaves a tag in inline code to the code', () => {
        const code = elementsOf(render('Look at `<span>` here')).find((element) => element.type === 'code');
        expect(code?.children).toBe('<span>');
    });

    test('puts an HTML block in a paragraph with its line breaks', () => {
        const elements = elementsOf(render('<div>\nhello\n</div>'));
        const paragraph = elements.find((element) => element.type === 'p');
        expect(paragraph).toBeDefined();
        expect(textOf(paragraph!.children)).toBe('<div>\nhello\n</div>');
        expect(elements.filter((element) => element.type === 'br')).toHaveLength(2);
    });

    test.each(['<br>', '<br/>', '<br />', '</br>', '<BR>'])('draws %s in a table cell as a line break', (tag) => {
        const rendered = render(`| a |\n| - |\n| one${tag}two |`);
        const cell = elementsOf(rendered).filter((element) => element.type === 'td');

        expect(cell).toHaveLength(1);
        expect(elementsOf(cell[0]!.children).filter((element) => element.type === 'br')).toHaveLength(1);
        expect(textOf(cell[0]!.children)).toBe('one\ntwo');
    });

    test('draws a break tag between words of a paragraph as a line break', () => {
        const rendered = render('one<br>two');

        expect(elementsOf(rendered).filter((element) => element.type === 'br')).toHaveLength(1);
        expect(textOf(rendered)).toBe('one\ntwo');
    });

    test('keeps every other tag in a table cell as text', () => {
        const rendered = render('| a |\n| - |\n| one<br class="x">two<b>three |');

        expect(elementsOf(rendered).some((element) => element.type === 'br')).toBe(false);
        expect(textOf(rendered)).toContain('one<br class="x">two<b>three');
    });

    test('keeps a comment as text', () => {
        expect(textOf(render('before <!-- note --> after'))).toBe('before <!-- note --> after');
    });
});
