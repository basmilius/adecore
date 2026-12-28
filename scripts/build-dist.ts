import { $ } from 'bun';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';

export interface BuildDistOptions {
    /* The package name to report the React Compiler under; a package without components leaves it out. */
    reactCompiler?: string;
}

/* Copies every file of `src` that is not TypeScript (CSS, JSON, fonts) next to its compiled sibling in `dist`. */
async function assets(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);

        if (entry.isDirectory() && entry.name === '__snapshots__') {
            continue;
        }

        if (entry.isDirectory()) {
            await assets(path);
        } else if (!/\.tsx?$/.test(path)) {
            const target = path.replace(/^src[\\/]/, 'dist/');
            await mkdir(dirname(target), { recursive: true });
            await copyFile(path, target);
        }
    }
}

async function moduleTarget(path: string, specifier: string): Promise<string> {
    // With JSX preserved, tsc points explicit .tsx imports at .jsx. Oxc emits those modules as .js.
    if (specifier.startsWith('.') && specifier.endsWith('.jsx')) {
        return specifier.slice(0, -1);
    }

    if (!specifier.startsWith('.') || extname(specifier)) {
        return specifier;
    }

    const base = resolve(dirname(path), specifier);

    for (const suffix of ['.js', '/index.js']) {
        if (
            await stat(base + suffix).then(
                (entry) => entry.isFile(),
                () => false
            )
        ) {
            return specifier + suffix;
        }
    }

    throw new Error(`Missing relative module ${specifier} in ${path}`);
}

async function nodeImports(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);

        if (entry.isDirectory()) {
            await nodeImports(path);
        } else if (path.endsWith('.js') || path.endsWith('.d.ts')) {
            const source = await readFile(path, 'utf8');
            const pattern = /((?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)(['"]))([^'"]+)(\2)/gm;
            let output = '';
            let cursor = 0;

            for (const match of source.matchAll(pattern)) {
                output += source.slice(cursor, match.index) + match[1] + (await moduleTarget(path, match[3])) + match[4];
                cursor = match.index + match[0].length;
            }

            await writeFile(path, output + source.slice(cursor));
        }
    }
}

/*
 * Builds the package in the current folder: `tsc` into `dist`, the React Compiler over it when asked,
 * the assets of `src` beside it. The compiler is imported late so a package without components does
 * not load the native binding.
 */
export async function buildDist(options: BuildDistOptions = {}): Promise<void> {
    await rm('dist', { recursive: true, force: true });
    await $`tsc -p tsconfig.build.json`;

    if (options.reactCompiler !== undefined) {
        const { compileReactDist, describeReactCompilerReport } = await import('./react-compiler.ts');
        console.log(describeReactCompilerReport(options.reactCompiler, await compileReactDist('dist')));
    }

    await assets('src');
    // TypeScript rewrites explicit .ts imports; Node also needs extensions on the older extensionless imports.
    await nodeImports('dist');
}
