import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { createPage } from '@adecore/editor/testing';
import { act, isValidElement, type ReactElement, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import remarkGfm from 'remark-gfm';
import { ChatHostProvider } from '../../host/host';
import type { Referable } from '../../host/references';
import { ReplyMarkdown } from './Markdown';
import { forgetParsedMarkdown, parsedMarkdownCount, parseMarkdown } from './markdown-cache';
import { ReferenceLookupContext } from './reference-lookup';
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

describe('parseMarkdown', () => {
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

describe('ReplyMarkdown settled faded block caching', () => {
    const page = createPage();
    const fromPage = ['window', 'document', 'Node', 'Element', 'HTMLElement'] as const;
    const names = [...fromPage, 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const previous = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));

    beforeAll(() => {
        for (const name of fromPage) {
            Object.defineProperty(globalThis, name, { value: name === 'window' ? page.window : page.window[name], configurable: true });
        }

        Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true });
    });

    afterAll(() => {
        names.forEach((name, index) => {
            const descriptor = previous[index];

            if (descriptor === undefined) {
                Reflect.deleteProperty(globalThis, name);
            } else {
                Object.defineProperty(globalThis, name, descriptor);
            }
        });
    });

    test('settled faded blocks hit markdown-cache on subsequent re-renders after streaming', async () => {
        const roadmap: Referable = { id: 'view-roadmap', name: 'Roadmap', kind: 'chat', group: 'views' };
        const backlog: Referable = { id: 'view-backlog', name: 'Backlog', kind: 'chat', group: 'views' };
        const text = 'First paragraph with words.\n\nSecond paragraph with #Roadmap.\n\nFinal paragraph.';
        const host = {};
        const root = createRoot(page.host);

        const draw = (streaming: boolean, items: readonly Referable[]) =>
            act(async () =>
                root.render(
                    <ChatHostProvider host={host}>
                        <ReferenceLookupContext value={{ items, open: null }}>
                            <ReplyMarkdown text={text} streaming={streaming} />
                        </ReferenceLookupContext>
                    </ChatHostProvider>
                )
            );

        try {
            await draw(true, [roadmap]);
            await draw(false, [roadmap]);

            // Re-rendering with a new items list that leaves the referenced name unchanged hits the cached faded blocks.
            const before = parsedMarkdownCount();
            await draw(false, [roadmap]);
            expect(parsedMarkdownCount() - before).toBe(0);

            // Adding an unrelated item only re-parses the block that spells `#`, leaving the plain faded blocks cached.
            const beforeAdd = parsedMarkdownCount();
            await draw(false, [roadmap, backlog]);
            expect(parsedMarkdownCount() - beforeAdd).toBe(1);

            // Returning to the original items list hits the cache for every block.
            const beforeReturn = parsedMarkdownCount();
            await draw(false, [roadmap]);
            expect(parsedMarkdownCount() - beforeReturn).toBe(0);

            expect(page.host.querySelectorAll('.chat-fade').length).toBeGreaterThan(0);
            expect(page.host.querySelector('[data-chip="reference"]')?.getAttribute('data-chip-value')).toBe('view-roadmap');
        } finally {
            await act(async () => root.unmount());
        }
    });
});
