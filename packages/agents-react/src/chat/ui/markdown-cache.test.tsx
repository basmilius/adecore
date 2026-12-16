import { beforeEach, describe, expect, test } from 'bun:test';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { forgetParsedMarkdown, messageVariant, parseMarkdown } from './markdown-cache';
import { CHIP_TAG, rehypeNamedReferences } from './rehype-chips';
import { FADE_CLASS, rehypeFadeWords } from './rehype-fade';

beforeEach(forgetParsedMarkdown);

function collectElements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
    if (Array.isArray(node)) {
        return node.flatMap(collectElements);
    }

    if (!isValidElement(node)) {
        return [];
    }

    const element = node as ReactElement<Record<string, unknown>>;

    return [element, ...collectElements(element.props.children as ReactNode)];
}

/* The table react-markdown reads, which is a dependency of it and not of this package. */
async function installedUrlAttributes(): Promise<Record<string, readonly string[] | null>> {
    const path = Bun.resolveSync('html-url-attributes', Bun.resolveSync('react-markdown', import.meta.dir));
    const { urlAttributes } = (await import(path)) as { urlAttributes: Record<string, readonly string[] | null> };

    return urlAttributes;
}

describe('parseMarkdown', () => {
    test('reuses a message only with the same ordered picture bindings', () => {
        const options = { children: 'See [Image #1]' };
        const draw = (ids?: string[]) => parseMarkdown(messageVariant({}, ids), options);
        const first = draw(['one', 'two']);

        expect(draw(['one', 'two'])).toBe(first);
        expect(draw(['two', 'one'])).not.toBe(first);
        expect(draw(['other', 'two'])).not.toBe(first);
        expect(draw()).not.toBe(first);
    });

    test('reuses a message only with the same ordered file bindings beside its pictures', () => {
        const options = { children: 'See [File #1] in [Image #1]' };
        const draw = (images?: string[], files?: string[]) => parseMarkdown(messageVariant({}, images, files), options);
        const first = draw(['shot'], ['one', 'two']);

        expect(draw(['shot'], ['one', 'two'])).toBe(first);
        expect(draw(['shot'], ['two', 'one'])).not.toBe(first);
        expect(draw(['shot'])).not.toBe(first);
        // The same id as a picture and as a file is another binding.
        expect(draw(['one'], ['shot'])).not.toBe(draw(['shot'], ['one']));
    });

    test('sanitizes unsafe URL protocols and preserves safe URLs', () => {
        const element = parseMarkdown(null, {
            remarkPlugins: [remarkGfm],
            children: [
                '[bad](javascript:alert(1))',
                '[also bad](vbscript:msgbox(1))',
                '[data](data:text/html,<script>alert(1)</script>)',
                '![bad img](javascript:alert(1))',
                '[safe](https://example.com/docs)',
                '[mail](mailto:test@example.com)',
                '[relative](/docs/guide.md)',
                '![safe img](https://example.com/pic.png)'
            ].join(' ')
        });

        const html = renderToStaticMarkup(element);
        const images = collectElements(element).filter((node) => node.type === 'img');

        expect(html).not.toContain('javascript:');
        expect(html).not.toContain('vbscript:');
        expect(html).not.toContain('data:text/html');
        expect(html).toContain('href=""');
        expect(images.map((image) => image.props.src)).toEqual(['', 'https://example.com/pic.png']);
        expect(html).toContain('href="https://example.com/docs"');
        expect(html).toContain('href="mailto:test@example.com"');
        expect(html).toContain('href="/docs/guide.md"');
        expect(html).toContain('src="https://example.com/pic.png"');
    });

    test('takes an unsafe URL out of every attribute react-markdown takes it out of', async () => {
        const urlAttributes = await installedUrlAttributes();
        // A tag the table does not name, for the attributes it holds on every element and as the one it leaves alone.
        const tags = [...new Set(Object.values(urlAttributes).flatMap((names) => names ?? [])), 'span'];
        const properties = Object.fromEntries(Object.keys(urlAttributes).map((attribute) => [attribute, 'javascript:alert(1)']));

        function rehypeEveryUrlAttribute() {
            return (tree: { children: unknown[] }) => {
                tree.children = tags.map((tagName) => ({ type: 'element', tagName, properties: { ...properties }, children: [] }));
            };
        }

        const options = { rehypePlugins: [rehypeEveryUrlAttribute], children: 'text' };

        const drawn = (tree: ReactNode) =>
            collectElements(tree)
                .filter((element) => typeof element.type === 'string')
                .map(({ type, props: { node: _node, ...props } }) => ({ type, props }));

        const expected = drawn(ReactMarkdown(options));

        expect(expected).toHaveLength(tags.length);
        expect(JSON.stringify(expected)).toContain('"href":""');
        expect(drawn(parseMarkdown(null, options))).toEqual(expected);
    });

    test('turns raw HTML into text by default and drops it with skipHtml', () => {
        const defaultHtml = renderToStaticMarkup(parseMarkdown(null, { remarkPlugins: [remarkGfm], children: 'Before <script>x</script> after' }));
        const skippedHtml = renderToStaticMarkup(
            parseMarkdown(null, { remarkPlugins: [remarkGfm], skipHtml: true, children: 'Before <script>x</script> after' })
        );

        expect(defaultHtml).toContain('&lt;script&gt;x&lt;/script&gt;');
        expect(defaultHtml).not.toContain('<script>');
        expect(skippedHtml).not.toContain('&lt;script&gt;');
        expect(skippedHtml).not.toContain('<script>');
    });

    test('keeps fade spans as plain intrinsic span elements while mapping chips through chat-chip', () => {
        const chipCalls: string[] = [];

        function CustomChip({ 'data-chip': kind, 'data-value': value }: { 'data-chip'?: string; 'data-value'?: string }) {
            chipCalls.push(`${kind}:${value}`);

            return <span data-chip={kind} data-chip-value={value} />;
        }

        const tree = parseMarkdown(null, {
            remarkPlugins: [remarkGfm],
            rehypePlugins: [[rehypeNamedReferences, { items: [{ id: 'view-1', name: 'Roadmap' }] }], rehypeFadeWords],
            components: { [CHIP_TAG]: CustomChip },
            children: 'See #Roadmap now.'
        });

        const elements = collectElements(tree);
        const fadeSpans = elements.filter((element) => element.props.className === FADE_CLASS);
        const chipNodes = elements.filter((element) => element.type === CustomChip);

        expect(fadeSpans.length).toBeGreaterThanOrEqual(2);
        expect(fadeSpans.every((element) => element.type === 'span')).toBe(true);
        expect(fadeSpans.map((element) => element.props.children)).toEqual(['See', 'now.']);
        expect(chipNodes).toHaveLength(1);

        const html = renderToStaticMarkup(tree);
        expect(chipCalls).toEqual(['reference:view-1']);
        expect(html).toContain('<span data-chip="reference" data-chip-value="view-1"></span>');
        expect(html).toContain('<span class="chat-fade">See</span>');
    });
});
