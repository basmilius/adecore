import { Glob } from 'bun';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/* The apps that use the library, which its code, readmes and docs never name. */
export const APP_NAMES = /ruimte|aftermotion|solvidi|command[ -]center|zegel|observatory|house[ -]studio|meteocons/i;

/* Declares the test over the sources and the readme of the package whose `src/boundary.test.ts` has this `import.meta.url`. */
export function testNamesNoApp(url: string): void {
    test('the code and the readme never name an app that uses the package', () => {
        const root = fileURLToPath(new URL('..', url));

        // The boundary test itself may name the scope of an app, to forbid it.
        const naming = ['README.md', ...new Glob('src/**/*.{ts,tsx,css,json}').scanSync(root)].filter(
            (path) => !path.endsWith('boundary.test.ts') && APP_NAMES.test(readFileSync(join(root, path), 'utf8'))
        );

        expect(naming).toEqual([]);
    });
}
