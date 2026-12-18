import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatHostProvider } from '../../host/host';
import { Markdown, ReplyMarkdown } from './Markdown';

const REPLY = { scopeId: 'scope', chatId: 'chat', itemId: 'item' };

function renderReply(text: string, streaming = false): string {
    return renderToStaticMarkup(
        createElement(ChatHostProvider, { host: {} }, createElement(ReplyMarkdown, { text, streaming, reply: { ...REPLY, streaming } }))
    );
}

describe('line break tags in an assistant reply', () => {
    test.each(['<br>', '<br/>', '<br />', '</br>'])('%s in a table cell is a line break, settled and streaming', (tag) => {
        for (const streaming of [false, true]) {
            const html = renderReply(`| a | b |\n| - | - |\n| first${tag}second | x |`, streaming);

            expect(html.match(/<br\/>/g)).toHaveLength(1);
            expect(html).not.toContain('&lt;');
        }
    });

    test('a break tag between words of a paragraph is a line break', () => {
        expect(renderReply('one</br>two').match(/<br\/>/g)).toHaveLength(1);
        expect(renderReply('one</br>two')).not.toContain('&lt;');
    });

    test('every other tag stays as react-markdown draws it', () => {
        const html = renderReply('| a |\n| - |\n| one<br class="x">two<b>three |');

        expect(html).not.toContain('<br/>');
        expect(html).not.toContain('<b>');
    });

    test('plain Markdown draws a break tag as a line break too', () => {
        const html = renderToStaticMarkup(createElement(ChatHostProvider, { host: {} }, createElement(Markdown, { text: 'one<br>two' })));

        expect(html.match(/<br\/>/g)).toHaveLength(1);
    });
});
