import { Glob } from 'bun';
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));

// This file is left out: its samples below name modules on purpose.
function sources(): { path: string; text: string }[] {
    return [...new Glob('**/*.ts').scanSync(HERE)]
        .map((path) => path.replaceAll('\\', '/'))
        .filter((path) => path !== 'boundary.test.ts')
        .map((path) => ({ path, text: readFileSync(join(HERE, path), 'utf8') }));
}

function isTest(path: string): boolean {
    return path.endsWith('.test.ts');
}

/* Every module a file names: an import or export from it, an import for its effect, a dynamic import and a require, in either quote. */
function modulesOf(text: string): string[] {
    return [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)(['"])([^'"]+)\1/gm)].map((match) => match[2]!);
}

/* The contract test every package shares, the one import a test takes from outside its package. */
function isPublicApiTest(path: string, specifier: string): boolean {
    return path === 'exports.test.ts' && specifier === '../../../scripts/public-api.ts';
}

function reachesOut(path: string, specifier: string): boolean {
    if (isPublicApiTest(path, specifier)) {
        return false;
    }

    return (
        specifier.startsWith('@/') ||
        specifier.startsWith('@ruimte/') ||
        (specifier.startsWith('.') && relative(HERE, resolve(dirname(join(HERE, path)), specifier)).startsWith('..'))
    );
}

function namesMcp(path: string, specifier: string): boolean {
    return (
        specifier.startsWith('@modelcontextprotocol/') ||
        (specifier.startsWith('.') && resolve(dirname(join(HERE, path)), specifier).startsWith(join(HERE, 'mcp/')))
    );
}

function usesBun(text: string): boolean {
    return /\bBun\./.test(text) || modulesOf(text).some((specifier) => specifier === 'bun' || specifier.startsWith('bun:'));
}

describe('the boundary of @adecore/agents', () => {
    test('nothing imports from an app or from contracts beyond the chat host', () => {
        const reaching = sources()
            .filter(({ path, text }) => modulesOf(text).some((specifier) => reachesOut(path, specifier)))
            .map(({ path }) => path);

        expect(reaching).toEqual([]);
    });

    // The package runs in Electron's Node as well; a test may still lean on Bun.
    test('nothing outside a test uses a Bun API', () => {
        const bunned = sources()
            .filter(({ path, text }) => !isTest(path) && usesBun(text))
            .map(({ path }) => path);

        expect(bunned).toEqual([]);
    });

    // The fakes run a whole CLI in memory; a host that reached them would ship them.
    test('nothing outside a test imports from testing', () => {
        const reaching = sources()
            .filter(
                ({ path, text }) =>
                    !isTest(path) &&
                    !path.startsWith('testing/') &&
                    modulesOf(text).some(
                        (specifier) => specifier.startsWith('.') && resolve(dirname(join(HERE, path)), specifier).startsWith(join(HERE, 'testing'))
                    )
            )
            .map(({ path }) => path);

        expect(reaching).toEqual([]);
    });

    // The MCP server is an optional peer, so every other entry has to load without it.
    test('only the mcp entry needs the MCP server', () => {
        const serving = sources()
            .filter(({ path, text }) => !isTest(path) && !path.startsWith('mcp/') && modulesOf(text).some((specifier) => namesMcp(path, specifier)))
            .map(({ path }) => path);

        expect(serving).toEqual([]);
    });

    test('the checks see every way a file names a module', () => {
        expect(modulesOf(`import type { A } from "@ruimte/contracts";\nimport './side-effect.ts';\nexport { B } from '../../apps/x';`)).toEqual([
            '@ruimte/contracts',
            './side-effect.ts',
            '../../apps/x'
        ]);
        expect(modulesOf(`const db = await import('bun:sqlite');\nconst fs = require("node:fs");`)).toEqual(['bun:sqlite', 'node:fs']);
        expect(reachesOut('chat/chat-core.ts', '../../../apps/server/src/x.ts')).toBe(true);
        expect(reachesOut('chat/chat-core.ts', '../events.ts')).toBe(false);
        expect(usesBun(`import { Database } from "bun:sqlite";`)).toBe(true);
        expect(usesBun(`const { serve } = await import('bun');`)).toBe(true);
        expect(usesBun(`import { readFile } from 'node:fs/promises';`)).toBe(false);
    });
});
