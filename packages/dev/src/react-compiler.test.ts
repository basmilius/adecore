import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { discoverPackages } from '../../../scripts/workspaces.ts';
import { REACT_PACKAGE_SOURCES, REACT_PACKAGES } from './react-compiler.ts';

test('lists every package whose build runs the React Compiler', () => {
    const compiled = discoverPackages()
        .filter(({ directory }) => {
            const build = join(directory, 'scripts/build.ts');

            return existsSync(build) && /\breactCompiler:/.test(readFileSync(build, 'utf8'));
        })
        .map(({ manifest }) => manifest.name);

    expect(REACT_PACKAGES.toSorted()).toEqual(compiled.sort());
});

test.each([
    ['/app/node_modules/@adecore/ui/src/button/Button.tsx', true],
    ['/app/node_modules/.bun/@adecore+ui@1.0.0/node_modules/@adecore/ui/src/menu/index.ts', true],
    ['/work/adecore/packages/agents-react/src/chat/Thread.tsx', true],
    ['/work/adecore-next/packages/charts/src/Chart.tsx', true],
    ['C:\\work\\adecore\\packages\\terminal\\src\\TerminalView.tsx', true],
    ['/app/node_modules/@adecore/ui/src/button/Button.tsx?v=1a2b', true],
    ['/app/node_modules/@adecore/ui/dist/button/Button.js', false],
    ['/app/node_modules/@adecore/ui/src/theme.css', false],
    ['/app/node_modules/@adecore/database/src/client/View.tsx', false],
    ['/app/packages/ui/src/Button.tsx', false]
])('REACT_PACKAGE_SOURCES on %s is %p', (path, expected) => {
    expect(REACT_PACKAGE_SOURCES.test(path)).toBe(expected);
});
