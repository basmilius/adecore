import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { shortcut } from './shortcut.ts';
import { ShortcutInput } from './ShortcutInput.tsx';

const PALETTE = shortcut('Mod+K');

describe('a shortcut input', () => {
    test('is a button that prints the shortcut key by key and names it after its label', () => {
        const markup = renderToStaticMarkup(<ShortcutInput value={shortcut('Mod+Shift+P')} onChange={() => {}} label="Shortcut for Open palette" />);
        expect(markup).toMatch(/^<button type="button"/);
        expect(markup).toMatch(/aria-label="Shortcut for Open palette: [^"]*P"/);
        expect(markup.match(/<kbd/g)).toHaveLength(3);
        expect(markup).not.toContain('Press a shortcut');
    });

    test('can be disabled', () => {
        const markup = renderToStaticMarkup(<ShortcutInput value={PALETTE} onChange={() => {}} label="Shortcut" disabled />);
        expect(markup).toContain('disabled=""');
    });
});
