import { expect, test } from 'bun:test';
import type { SpawnChatProcess } from '../chat-process.ts';
import { flush } from '../chat/chat-session.fixture.test.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { ManualClock } from '../testing/manual-clock.ts';
import { codexThreads } from './codex-threads.ts';
import { DEFAULT_CODEX_CLIENT } from './codex-transport.ts';

/* One question to an app-server whose group empties when `alive` says so, or that stays after its input closed, with how the process was ended. */
async function ask(alive: (() => boolean) | 'stuck'): Promise<{ clock: ManualClock; ended: string[] }> {
    const clock = new ManualClock();

    const fake = inProcess((io) => ({
        onLine: (line) => {
            const { id } = JSON.parse(line) as { id?: number };

            if (id !== undefined) {
                io.out({ id, result: {} });
            }
        }
    }));

    const ended: string[] = [];

    const spawn: SpawnChatProcess = (options) => {
        const child = fake.spawn(options);

        return {
            ...child,
            stdin: {
                ...child.stdin,
                end: () => {
                    ended.push('end');

                    return alive === 'stuck' ? undefined : child.stdin.end();
                }
            },
            kill: (signal) => {
                ended.push(signal);
                child.kill(signal);
            }
        };
    };

    await codexThreads(DEFAULT_CODEX_CLIENT, alive === 'stuck' ? { clock } : { clock, groupAlive: alive }).listItems(
        { command: ['codex', 'app-server'], cwd: '/tmp', env: {}, spawn },
        { threadId: 'thread-1', limit: 10, sortDirection: 'desc' }
    );

    return { clock, ended };
}

async function pass(clock: ManualClock, ms: number): Promise<void> {
    for (let spent = 0; spent < ms; spent += 250) {
        clock.advance(250);
        await flush();
    }
}

test('an app-server that answered its question gets no signal while its group empties within the bound', async () => {
    let running = true;
    const { clock, ended } = await ask(() => running);
    await pass(clock, 5_000);
    running = false;
    await pass(clock, 10_000);

    expect(ended).toEqual(['end']);
});

test('an app-server whose group still runs past the bound is signaled', async () => {
    const { clock, ended } = await ask(() => true);
    await pass(clock, 9_750);
    expect(ended).toEqual(['end']);

    await pass(clock, 250);
    expect(ended).toEqual(['end', 'SIGTERM']);
});

test('an app-server that stays after its input closed is signaled past the bound, also where no group can be asked', async () => {
    const { clock, ended } = await ask('stuck');
    await pass(clock, 10_000);

    expect(ended).toEqual(['end', 'SIGTERM']);
});
