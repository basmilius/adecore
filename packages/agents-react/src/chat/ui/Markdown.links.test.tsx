import { describe, expect, test } from 'bun:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatHostProvider, type ChatHost } from '../../host/host';
import { ChatScopeContext } from '../../scope';
import { testScope } from '../../scope.fixture.test';
import { FileLinkContext } from './file-links';
import { Markdown, MessageMarkdown, ReplyMarkdown } from './Markdown';

/* Links every target that is not a web or mail address, and shows the path it was asked about. */
const FILE_LINKS: ChatHost['fileLinks'] = {
    target: (text) => (/^(https?|mailto):/.test(text) || text === '' ? null : { path: text, directory: false }),
    open: () => {}
};

function render(element: ReturnType<typeof createElement>, fileLinks: ChatHost['fileLinks'] = FILE_LINKS): string {
    return renderToStaticMarkup(createElement(ChatHostProvider, { host: { fileLinks } }, element));
}

function reply(text: string): ReturnType<typeof createElement> {
    return createElement(ReplyMarkdown, { text, streaming: false });
}

function markdown(props: ComponentProps<typeof Markdown>): ReturnType<typeof createElement> {
    return createElement(Markdown, props);
}

const FILE_TARGETS = [
    ['file:///home/me/notes.md', '/home/me/notes.md'],
    ['file://localhost/home/me/notes.md', '/home/me/notes.md'],
    ['file:///C:/repo/main.go', 'C:/repo/main.go'],
    ['C:/repo/main.go:42', 'C:/repo/main.go:42'],
    ['C:\\repo\\main.go', 'C:\\repo\\main.go'],
    ['main.go:42', 'main.go:42'],
    ['main.go:42:7', 'main.go:42:7']
] as const;

describe('a link to a file in markdown', () => {
    test.each(FILE_TARGETS)('%s opens the file', (href, path) => {
        for (const element of [reply(`[it](${href})`), createElement(MessageMarkdown, { text: `[it](${href})` }), markdown({ text: `[it](${href})` })]) {
            expect(render(element)).toContain(`data-file-path="${path}"`);
        }
    });

    test.each(FILE_TARGETS)('%s is no address where it cannot be opened', (href) => {
        expect(render(reply(`[it](${href})`), null)).toContain('<a href=""');
        expect(render(markdown({ text: `[it](${href})`, fileLinks: false }))).toContain('<a href=""');
    });

    test.each([
        'javascript:alert(1)',
        'javascript:42',
        'data:text/html,x',
        'vbscript:x',
        'file://server/share/a.md',
        'file:////server/share/a.md',
        'file://localhost//server/share/a.md',
        'file:///%5C%5Cserver/share/a.md',
        'file:///%2Fserver/share/a.md',
        'steam://run/1',
        'tel:12345',
        'example.com:8080',
        '127.0.0.1:3000',
        'com.example.app:42'
    ])('%s stays refused', (href) => {
        const html = render(reply(`[it](${href})`));

        expect(html).toContain('<a href=""');
        expect(html).not.toContain('data-file-path');
    });

    test('an image keeps refusing the forms a link takes', () => {
        const html = render(reply('![a](file:///etc/a.png) ![b](C:/a.png)'));

        expect(html).not.toContain('file:');
        expect(html).not.toContain('C:/');
    });
});

describe('a commit hash in inline code', () => {
    const scope = testScope('studio');

    function draw(text: string, asked: string[] = []): string {
        const useCommitLink: ChatHost['useCommitLink'] = (hash, cwd, scopeId) => {
            asked.push(`${scopeId} ${cwd} ${hash}`);

            return hash === '30e7316e3' ? { subject: 'Keep the order of the list', open: () => undefined } : null;
        };
        const inChat = createElement(ChatScopeContext, { value: scope }, createElement(FileLinkContext, { value: '/work/atlas' }, reply(text)));

        return renderToStaticMarkup(createElement(ChatHostProvider, { host: { useCommitLink } }, inChat));
    }

    test('is a link once the host knows the commit, and code until then', () => {
        const asked: string[] = [];
        const html = draw('Fixed in `30e7316e3`, not in `aaaa1111`.', asked);

        expect(html).toContain('data-commit="30e7316e3"');
        expect(html).not.toContain('data-commit="aaaa1111"');
        expect(html).toContain('aaaa1111');
        expect(asked).toEqual(['studio /work/atlas 30e7316e3', 'studio /work/atlas aaaa1111']);
    });

    test('is plain code in the words of a link, as a path is', () => {
        const html = draw('[see `30e7316e3`](https://example.com) and [`src/a.ts`](https://example.com)');
        expect(html).not.toContain('<button');
        expect(html).toMatch(/<a href="https:\/\/example.com"[^>]*>see <code[^>]*>30e7316e3<\/code>/);
    });

    test('is not looked for in a number, a word, a short hash or plain text', () => {
        const asked: string[] = [];

        draw('`1234567` and `defaced` and `30e73` and 30e7316e3', asked);
        expect(asked).toEqual([]);
    });
});

describe('a link to an IPv6 address', () => {
    test.each(['http://[::1]:3000/a', 'https://[2001:db8::1]/'])('%s keeps its brackets', (href) => {
        expect(render(reply(`[it](${href})`))).toContain(`href="${href}"`);
        expect(render(markdown({ text: `[it](${href})`, fileLinks: false }))).toContain(`href="${href}"`);
    });
});

describe('a tilde', () => {
    const text = 'It takes 20~30 s, or 40~50 s.';

    test('one on each side of some words strikes nothing through', () => {
        for (const element of [reply(text), createElement(MessageMarkdown, { text }), markdown({ text }), markdown({ text, breaks: true })]) {
            expect(render(element)).not.toContain('<del>');
        }
    });

    test('two on each side still do', () => {
        expect(render(reply('~~gone~~'))).toContain('<del>gone</del>');
    });
});
