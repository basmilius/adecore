import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { SplitButton } from './SplitButton.tsx';

describe('a split button', () => {
    test('disables each half on its own', () => {
        const actionOff = renderToStaticMarkup(
            <SplitButton disabled menuLabel="More" menu={null}>
                Push
            </SplitButton>
        );

        expect(actionOff).toMatch(/<button[^>]*disabled=""[^>]*>Push<\/button>/);
        expect(actionOff).not.toMatch(/aria-label="More"[^>]*disabled/);

        const menuOff = renderToStaticMarkup(
            <SplitButton menuDisabled menuLabel="More" menu={null}>
                Push
            </SplitButton>
        );

        expect(menuOff).not.toMatch(/disabled=""[^>]*>Push<\/button>/);
        expect(menuOff).toMatch(/<button[^>]*disabled=""[^>]*aria-label="More"|<button[^>]*aria-label="More"[^>]*disabled=""/);
    });
});
