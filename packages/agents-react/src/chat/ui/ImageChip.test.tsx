import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FileChip, ImageChip } from './ImageChip';

describe('an image pill', () => {
    test('draws the thumbnail and the number, and copies the label', () => {
        const html = renderToStaticMarkup(createElement(ImageChip, { n: 2, url: 'blob:thumb', name: 'shot.png', place: 'message' }));

        expect(html).toContain('src="blob:thumb"');
        expect(html).toContain('data-chip="image"');
        expect(html).toContain('data-chip-value="[Image #2]"');
        expect(html).toContain('<span aria-hidden="true" class="sr-only">[Image #2]</span>');
        expect(html).toContain('>image 2</span>');
        expect(html).toContain('aria-label="image 2, shot.png"');
        expect(html).toContain('role="img"');
    });

    test('draws a mark while there is no thumbnail', () => {
        const html = renderToStaticMarkup(createElement(ImageChip, { n: 1, url: null, name: 'shot.png', place: 'editor' }));

        expect(html).not.toContain('<img');
        expect(html).toContain('<svg');
    });

    test('one that opens is a button a keyboard reaches', () => {
        const html = renderToStaticMarkup(createElement(ImageChip, { n: 1, url: null, name: 'shot.png', place: 'message', onOpen: () => {} }));

        expect(html).toContain('role="button"');
        expect(html).toContain('tabindex="0"');
    });

    test('lit swaps the tone', () => {
        const plain = renderToStaticMarkup(createElement(ImageChip, { n: 1, url: null, name: 'a.png', place: 'message' }));
        const lit = renderToStaticMarkup(createElement(ImageChip, { n: 1, url: null, name: 'a.png', place: 'message', lit: true }));

        expect(plain).not.toContain('data-lit');
        expect(lit).toContain('data-lit=""');
        expect(lit).toContain('bg-accent-soft');
        expect(lit).not.toContain('bg-text/8');
    });
});

describe('a file pill', () => {
    test('draws the mark of its type and the number, and copies the label', () => {
        const html = renderToStaticMarkup(createElement(FileChip, { n: 2, name: 'report.pdf', place: 'message' }));

        expect(html).toContain('data-chip="file"');
        expect(html).toContain('data-chip-value="[File #2]"');
        expect(html).toContain('<span aria-hidden="true" class="sr-only">[File #2]</span>');
        expect(html).toContain('>file 2</span>');
        expect(html).toContain('aria-label="file 2, report.pdf"');
        expect(html).toContain('role="img"');
        expect(html).toContain('<use href="#seti-red-pdf"');
        expect(html).not.toContain('<img');
    });

    test('a Word file and a type the set does not know each get a mark', () => {
        const word = renderToStaticMarkup(createElement(FileChip, { n: 1, name: 'Plan.DOCX', place: 'editor' }));
        const unknown = renderToStaticMarkup(createElement(FileChip, { n: 1, name: 'data.xyz123', place: 'editor' }));
        const bare = renderToStaticMarkup(createElement(FileChip, { n: 1, name: 'notes', place: 'message' }));

        expect(word).toContain('<use href="#seti-blue-word"');
        expect(unknown).toContain('<use href="#seti-plain-default"');
        expect(bare).toContain('<use href="#seti-plain-default"');
    });

    test('the mark is 12px in the editor and 14px in a message', () => {
        expect(renderToStaticMarkup(createElement(FileChip, { n: 1, name: 'a.txt', place: 'editor' }))).toContain('width="12"');
        expect(renderToStaticMarkup(createElement(FileChip, { n: 1, name: 'a.txt', place: 'message' }))).toContain('width="14"');
    });

    test('one that opens is a button a keyboard reaches, and lit swaps the tone', () => {
        const html = renderToStaticMarkup(createElement(FileChip, { n: 1, name: 'a.txt', place: 'message', lit: true, onOpen: () => {} }));

        expect(html).toContain('role="button"');
        expect(html).toContain('tabindex="0"');
        expect(html).toContain('data-lit=""');
        expect(html).toContain('bg-accent-soft');
    });
});
