import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');

export interface PublishedEntry {
    readonly pkg: string;
    /* The subpath it is imported from, `.` for the root. */
    readonly entry: string;
    /* From the repository's root. */
    readonly file: string;
}

export function moduleOf(from: string, specifier: string): string | null {
    const base = resolve(dirname(from), specifier).replace(/\.js$/, '');
    return (
        [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')].find((path) => /\.tsx?$/.test(path) && existsSync(path)) ?? null
    );
}

/* Every TypeScript entry point of every package that is published, a wildcard export expanded to its modules. */
export function publishedEntries(): PublishedEntry[] {
    const entries: PublishedEntry[] = [];
    for (const manifest of globSync('packages/*/package.json', { cwd: ROOT })
        .map((path) => path.replaceAll('\\', '/'))
        .sort()) {
        const json = JSON.parse(readFileSync(join(ROOT, manifest), 'utf8')) as { name: string; private?: boolean; exports?: Record<string, unknown> };
        if (json.private === true) {
            continue;
        }
        const folder = dirname(manifest);
        for (const [entry, target] of Object.entries(json.exports ?? {})) {
            const source = (target as { source?: unknown } | null)?.source;
            if (typeof source !== 'string' || !/\.tsx?$/.test(source)) {
                continue;
            }
            if (!source.includes('*')) {
                entries.push({ pkg: json.name, entry, file: join(folder, source) });
                continue;
            }
            const [before, after] = source.split('*') as [string, string];
            for (const path of globSync(source.replace('*', '**/*'), { cwd: join(ROOT, folder) })
                .map((path) => path.replaceAll('\\', '/'))
                .sort()) {
                if (!/\.test\.tsx?$/.test(path)) {
                    const module = relative(before, path).slice(0, -after.length);
                    entries.push({ pkg: json.name, entry: entry.replace('*', module), file: join(folder, path) });
                }
            }
        }
    }
    return entries;
}

export function absolute(file: string): string {
    return join(ROOT, file);
}
