import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { clientManifest, imageManifest, rootManifest, serverManifest } from '../testing/catalog-manifests.ts';
import { temporaryFolder, write } from '../testing/link-fixture.ts';
import { bumpCatalog, catalogCopyProblems, catalogProblems, lockedOffVersion, lockedPackages } from './catalog.ts';

describe('the catalog', () => {
    test('rewrites every ADE CORE entry and keeps the rest of the file as it was', () => {
        const manifest = rootManifest.replace('"@adecore/agents": "0.23.1"', '"@adecore/agents": "0.23.1",\n            "react": "^19.3.0"');
        const { text, names } = bumpCatalog(manifest, '0.24.0');

        expect(names).toEqual(['@adecore/ui', '@adecore/terminal', '@adecore/agents']);
        expect(text).toBe(manifest.replaceAll('"0.23.1"', '"0.24.0"'));
    });

    test('refuses an entry that is not an exact version', () => {
        expect(() => bumpCatalog(rootManifest.replace('"@adecore/ui": "0.23.1"', '"@adecore/ui": "^0.23.1"'), '0.24.0', 'package.json')).toThrow(
            'package.json: the catalog entry @adecore/ui is "^0.23.1", not an exact version.'
        );
    });

    test('leaves a dependency of the root on the catalog alone, and takes a prerelease', () => {
        const manifest = rootManifest.replace('"name": "example",', '"name": "example",\n    "devDependencies": { "@adecore/ui": "catalog:" },');

        expect(bumpCatalog(manifest, '0.25.0-next.1').text).toBe(manifest.replaceAll('"0.23.1"', '"0.25.0-next.1"'));
    });

    test('refuses when the same name appears outside the catalog', () => {
        const manifest = rootManifest.replace('"name": "example",', '"name": "example",\n    "overrides": { "@adecore/ui": "0.23.1" },');

        expect(() => bumpCatalog(manifest, '0.24.0')).toThrow('could not be rewritten without touching other fields');
    });

    test('names the locked ADE CORE packages on another version', () => {
        const lock = [
            '"@adecore/ui": ["@adecore/ui@0.24.0", "", {}, "sha512-a"],',
            '"@adecore/agents": ["@adecore/agents@0.24.0", "", { "dependencies": { "@adecore/plan": "0.23.1" } }, "sha512-b"],',
            '"@adecore/plan": ["@adecore/plan@0.23.1", "", {}, "sha512-c"],'
        ].join('\n');

        expect(lockedOffVersion(lock, '0.24.0')).toEqual(['@adecore/plan@0.23.1']);
    });

    test('names every locked ADE CORE package once, also one no catalog names', () => {
        const lock = [
            '"@adecore/editor": ["@adecore/editor@0.24.0", "", { "dependencies": { "@adecore/editor-core": "0.24.0" } }, "sha512-a"],',
            '"@adecore/editor-core": ["@adecore/editor-core@0.24.0", "", {}, "sha512-b"],',
            '"@adecore/editor/@adecore/editor-core": ["@adecore/editor-core@0.23.1", "", {}, "sha512-c"],'
        ].join('\n');

        expect(lockedPackages(lock)).toEqual(['@adecore/editor', '@adecore/editor-core']);
    });
});

describe('catalogProblems', () => {
    let root: string;

    beforeEach(() => {
        root = temporaryFolder();
        write(join(root, 'package.json'), rootManifest);
        write(join(root, 'apps/client/package.json'), clientManifest);
        write(join(root, 'apps/server/package.json'), serverManifest);
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    test('names a workspace that pins an ADE CORE package itself, in any section', () => {
        write(join(root, 'apps/client/package.json'), clientManifest.replace('"@adecore/ui": "catalog:"', '"@adecore/ui": "0.23.1"'));
        write(
            join(root, 'apps/server/package.json'),
            serverManifest.replace(
                '"zod"',
                '"@adecore/terminal": "^0.23.1"\n    },\n    "peerDependencies": {\n        "@adecore/ui": "workspace:*",\n        "zod"'
            )
        );

        expect(catalogProblems(root)).toEqual([
            'apps/client/package.json: @adecore/ui in dependencies is "0.23.1", not "catalog:"',
            'apps/server/package.json: @adecore/terminal in dependencies is "^0.23.1", not "catalog:"',
            'apps/server/package.json: @adecore/ui in peerDependencies is "workspace:*", not "catalog:"'
        ]);
    });

    test('names a package the catalog lacks', () => {
        write(join(root, 'apps/server/package.json'), serverManifest.replace('"zod"', '"@adecore/plan": "catalog:",\n        "zod"'));

        expect(catalogProblems(root)).toEqual(['apps/server/package.json: @adecore/plan in dependencies is missing from the catalog in package.json']);
    });

    test('names a catalog entry that is not an exact version', () => {
        write(join(root, 'package.json'), rootManifest.replace('"@adecore/ui": "0.23.1"', '"@adecore/ui": "latest"'));

        expect(catalogProblems(root)).toEqual(['package.json: the catalog entry @adecore/ui is "latest", not an exact version']);
    });
});

describe('catalogCopyProblems', () => {
    let root: string;

    beforeEach(() => {
        root = temporaryFolder();
        write(join(root, 'package.json'), rootManifest);
        write(join(root, 'apps/server/image/package.json'), imageManifest);
    });

    afterEach(() => {
        rmSync(root, { recursive: true, force: true });
    });

    test('names a copy that does not exist, so a wrong path never passes', () => {
        expect(catalogCopyProblems(root, ['apps/server/other.json'])).toEqual(['apps/server/other.json: this copy of the catalog does not exist']);
    });

    test('names a version, a missing entry and an extra entry', () => {
        write(
            join(root, 'apps/server/image/package.json'),
            imageManifest.replace('"@adecore/ui": "0.23.1"', '"@adecore/ui": "0.23.0"').replace('"@adecore/terminal": "0.23.1",', '"@adecore/plan": "0.23.1",')
        );

        expect(catalogCopyProblems(root, ['apps/server/image/package.json'])).toEqual([
            'apps/server/image/package.json: @adecore/plan is 0.23.1, the root catalog has no entry',
            'apps/server/image/package.json: @adecore/terminal is missing, the root catalog has 0.23.1',
            'apps/server/image/package.json: @adecore/ui is 0.23.0, the root catalog has 0.23.1'
        ]);
    });
});
