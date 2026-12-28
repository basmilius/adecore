import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { readBytes } from './file-bytes.ts';

let dir: string;
let healthy: string;
let corrupt: string;

beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'adecore-file-bytes-'));
    healthy = join(dir, 'healthy.jsonl.zst');
    corrupt = join(dir, 'corrupt.jsonl.zst');

    // Random bytes stay this large compressed, so the file is far from read when the decompressor stops.
    const compressed = zstdCompressSync(randomBytes(9_000_000));
    await writeFile(healthy, compressed);
    await writeFile(corrupt, compressed.fill(0xff, 4, 4_000));
});

afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
});

/* Runs `read` and waits until a file handle closes. */
async function untilClosed(read: () => Promise<void>): Promise<void> {
    const probe = await open(healthy, 'r');
    const prototype = Object.getPrototypeOf(probe) as typeof probe;
    await probe.close();

    const original = prototype.close;
    const { promise: closed, resolve } = Promise.withResolvers<void>();

    const close = spyOn(prototype, 'close').mockImplementation(async function (this: typeof probe) {
        await original.call(this);
        resolve();
    });

    try {
        await read();
        await closed;
    } finally {
        close.mockRestore();
    }
}

test('closes a compressed file that turns out corrupt', async () => {
    await untilClosed(async () => {
        const chunks = Array.fromAsync(readBytes(corrupt, 0, true));
        await expect(chunks).rejects.toThrow();
    });
});

test('closes a compressed file the reader stops halfway', async () => {
    await untilClosed(async () => {
        for await (const chunk of readBytes(healthy, 0, true)) {
            expect(chunk.length).toBeGreaterThan(0);

            break;
        }
    });
});
