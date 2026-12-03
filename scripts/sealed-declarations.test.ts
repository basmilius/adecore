import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertSealedDeclarations, unsealedDeclarations } from './sealed-declarations.ts';

const directories: string[] = [];

afterEach(() => {
    for (const directory of directories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

test('finds a declaration that hands a caller the types of a sealed library, and passes the rest', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'adecore-sealed-'));
    directories.push(dist);
    mkdirSync(join(dist, 'menu'));
    writeFileSync(
        join(dist, 'Button.d.ts'),
        "import type { ReactNode } from 'react';\nexport declare function Button(props: { children?: ReactNode }): ReactNode;\n"
    );
    writeFileSync(join(dist, 'Button.js'), "import { useRender } from '@base-ui/react/use-render';\n");
    writeFileSync(join(dist, 'menu/parts.d.ts'), 'export declare const MenuGroup: import("@base-ui/react").MenuGroupProps;\n');

    expect(await unsealedDeclarations(dist)).toEqual(['menu/parts.d.ts:1: export declare const MenuGroup: import("@base-ui/react").MenuGroupProps;']);
    await expect(assertSealedDeclarations(dist)).rejects.toThrow('menu/parts.d.ts:1');

    rmSync(join(dist, 'menu'), { recursive: true });
    expect(await unsealedDeclarations(dist)).toEqual([]);
});
