import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { transform } from 'oxc-transform-react';

export interface ReactCompilerReport {
    compiled: number;
    /* Functions it left as written, with why; such a function still works, it only draws again as before. */
    skipped: { file: string; reason: string }[];
}

export async function compileReactSource(code: string, path: string, report?: ReactCompilerReport): Promise<string> {
    const enabled = compilable(code, path.endsWith('x'));

    // Bun can run untouched TypeScript. The distribution still needs JSX lowered on opt-out.
    if (!enabled && !report) {
        return code;
    }

    const result = await transform(path, code, {
        reactCompiler: enabled ? { target: '19', panicThreshold: 'none', reportCompilationOutcomes: report !== undefined } : false
    });

    if (result.fatal) {
        throw new Error(`${path}: ${result.errors.map((error) => error.message).join('\n')}`);
    }

    if (report) {
        for (const outcome of result.compilationOutcomes ?? []) {
            if (outcome.kind === 'compiled') {
                report.compiled += 1;
            } else if (outcome.kind === 'bailout' || outcome.kind === 'skipped') {
                report.skipped.push({ file: path, reason: outcome.reason ?? outcome.kind });
            }
        }
    }

    return result.code;
}

/*
 * Whether the compiler has anything to do in a module: it only takes components, which a module
 * without JSX has none of, and hooks. One that opts out as a whole would only be checked, and every
 * function in it counted as left out.
 */
function compilable(code: string, jsx: boolean): boolean {
    return !/^\s*['"]use no memo['"]/.test(code) && (jsx || /\buse[A-Z0-9]/.test(code));
}

async function* scripts(directory: string): AsyncGenerator<string> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) {
            yield* scripts(path);
        } else if (/\.jsx?$/.test(entry.name)) {
            yield path;
        }
    }
}

/*
 * Runs the React Compiler over the JavaScript tsc wrote into `directory` with `jsx: preserve`, then
 * turns the JSX into `react/jsx-runtime` calls, so every `.jsx` becomes the `.js` the exports name.
 */
export async function compileReactDist(directory: string): Promise<ReactCompilerReport> {
    const report: ReactCompilerReport = { compiled: 0, skipped: [] };
    for await (const path of scripts(directory)) {
        const code = await compileReactSource(await readFile(path, 'utf8'), path, report);
        await writeFile(path.replace(/\.jsx$/, '.js'), code);

        if (path.endsWith('.jsx')) {
            await rm(path);
        }
    }
    return report;
}

/* For a build log: how much the compiler took, and each function it left as written, by module and why. */
export function describeReactCompilerReport(name: string, report: ReactCompilerReport): string {
    const head = `${name}: the React Compiler memoized ${report.compiled} components and hooks, and left ${report.skipped.length} as written`;
    return [head, ...report.skipped.map(({ file, reason }) => `  ${file}: ${reason.split('. ')[0]}`)].join('\n');
}
