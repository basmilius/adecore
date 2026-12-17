import { Glob } from 'bun';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, '..');

/* The contract test every package shares, the one import a test takes from outside its package. */
const PUBLIC_API_TEST = { path: 'exports.test.ts', specifier: '../../../scripts/public-api.ts' };

function sources(): { path: string; text: string }[] {
    return [...new Glob('**/*.{ts,tsx,css,json}').scanSync(HERE)]
        .map((path) => path.replaceAll('\\', '/'))
        .map((path) => {
            const text = readFileSync(join(HERE, path), 'utf8');

            return { path, text: path === PUBLIC_API_TEST.path ? text.replace(`from '${PUBLIC_API_TEST.specifier}'`, '') : text };
        });
}

/* What an app has and a library never reaches: an app's alias, a path out of `src`, or a package of an app. */
const REACHES_OUT = /from ['"](?:@\/|~\/|(?:\.\.\/)+(?:\.\.\/|apps\/|packages\/)|@ruimte\/|@aftermotion\/|@command-center\/)/;

/* The documents a person reads to use the library; the notes for agents may name the apps. */
const PUBLIC_DOCS = ['README.md'];

describe('the boundary of the library', () => {
    test('nothing imports from an app or from outside src', () => {
        const reaching = sources()
            .filter(({ path, text }) => /\.tsx?$/.test(path) && REACHES_OUT.test(text))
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

    test('the code and the public docs never name an app that uses the library', () => {
        const naming = [...sources(), ...PUBLIC_DOCS.map((path) => ({ path, text: readFileSync(join(ROOT, path), 'utf8') }))]
            .filter(({ text }) => /ruimte|aftermotion|solvidi|command[ -]center/i.test(text))
            .map(({ path }) => path);

        expect(naming.filter((path) => path !== 'boundary.test.ts')).toEqual([]);
    });
});
