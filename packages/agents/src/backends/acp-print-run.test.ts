import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processAlive } from '../testing/process-alive.fixture.test.ts';
import type { AcpPrintEnd } from './acp-print-mode.ts';
import { PrintRun } from './acp-print-run.ts';

/* Waits on the processes themselves, which run on the real clock. */
async function until(done: () => boolean): Promise<void> {
    const deadline = Bun.nanoseconds() + 8e9;

    while (!done() && Bun.nanoseconds() < deadline) {
        await Bun.sleep(5);
    }

    expect(done()).toBe(true);
}

// A child that ignores a SIGTERM and says when it does, so no signal can come before that.
const STUBBORN = `trap '' TERM; echo $$ > "$PID_FILE"; while :; do sleep 0.05; done`;

/* A run whose agent leaves such a child behind, with `then` as what the agent itself does after it and `first` as what it does before. */
async function leaving(then: string, work: (run: PrintRun, child: number, ended: Promise<AcpPrintEnd>) => Promise<void>, first = ':'): Promise<void> {
    const folder = mkdtempSync(join(tmpdir(), 'print-run-'));
    const file = join(folder, 'pid');
    let child = 0;

    try {
        let settle!: (end: AcpPrintEnd) => void;
        const ended = new Promise<AcpPrintEnd>((resolve) => (settle = resolve));

        const run = new PrintRun({
            plan: { args: [], line: () => ({}), end: () => ({ stopReason: 'end_turn' }) },
            command: [
                '/bin/sh',
                '-c',
                `${first}; sh -c '${STUBBORN.replaceAll("'", `'\\''`)}' > /dev/null 2>&1 & while [ ! -s "$PID_FILE" ]; do sleep 0.01; done; ${then}`
            ],
            cwd: folder,
            env: { PATH: process.env.PATH ?? '', PID_FILE: file },
            onSession: () => undefined,
            onUpdate: () => undefined,
            onEnd: settle
        });

        await until(() => {
            try {
                child = Number(readFileSync(file, 'utf8'));
            } catch {
                return false;
            }

            return child > 0;
        });

        await work(run, child, ended);
    } finally {
        if (child > 0 && processAlive(child)) {
            process.kill(child, 'SIGKILL');
        }

        rmSync(folder, { recursive: true, force: true });
    }
}

test.concurrent.skipIf(process.platform === 'win32')(
    'a run that is ended takes along what it started, also what ignores the first signal',
    async () => {
        await leaving('sleep 60', async (run, child, ended) => {
            run.cancel();
            expect(await ended).toEqual({ stopReason: 'end_turn' });
            expect(run.cancelled).toBe(true);
            await until(() => !processAlive(child));
        });
    },
    10_000
);

test.concurrent.skipIf(process.platform === 'win32')(
    'an agent that ignores the first signal is ended all the same',
    async () => {
        await leaving(
            'while :; do sleep 0.05; done',
            async (run, child, ended) => {
                run.end();
                await ended;
                await until(() => !processAlive(child));
            },
            `trap '' TERM`
        );
    },
    10_000
);

test.concurrent.skipIf(process.platform === 'win32')(
    'a run that ends by itself leaves nothing behind either',
    async () => {
        await leaving('exit 0', async (_run, child, ended) => {
            expect(await ended).toEqual({ stopReason: 'end_turn' });
            await until(() => !processAlive(child));
        });
    },
    10_000
);
