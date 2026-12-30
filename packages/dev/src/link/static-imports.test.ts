import { Glob } from 'bun';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test('the link command loads everything before it starts, since its own install may replace the package under it', () => {
    const src = fileURLToPath(new URL('..', import.meta.url));
    const files = ['link.ts', ...new Glob('link/*.ts').scanSync(src)].filter((path) => !path.endsWith('.test.ts'));

    expect(files.filter((path) => /\b(?:import|require)\s*\(/.test(readFileSync(join(src, path), 'utf8')))).toEqual([]);
});
