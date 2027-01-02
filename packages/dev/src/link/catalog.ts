import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { adecoreEntries, CATALOG_REFERENCE, catalogOf, EXACT_VERSION, packagesIn, readPackage, slashedRelative, type Manifest } from './packages.ts';

const DEPENDENCY_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;

/*
 * What stops a package from taking its ADE CORE version from the root catalog: a pin of its own, a
 * name the catalog lacks, or a catalog entry that is no exact version.
 */
export function catalogProblems(root: string): string[] {
    const packages = packagesIn(root);
    const catalog = catalogOf(packages[0].manifest);
    const problems = adecoreEntries(catalog)
        .filter(([, version]) => !EXACT_VERSION.test(version))
        .map(([name, version]) => `package.json: the catalog entry ${name} is "${version}", not an exact version`);

    for (const pkg of packages) {
        const file = slashedRelative(root, join(pkg.folder, 'package.json'));

        for (const section of DEPENDENCY_SECTIONS) {
            for (const [name, version] of adecoreEntries(pkg.manifest[section])) {
                if (version !== CATALOG_REFERENCE) {
                    problems.push(`${file}: ${name} in ${section} is "${version}", not "${CATALOG_REFERENCE}"`);
                } else if (!(name in catalog)) {
                    problems.push(`${file}: ${name} in ${section} is missing from the catalog in package.json`);
                }
            }
        }
    }

    return problems;
}

export function missingCopies(root: string, copies: readonly string[]): string[] {
    return copies.filter((copy) => !existsSync(join(root, copy))).map((copy) => `${copy}: this copy of the catalog does not exist`);
}

/* Where another manifest's copy of the catalog says something else than the root's. */
export function catalogCopyProblems(root: string, copies: readonly string[]): string[] {
    const expected = catalogOf(readPackage(root).manifest);

    const missing = missingCopies(root, copies);

    if (missing.length > 0) {
        return missing;
    }

    return copies.flatMap((copy) => {
        const actual = catalogOf(JSON.parse(readFileSync(join(root, copy), 'utf8')) as Manifest);

        return [...new Set([...Object.keys(expected), ...Object.keys(actual)])]
            .sort()
            .filter((name) => expected[name] !== actual[name])
            .map((name) => `${copy}: ${name} is ${actual[name] ?? 'missing'}, the root catalog has ${expected[name] ?? 'no entry'}`);
    });
}

/* Rewrites the text rather than serializing the parsed manifest, so the file keeps its own layout. */
export function bumpCatalog(text: string, version: string, file = 'package.json'): { text: string; names: string[] } {
    const manifest = JSON.parse(text) as Manifest;
    const entries = adecoreEntries(catalogOf(manifest));

    for (const [name, pinned] of entries) {
        if (!EXACT_VERSION.test(pinned)) {
            throw new Error(`${file}: the catalog entry ${name} is "${pinned}", not an exact version. No manifest was changed.`);
        }
    }

    const names = entries.map(([name]) => name);
    const expected = structuredClone(manifest);
    const catalog = catalogOf(expected);
    let next = text;

    for (const name of names) {
        catalog[name] = version;

        const key = name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

        // The root's own dependencies name the same packages as `catalog:`, which must stay.
        next = next.replace(new RegExp(`("${key}"\\s*:\\s*")(?!catalog:)[^"]*(")`, 'g'), `$1${version}$2`);
    }

    if (!isDeepStrictEqual(JSON.parse(next), expected)) {
        throw new Error(`${file}: the ADE CORE catalog could not be rewritten without touching other fields. No manifest was changed.`);
    }

    return { text: next, names };
}

export function lockedOffVersion(lock: string, version: string): string[] {
    const locked = lockedEntries(lock)
        .filter((entry) => entry.version !== version)
        .map((entry) => `${entry.name}@${entry.version}`);

    return [...new Set(locked)].sort();
}

/* Every ADE CORE package the lockfile installs, the ones the catalog names and the ones they pull in. */
export function lockedPackages(lock: string): string[] {
    return [...new Set(lockedEntries(lock).map((entry) => entry.name))].sort();
}

function lockedEntries(lock: string): { name: string; version: string }[] {
    return [...lock.matchAll(/"(@adecore\/[\w.-]+)@([^"]+)"/g)].map(([, name, version]) => ({ name, version }));
}
