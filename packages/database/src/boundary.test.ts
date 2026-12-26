import { Glob } from 'bun';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testNamesNoApp } from '../../../scripts/app-names.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));

interface Source {
    readonly path: string;
    readonly text: string;
}

function sources(): Source[] {
    return [...new Glob('**/*.{ts,tsx}').scanSync(HERE)]
        .map((path) => path.replaceAll('\\', '/'))
        .map((path) => ({ path, text: readFileSync(join(HERE, path), 'utf8') }));
}

function isCode({ path }: Source): boolean {
    return /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path);
}

function inside(folder: string) {
    return (source: Source): boolean => source.path.startsWith(`${folder}/`);
}

/* The module of every import, export-from and dynamic import in a file. */
function specifiers(text: string): string[] {
    return [...text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1]!);
}

function importing(folder: string, forbidden: RegExp): string[] {
    return sources()
        .filter((source) => isCode(source) && inside(folder)(source))
        .filter((source) => specifiers(source.text).some((specifier) => forbidden.test(specifier)))
        .map(({ path }) => path);
}

describe('the boundary of the package', () => {
    testNamesNoApp(import.meta.url);

    test('the protocol imports only from itself', () => {
        const leaving = sources()
            .filter((source) => isCode(source) && inside('protocol')(source))
            .filter(({ path, text }) =>
                specifiers(text).some(
                    (specifier) => !specifier.startsWith('.') || !posix.normalize(posix.join(posix.dirname(path), specifier)).startsWith('protocol/')
                )
            )
            .map(({ path }) => path);

        expect(leaving).toEqual([]);
    });

    test('the protocol and the client run in a page: nothing from node, bun or react', () => {
        const forbidden = /^(?:node:|bun(?::|$)|react(?:-dom)?(?:\/|$))/;
        expect(importing('protocol', forbidden)).toEqual([]);
        expect(importing('client', forbidden)).toEqual([]);
    });

    test('the host runs in a backend: nothing from react', () => {
        expect(importing('host', /^react(?:-dom)?(?:\/|$)/)).toEqual([]);
    });
});
