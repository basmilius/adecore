import { afterAll } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseClient } from '../client/index.ts';
import type { DatabaseClient } from '../client/types.ts';
import { createDatabaseHost, helperPath, spawnHelper } from '../host/index.ts';
import { PROTOCOL_VERSION } from '../protocol/index.ts';

/* A build from before the protocol last changed would fail every test on the handshake, so it counts as a missing one. */
function speaksProtocol(helper: string): boolean {
    try {
        const output = Bun.spawnSync([helper], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: 5000 }).stdout.toString();

        return (JSON.parse(output.split('\n')[0] ?? '') as { protocol?: unknown }).protocol === PROTOCOL_VERSION;
    } catch {
        return false;
    }
}

export interface HelperFixture {
    /* False in a checkout without a current build of the helper, where the suite skips its tests. */
    readonly available: boolean;

    readonly client: DatabaseClient;

    /* For the SQLite files of the suite. */
    readonly folder: string;
}

/* A client on the real helper for an integration suite, closed when the suite ends. Internal, not exported from the testing entry. */
export function helperFixture(): HelperFixture {
    const helper = helperPath();
    const available = helper !== null && speaksProtocol(helper);

    if (process.env.ADECORE_REQUIRE_DATABASE_HELPER === '1' && !available) {
        throw new Error('The database integration suites require a release helper with the current protocol.');
    }

    const folder = mkdtempSync(join(tmpdir(), 'adecore-database-'));
    const host = createDatabaseHost({ start: () => spawnHelper(helper!) });
    const client = createDatabaseClient((request) => host.handle(request, 'test'));

    afterAll(async () => {
        await client.dispose();
        await host.dispose();
        rmSync(folder, { recursive: true, force: true });
    });

    return { available, client, folder };
}
