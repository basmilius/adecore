import { afterAll, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { createPage } from '@adecore/editor/testing';
import * as hastToJsx from 'hast-util-to-jsx-runtime';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatHostProvider, type ChatHost, type ShellCodeBlockContext } from '../../host/host';
import type { Referable } from '../../host/references';
import type { Highlighter } from './highlighter';
import { splitMarkdownBlocks } from './markdown-blocks';
import { ReferenceLookupContext } from './reference-lookup';

/* Every block that is parsed becomes elements once, so the calls that make them count the parses a render does. */
let parses = 0;
const realToJsxRuntime = hastToJsx.toJsxRuntime;

mock.module('hast-util-to-jsx-runtime', () => ({
    ...hastToJsx,
    toJsxRuntime: function toJsxRuntime(...args: Parameters<typeof realToJsxRuntime>) {
        parses++;

        return realToJsxRuntime(...args);
    }
}));

const { ReplyMarkdown } = await import('./Markdown');
const { forgetParsedMarkdown } = await import('./markdown-cache');

// Each test counts its parses from nothing, whatever an earlier one parsed.
beforeEach(forgetParsedMarkdown);

// A reference definition keeps a reply in one block, so the same reply goes through remark as a whole.
const THROUGH_REMARK = '[unused]: https://example.com\n\n';

const REPLY = { scopeId: 'scope', chatId: 'chat', itemId: 'item' };

interface Rendered {
    html: string;
    shell: ShellCodeBlockContext[];
    parses: number;
}

/* A reply drawn to static markup, with the shell code blocks the host was asked to add actions to. */
function renderReply(text: string, streaming: boolean): Rendered {
    const shell: ShellCodeBlockContext[] = [];

    const host: Partial<ChatHost> = {
        renderShellCodeBlock: (context) => {
            shell.push(context);

            return createElement('button', { 'data-language': context.language, 'data-code': context.code, 'data-complete': context.complete }, 'Run');
        }
    };

    const before = parses;

    const html = renderToStaticMarkup(
        createElement(ChatHostProvider, { host }, createElement(ReplyMarkdown, { text, streaming, reply: { ...REPLY, streaming } }))
    );

    return { html: normalized(html), shell, parses: parses - before };
}

/*
 * Without what is irrelevant to the comparison: the line feeds react-markdown writes between the
 * top-level elements it parses as a whole, which a reply drawn a block at a time does not have between
 * its blocks, and the ids `useId` derives from where an element sits in the tree. Code keeps its own.
 */
