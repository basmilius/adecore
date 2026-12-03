import { describe, expect, test } from 'bun:test';
import i18next from 'i18next';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SelectProps } from './select-shared.ts';
import { Select } from './Select.tsx';
import { UIProvider } from './UIProvider.tsx';

const i18n = i18next.createInstance();

await i18n.init({ lng: 'en', fallbackLng: 'en', resources: {}, interpolation: { escapeValue: false } });

const render = (node: ReactNode): string => renderToStaticMarkup(<UIProvider i18n={i18n}>{node}</UIProvider>);

const items = ['One', 'Two', 'Three'].map((label) => ({ value: label.toLowerCase(), label }));
const base: SelectProps<string> = { label: 'Number', value: 'two', onValueChange: () => {}, items };

describe('a select', () => {
    test('draws the same trigger with or without search', () => {
        // Ids aside, which every render makes anew.
        const plain = render(<Select {...base} />).replaceAll(/_R_\w+_/g, '');
        const searching = render(<Select {...base} searchable />).replaceAll(/_R_\w+_/g, '');

        expect(plain).toContain('aria-label="Number"');
        expect(plain).toContain('>Two<');
        expect(searching).toBe(plain);
    });
});
