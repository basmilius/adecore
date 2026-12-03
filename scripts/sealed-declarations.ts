import { Glob } from 'bun';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/*
 * The libraries a package uses inside but keeps out of its public API, so it can swap one for another without
 * its callers changing. A declaration that names one hands a caller its types.
 */
const SEALED = ['@base-ui/', '@ui-sdk/'];

/* Every declaration file under `dist` that names a sealed library, with the first line that does. */
export async function unsealedDeclarations(dist: string): Promise<string[]> {
    const found: string[] = [];

    for await (const file of new Glob('**/*.d.ts').scan({ cwd: dist })) {
        const lines = (await readFile(join(dist, file), 'utf8')).split('\n');
        const line = lines.findIndex((text) => SEALED.some((library) => text.includes(library)));

        if (line !== -1) {
            found.push(`${file}:${line + 1}: ${lines[line]!.trim()}`);
        }
    }

    return found.sort();
}

/* Fails the build of a package whose declarations name a sealed library. */
export async function assertSealedDeclarations(dist: string): Promise<void> {
    const found = await unsealedDeclarations(dist);

    if (found.length > 0) {
        throw new Error(`These declarations hand a caller the types of a library the package keeps to itself:\n${found.join('\n')}`);
    }
}
