import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { testNamesNoApp } from '../../../scripts/app-names.ts';

describe('the boundary of the package', () => {
    testNamesNoApp(import.meta.url);

    test('a color is a token, set only in the two token blocks of the stylesheet', () => {
        const css = readFileSync(new URL('terminal.css', import.meta.url), 'utf8');
        const rules = css.slice(css.indexOf('@layer components'));
        expect(rules.match(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(/g)).toBeNull();
    });
});
