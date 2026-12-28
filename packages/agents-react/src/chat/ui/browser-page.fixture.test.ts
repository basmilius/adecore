/*
 * What the tests that need a real browser share: a page bundled from the sources and opened in a
 * headless Chrome. Named as a test so the package does not ship it; it holds none.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/* Evaluated in the page, waits until what was just changed there is painted. */
export const frame = 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))';

/* A module as the entry of a page imports it: the entry sits in a temporary folder, where no package resolves. */
export function specifier(name: string): string {
    return JSON.stringify(Bun.resolveSync(name, import.meta.dir));
}

interface FixturePage {
    /* Names the temporary folder and a bundle that failed. */
    name: string;
    /* The source of the page's one script, served as `/entry.js`. */
    entry: string;
    html: string;
}

/* Opens the page, hands its browser to `run` and cleans up after it, also when it throws. */
export async function withFixturePage({ name, entry, html }: FixturePage, run: (browser: InstanceType<typeof Bun.WebView>) => Promise<void>): Promise<void> {
    const directory = await mkdtemp(join(tmpdir(), `adecore-${name}-`));
    let view: InstanceType<typeof Bun.WebView> | null = null;
    let server: ReturnType<typeof Bun.serve> | null = null;

    try {
        const path = join(directory, 'entry.tsx');
        await writeFile(path, entry);

        const build = await Bun.build({
            entrypoints: [path],
            target: 'browser',
            conditions: ['source'],
            plugins: [
                {
                    name: 'fixture-react',
                    setup(builder) {
                        builder.onResolve({ filter: /^react(\/.*)?$/ }, (args) => ({ path: Bun.resolveSync(args.path, import.meta.dir) }));
                    }
                }
            ]
        });

        if (!build.success) {
            throw new AggregateError(build.logs, `Could not bundle the ${name} fixture`);
        }

        const script = await build.outputs[0]!.text();

        server = Bun.serve({
            hostname: '127.0.0.1',
            port: 0,
            fetch(request) {
                return new URL(request.url).pathname === '/entry.js'
                    ? new Response(script, { headers: { 'Content-Type': 'text/javascript' } })
                    : new Response(html, { headers: { 'Content-Type': 'text/html' } });
            }
        });

        view = new Bun.WebView({ backend: { type: 'chrome', url: false }, headless: true, dataStore: { directory: join(directory, 'profile') } });
        await view.navigate(`http://127.0.0.1:${server.port}`);
        await view.resize(900, 700);
        await run(view);
    } finally {
        view?.close();
        await server?.stop(true);
        await rm(directory, { recursive: true, force: true });
    }
}
