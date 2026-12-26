import { Glob } from 'bun';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testNamesNoApp } from '../../../scripts/app-names.ts';

const HERE = fileURLToPath(new URL('.', import.meta.url));

function sources(): { path: string; text: string }[] {
    return [...new Glob('**/*.ts').scanSync(HERE)]
        .map((path) => path.replaceAll('\\', '/'))
        .map((path) => ({ path, text: readFileSync(join(HERE, path), 'utf8') }));
}

describe('the boundary of the package', () => {
    test('the bridge never imports Electron, so a preload and a page can read it', () => {
        const importing = sources().filter(({ path, text }) => path.startsWith('bridge/') && /from ['"]electron/.test(text));
        expect(importing.map(({ path }) => path)).toEqual([]);
    });

    testNamesNoApp(import.meta.url);
});
