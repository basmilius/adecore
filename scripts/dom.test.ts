import { Glob } from 'bun';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/*
 * Base UI and React DOM read `document` once, as they load, so a DOM has to stand before the first
 * import, and the rest of the suite must never see one (the boundary and import-time tests). Every
 * `*.dom.test.ts(x)` file is therefore left out of the default run (`bunfig.toml`) and runs here in
 * shared workers with the DOM preload (`dom.bunfig.toml`), except files that call `mock.module`, which
 * run isolated so persistent module mocks cannot leak across tests. To run one by hand:
 * `bun --config=dom.bunfig.toml test <file>`.
 */
const files = ['packages/*/src/**/*.dom.test.{ts,tsx}', 'docs/**/*.dom.test.{ts,tsx}']
    .flatMap((pattern) => [...new Glob(pattern).scanSync(ROOT)])
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => !path.includes('node_modules/'))
    .sort();

const isolatedFiles: string[] = [];
const sharedFiles: string[] = [];
for (const file of files) {
    if (/\bmock\.module\s*\(/.test(readFileSync(join(ROOT, file), 'utf8'))) {
        isolatedFiles.push(file);
    } else {
        sharedFiles.push(file);
    }
}

const workers = Math.min(4, Math.max(2, availableParallelism()));

async function runBatch(label: string, flags: readonly string[], batch: readonly string[]): Promise<void> {
    if (batch.length === 0) {
        return;
    }
    const child = Bun.spawn([process.execPath, '--config=dom.bunfig.toml', 'test', ...flags, '--only-failures', ...batch.map((file) => `./${file}`)], {
        cwd: ROOT,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe'
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const clean = Bun.stripANSI(`${stderr}\n${stdout}`);
    if (code !== 0) {
        const failed = clean.match(/^\(fail\).*$/gm)?.join('\n');
        const head = failed ? `Failed tests:\n${failed}\n\n` : '';
        throw new Error(`DOM tests (${label}) failed:\n${head}${clean.slice(-20_000)}`);
    }
    // A test that still skips here saw no DOM: the preload came too late.
    expect(clean).not.toMatch(/^\s*[1-9]\d* skip$/m);
}

test('finds the DOM tests', () => {
    expect(files.length).toBeGreaterThan(0);
});

test('all DOM tests pass', async () => {
    await runBatch('shared', [`--parallel=${workers}`, '--no-isolate'], sharedFiles);
    await runBatch('isolated', ['--isolate'], isolatedFiles);
}, 180_000);
