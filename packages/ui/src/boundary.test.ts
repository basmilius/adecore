import { Glob } from 'bun';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testNamesNoApp } from '../../../scripts/app-names.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));

/* The tests every package shares, the one import a test takes from outside its package. */
const SHARED_TEST = /from '\.\.\/\.\.\/\.\.\/scripts\/(?:app-names|public-api)\.ts'/;

function sources(): { path: string; text: string }[] {
    return [...new Glob('**/*.{ts,tsx}').scanSync(HERE)]
        .map((path) => path.replaceAll('\\', '/'))
        .map((path) => {
            const text = readFileSync(join(HERE, path), 'utf8');

            return { path, text: path.endsWith('.test.ts') ? text.replace(SHARED_TEST, '') : text };
        });
}

/* What an app has and a library never reaches: an app's alias, a path out of `src`, or a package of an app. */
const REACHES_OUT = /from ['"](?:@\/|~\/|(?:\.\.\/)+(?:\.\.\/|apps\/|packages\/)|@ruimte\/|@aftermotion\/|@command-center\/)/;

describe('the boundary of the library', () => {
    test('nothing imports from an app or from outside src', () => {
        const reaching = sources()
            .filter(({ text }) => REACHES_OUT.test(text))
            .map(({ path }) => path);

        expect(reaching).toEqual([]);
    });

    test('nothing leaves src through a relative import', () => {
        const escaping = sources().filter(({ path, text }) => {
            const depth = path.split('/').length - 1;

            return [...text.matchAll(/from ['"]((?:\.\.\/)+)/g)].some((match) => match[1]!.length / 3 > depth);
        });

        expect(escaping.map(({ path }) => path)).toEqual([]);
    });

    testNamesNoApp(import.meta.url);
});
