import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ImageChip } from './ImageChip';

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