function normalized(html: string): string {
    return html
        .split(/(<code[^>]*>[\s\S]*?<\/code>)/)
        .map((part, index) => (index % 2 === 1 ? part : part.replace(/>\n+</g, '><').replace(/ id="base-ui-[^"]*"/g, ' id="base-ui"')))
        .join('');
}

const FENCES: [string, string][] = [
    ['a language', '```ts\nconst a = 1;\n```'],
    ['prose before and after', 'Intro paragraph.\n\n```python\nprint("hi")\n```\n\nAfter it.'],
    ['a tilde fence', '~~~js\nlet x;\n~~~'],
    ['a longer marker around a shorter one', '````md\n```\nnested\n```\n````'],
    ['a longer closing fence with spaces after it', '```ts\nx\n`````   \nafter'],
    ['a closing fence that is too deep', '```ts\nx\n    ```\n```'],
    ['an indented opening', '   ```ts\n   indented\n     deeper\n  less\nnone\n   ```'],
    ['a tab under an indented opening', '  ```\n\tTabbed\n  \tmixed\n  ```'],
    ['extra words in the info string', '```ts title="a.ts" {1,2}\ncode\n```'],
    ['a language markdown cuts short', '```c++\nint x;\n```'],
    ['a backtick in the info string of a tilde fence', '~~~ js `x`\ncode\n~~~'],
    ['a backtick in the info string of a backtick fence', '``` js `x`\ntext'],
    ['an empty body', '```\n```'],
    ['a body of blank lines', '```ts\n\n\n```'],
    ['an unclosed fence', 'Intro.\n\n```ts\nconst a = 1;\nconst b'],
    ['an unclosed fence ending in a line feed', '```ts\nconst a = 1;\n'],
    ['an unclosed fence ending in blank lines', '```ts\nconst a = 1;\n\n\n'],
    ['an opening line alone', '```ts'],
    ['CRLF', '```bash\r\nprintf "one"  \r\nprintf "two"\r\n```\r\nAfter\r\n'],
    ['CRLF, unclosed', 'Intro\r\n```ts\r\nconst a = 1;\r\n\r\n'],
    ['a mermaid diagram', '```mermaid\ngraph TD\n  A-->B\n```'],
    ['an unclosed mermaid diagram', '```mermaid\ngraph TD\n  A-->'],
    ['sh', '```sh\nls -la\n```'],
    ['bash', '```bash\n  printf "héllo"  \n\n```'],
    ['zsh with tildes', '~~~zsh\nprintf `pwd`\n~~~~'],
    ['an unclosed shell fence', '```sh\nprintf unfinished\n'],
    ['a shell fence closed by another marker', '~~~zsh\nprintf unfinished\n```'],
    ['an indented shell fence', '  ```sh\n  ls\n  ```'],
    ['a shell fence with an info string', '```sh title\nls\n```'],
    ['a fence right under a paragraph line', 'Run this:\n```sh\nls -la\n```\nThen this.'],
    ['a fence right under a list', '- item\n```ts\nx\n```'],
    ['a fence right under a quote', '> quoted\n```ts\nx\n```'],
    ['a fence right under a table', '| a |\n|---|\n| b |\n```ts\nx\n```'],
    ['fences one under the other', '```sh\na\n```\n```zsh\nb\n```'],
    ['prose of every kind around it', '# Title\n\n- one\n- two\n\n```ts\nx\n```\n\n1. step\n\n**Done.**']
];

describe('a top-level code fence drawn without parsing', () => {
    test.each(FENCES)('draws %s as remark does', (_, text) => {
        for (const streaming of [false, true]) {
            const direct = renderReply(text, streaming);
            const reference = renderReply(THROUGH_REMARK + text, streaming);
            expect(reference.parses).toBe(1);
            expect(direct.html).toBe(reference.html);
            expect(direct.shell).toEqual(reference.shell);
        }
    });

    test('every case but the ones markdown reads differently is drawn directly', () => {
        const remarked = new Set(['a backtick in the info string of a backtick fence']);

        for (const [name, text] of FENCES) {
            expect([name, splitMarkdownBlocks(text).some((block) => block.fence !== undefined)]).toEqual([name, !remarked.has(name)]);
        }
    });

    test('a language markdown decodes is left to markdown', () => {
        const text = '```c\\+\\+\nint x;\n```';
        expect(splitMarkdownBlocks(text).some((block) => block.fence !== undefined)).toBe(false);
        expect(renderReply(text, false).html).toBe(renderReply(THROUGH_REMARK + text, false).html);
    });

    test.each([
        ['a list item', '1. Step\n\n   ```bash\n   ls\n   ```\n2. Next\n   ```sh\n   pwd\n   ```'],
        ['a nested list item', '- one\n  - two\n    ```ts\n    x\n    ```'],
        ['a block quote', '> ```sh\n> printf quoted\n> ```']
    ])('a fence inside %s still goes through remark', (_, text) => {
        expect(splitMarkdownBlocks(text).every((block) => block.fence === undefined)).toBe(true);
        const direct = renderReply(text, false);
        expect(direct.parses).toBeGreaterThan(0);
        expect(direct.html).toContain('chat-code');
        expect(direct.shell).toEqual([]);
        expect(direct.html).toBe(renderReply(THROUGH_REMARK + text, false).html);
    });
});

describe('a fence the host draws', () => {
    /* A host that draws a `card` fence itself and leaves every other language to the code block. */
    function renderWithCards(text: string, streaming: boolean): { html: string; asked: string[] } {
        const asked: string[] = [];

        const host: Partial<ChatHost> = {
            renderCodeFence: (language, code) => {
                asked.push(`${language}:${code}`);

                return language === 'card' ? createElement('aside', { 'data-card': code }) : null;
            }
        };

        const html = renderToStaticMarkup(
            createElement(ChatHostProvider, { host }, createElement(ReplyMarkdown, { text, streaming, reply: { ...REPLY, streaming } }))
        );

        return { html, asked };
    }

    test.each([
        ['at the top level', 'Proposed:\n\n```card\n0002\n```'],
        ['inside a list item', '- Proposed:\n\n  ```card\n  0002\n  ```']
    ])('draws one %s in place of the code block', (_, text) => {
        const { html } = renderWithCards(text, false);

        expect(html).toContain('<aside data-card="0002"></aside>');
        expect(html).not.toContain('chat-code');
    });

    test('leaves a language it answers null for to the code block', () => {
        const { html, asked } = renderWithCards('```ts\nconst a = 1;\n```', false);

        expect(asked).toEqual(['ts:const a = 1;']);
        expect(html).toContain('chat-code');
    });

    test('is not asked for a top-level fence that is still open', () => {
        const { html, asked } = renderWithCards('Proposed:\n\n```card\n00', true);

        expect(asked).toEqual([]);
        expect(html).toContain('chat-code');
    });

    test.each([
        ['a list item', '- Proposed:\n\n  ```card\n  00'],
        ['a block quote', '> ```card\n> 00\n'],
        ['a block quote in a list item', '- > ```card\n  > 00']
    ])('is not asked for one in %s until it closed or the reply stopped', (_, text) => {
        expect(renderWithCards(text, true).asked).toEqual([]);
        expect(renderWithCards(text, false).asked).toEqual(['card:00']);
    });

    test('keeps the ones that closed above one that is still open in the same list', () => {
        const { html, asked } = renderWithCards('- One\n  ```card\n  0001\n  ```\n- Two\n  ```card\n  00', true);

        expect(asked).toEqual(['card:0001']);
        expect(html).toContain('<aside data-card="0001"></aside>');
    });

    test('draws one in a quote as soon as it closed, while the reply goes on', () => {
        expect(renderWithCards('> ```card\n> 0002\n> ```', true).asked).toEqual(['card:0002']);
    });
});

const ROADMAP: Referable = { id: 'view-roadmap', name: 'Roadmap', kind: 'chat', group: 'views' };
const BACKLOG: Referable = { id: 'view-backlog', name: 'Backlog', kind: 'chat', group: 'views' };

/* A finished reply drawn under the names a `#` may stand for, with the parses it took. */
function renderNamed(text: string, items: readonly Referable[]): { html: string; parses: number } {
    const before = parses;

    const html = renderToStaticMarkup(
        <ChatHostProvider host={{}}>
            <ReferenceLookupContext value={{ items, open: null }}>
                <ReplyMarkdown text={text} streaming={false} />
            </ReferenceLookupContext>
        </ChatHostProvider>
    );

    return { html, parses: parses - before };
}

describe('a reply under the names a # may stand for', () => {
    test('a block that spells no # is parsed once, whatever the names', () => {
        const text = 'First paragraph.\n\nSecond paragraph.';
        const first = renderNamed(text, [ROADMAP]);
        const second = renderNamed(text, [ROADMAP, BACKLOG]);

        expect([first.parses, second.parses]).toEqual([2, 0]);
        expect(second.html).toBe(first.html);
    });

    test('a block that spells a name is parsed again once the names change, and draws what it names as a chip', () => {
        const text = 'Plain.\n\nSee #Roadmap.';
        const first = renderNamed(text, [ROADMAP]);
        const moved = renderNamed(text, [{ ...ROADMAP, id: 'view-roadmap-moved' }]);

        expect([first.parses, moved.parses]).toEqual([2, 1]);
        expect(first.html).toContain('data-chip-value="view-roadmap"');
        expect(moved.html).toContain('data-chip-value="view-roadmap-moved"');
    });

    test('a # written as its entity still names a view', () => {
        expect(renderNamed('See &num;Roadmap.', [ROADMAP]).html).toContain('data-chip-value="view-roadmap"');
    });

    test('names that run to thousands of characters push no parsed block out', () => {
        const items = Array.from({ length: 200 }, (_, index): Referable => ({
            ...ROADMAP,
            id: `view-${index}`,
            name: `View ${index} ${'of a long name '.repeat(4)}`
        }));
        const texts = Array.from({ length: 60 }, (_, index) => `Step ${index} of #Roadmap.`);

        for (const text of texts) {
            renderNamed(text, [ROADMAP, ...items]);
        }

        expect(renderNamed(texts[0]!, [ROADMAP, ...items]).parses).toBe(0);
    });
});

/* A highlighter of the host with the grammar and the theme already in, so a code block draws its lines at once. */
const highlighter = {
    getLoadedLanguages: () => ['typescript'],
    getLoadedThemes: () => ['github-light'],
    loadLanguage: async () => {},
    loadTheme: async () => {},
    getTheme: () => ({ fg: '#000000' }),
    codeToTokens: (code: string) => ({ tokens: code.split('\n').map((line) => [{ content: line, offset: 0, color: '#123456' }]), grammarState: undefined })
} as unknown as Highlighter;

const host: Partial<ChatHost> = {
    code: { useMode: () => 'light', useThemes: () => ({ light: 'github-light', dark: 'github-dark' }), custom: [], highlighter: async () => highlighter }
};

describe('a streaming reply in a page', () => {
    const page = createPage();
    const fromPage = ['window', 'document', 'Node', 'Element', 'HTMLElement'] as const;
    const names = [...fromPage, 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const previous = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
    let root: Root;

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

    async function show(text: string, streaming: boolean): Promise<void> {
        await act(async () =>
            root.render(
                <ChatHostProvider host={host}>
                    <ReplyMarkdown text={text} streaming={streaming} />
                </ChatHostProvider>
            )
        );
    }

    async function mount(text: string): Promise<void> {
        root = createRoot(page.host);
        await show(text, true);

        // The lent highlighter arrives after the first frame.
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
    }

    test('appending words does not split a settled prefix into lines again', async () => {
        const prefix = 'CACHE_PREFIX_MARKER paragraph.\n\n' + Array.from({ length: 30 }, (_, index) => `Settled paragraph ${index}.\n\n`).join('');
        let text = prefix + 'Tail begins\nword';
        root = createRoot(page.host);
        await show(text, true);
        const original = String.prototype.split;
        let scanned = 0;
        const split = spyOn(String.prototype, 'split').mockImplementation(function (this: string, separator: unknown, limit?: number): string[] {
            const source = String(this);

            if (separator === '\n' && source.startsWith('CACHE_PREFIX_MARKER')) {
                scanned += source.length;
            }

            return Reflect.apply(original, this, [separator, limit]) as string[];
        });

        try {
            for (const word of [' one', ' two', ' three']) {
                text += word;
                await show(text, true);
            }

            expect(page.host.querySelector('p')!.textContent).toBe('CACHE_PREFIX_MARKER paragraph.');
            expect(page.host.querySelector('p:last-child')!.textContent).toContain('word one two three');
            expect(scanned).toBe(0);
        } finally {
            split.mockRestore();
            await act(async () => root.unmount());
        }
    });

    test('a late definition updates an earlier link and a replacement starts fresh', async () => {
        const text = 'First [doc].\n\nSecond.\n\nTail\nlast';
        root = createRoot(page.host);

        try {
            await show(text, true);
            expect(page.host.querySelector('a')).toBeNull();
            await show(text + '\n\n[doc]: https://example.com', true);
            expect(page.host.querySelector('a')!.getAttribute('href')).toBe('https://example.com');
            await show('Replacement.\n\nTail\nnew', false);
            expect(page.host.textContent).toContain('Replacement.');
            expect(page.host.textContent).not.toContain('First');
            expect(page.host.querySelector('a')).toBeNull();
        } finally {
            await act(async () => root.unmount());
        }
    });

    test('closing a fence keeps its code block and the lines it drew', async () => {
        await mount('Intro\n```ts\nconst a = 1;\nconst b');
        const block = page.host.querySelector('.chat-code');
        const line = page.host.querySelector('.chat-code .line');
        expect(line?.textContent).toBe('const a = 1;');
        await show('Intro\n```ts\nconst a = 1;\nconst b = 2;\n```', true);
        await show('Intro\n```ts\nconst a = 1;\nconst b = 2;\n```\n\nAfter it.', true);
        await show('Intro\n```ts\nconst a = 1;\nconst b = 2;\n```\n\nAfter it.', false);
        expect(page.host.querySelector('.chat-code')).toBe(block);
        expect(page.host.querySelector('.chat-code .line')).toBe(line);
        expect([...page.host.querySelectorAll('.chat-code .line')].map((element) => element.textContent)).toEqual(['const a = 1;', 'const b = 2;']);
        await act(async () => root.unmount());
    });

    test('the end of a stream parses no block again, and only then calls a shell command complete', async () => {
        const complete: boolean[] = [];

        const shellHost: Partial<ChatHost> = {
            ...host,
            renderShellCodeBlock: (context) => {
                complete.push(context.complete);

                return createElement('button', { 'data-complete': context.complete }, 'Run');
            }
        };

        const text = Array.from({ length: 40 }, (_, index) => `Paragraph ${index} with *some* words.`).join('\n\n') + '\n\n- a list\n\n```sh\nls -la\n```';

        const draw = (itemStreaming: boolean, revealing: boolean) =>
            act(async () =>
                root.render(
                    <ChatHostProvider host={shellHost}>
                        <ReplyMarkdown text={text} streaming={revealing} reply={{ ...REPLY, streaming: itemStreaming }} />
                    </ChatHostProvider>
                )
            );

        root = createRoot(page.host);

        try {
            await draw(true, true);
            const before = parses;
            await draw(false, true);
            await draw(false, false);

            expect(parses - before).toBe(0);
            expect(page.host.querySelectorAll('p')).toHaveLength(40);
            // The words keep their spans, without the fade that would play again once the thread is shown again.
            expect(page.host.querySelector('.chat-markdown')!.hasAttribute('data-faded-in')).toBe(true);
            expect(page.host.querySelector('[data-complete]')!.getAttribute('data-complete')).toBe('true');
            expect(complete.at(0)).toBe(false);
        } finally {
            await act(async () => root.unmount());
        }
    });

    test('a finished reply mounted again parses nothing, and a reply that differs by a word parses what changed', async () => {
        const text = Array.from({ length: 30 }, (_, index) => `Paragraph ${index} with *some* words.`).join('\n\n');
        const parsed: number[] = [];
        const seventh: (string | null | undefined)[] = [];

        for (const shown of [text, text, text.replace('Paragraph 7 ', 'Paragraph seven ')]) {
            root = createRoot(page.host);
            const before = parses;
            await show(shown, false);
            parsed.push(parses - before);
            seventh.push(page.host.querySelectorAll('p')[7]?.textContent);
            await act(async () => root.unmount());
        }

        expect(parsed).toEqual([30, 0, 1]);
        expect(seventh).toEqual(['Paragraph 7 with some words.', 'Paragraph 7 with some words.', 'Paragraph seven with some words.']);
    });

    test.each([10, 2000])('a word added to a fence of %i lines parses nothing', async (count) => {
        let text = `Intro.\n\n\`\`\`ts\n${Array.from({ length: count }, (_, index) => `const value${index} = ${index};`).join('\n')}\n`;
        await mount(text);
        const before = parses;

        for (let index = 0; index < 30; index++) {
            text += index % 5 === 4 ? '\n' : `word${index} `;
            await show(text, true);
        }

        expect(parses - before).toBe(0);
        expect(page.host.querySelectorAll('.chat-code .line')).toHaveLength(count + 6);
        await act(async () => root.unmount());
    });
});
