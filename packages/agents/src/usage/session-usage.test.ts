import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assistant, codexSession } from './transcripts.fixture.test.ts';
import { UsageService } from './usage-service.ts';

const made: string[] = [];
const services: UsageService[] = [];
const DAY_S = 24 * 60 * 60;

afterEach(async () => {
    for (const service of services.splice(0)) {
        service.stop();
    }

    await Promise.all(made.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function workspace(files: Readonly<Record<string, string>>): Promise<{ claude: string; codex: string; start(): UsageService }> {
    const base = await mkdtemp(join(tmpdir(), 'session-usage-'));
    made.push(base);
    const claude = join(base, 'claude');
    const codex = join(base, 'codex');
    await Promise.all([claude, codex].map((folder) => mkdir(folder)));

    for (const [path, text] of Object.entries(files)) {
        await mkdir(join(base, path, '..'), { recursive: true });
        await writeFile(join(base, path), text);
    }

    return {
        claude,
        codex,
        start: () => {
            const service = new UsageService({
                home: join(base, 'home'),
                allowPriceFetch: false,
                roots: [
                    { provider: 'claude', path: claude },
                    { provider: 'codex', path: codex }
                ],
                knownProjects: async () => []
            });

            services.push(service);

            return service;
        }
    };
}

/* A Codex transcript whose header says more about where the thread came from. */
function codexThread(threadId: string, header: Record<string, unknown>, input: number): string {
    const [first, ...rest] = codexSession(threadId, input).trimEnd().split('\n');
    const meta = JSON.parse(first!) as { payload: Record<string, unknown> };
    // Past the gap in which a forked transcript repeats the thread it came from.
    const own = rest.map((line) => line.replaceAll('2026-09-10T09:00:0', '2026-09-10T09:05:0'));

    return `${[JSON.stringify({ ...meta, payload: { ...meta.payload, ...header } }), ...own].join('\n')}\n`;
}

test('a session sums every call it made over several days, and a message a resumed transcript repeats counts once', async () => {
    const first = assistant('msg_1', 0, 500);
    const { start } = await workspace({
        'claude/a/s-1.jsonl': first,
        'claude/b/s-1.jsonl': first + assistant('msg_2', 3 * DAY_S, 200),
        'claude/a/s-1/subagents/agent-1.jsonl': assistant('msg_3', 60, 100)
    });

    const [session, ...others] = await start().sessions([{ provider: 'claude', sessionId: 's-1' }]);

    expect(others).toEqual([]);
    expect(session).toMatchObject({ provider: 'claude', sessionId: 's-1', totals: { calls: 3, input: 30, cacheRead: 300, output: 800 }, partial: false });
    expect(session!.costUsd).toBeGreaterThan(0);
    expect(session!.models).toEqual([{ model: 'claude-opus-5', totals: session!.totals, costUsd: session!.costUsd }]);
});

test('a session without a known price costs null, and one with a price for some calls says it is partial', async () => {
    const { start } = await workspace({
        'claude/a/none.jsonl': assistant('msg_1', 0, 500, 'claude-unheard-of-9').replace('"s-1"', '"none"'),
        'claude/a/some.jsonl': (assistant('msg_2', 0, 500) + assistant('msg_3', 60, 100, 'claude-unheard-of-9')).replaceAll('"s-1"', '"some"')
    });

    const [none, some] = await start().sessions([
        { provider: 'claude', sessionId: 'none' },
        { provider: 'claude', sessionId: 'some' }
    ]);

    expect(none).toMatchObject({ costUsd: null, partial: false, totals: { output: 500 } });
    expect(some!.partial).toBe(true);
    expect(some!.costUsd).toBeGreaterThan(0);
    expect(some!.models.map(({ model, costUsd }) => [model, costUsd])).toEqual([
        ['claude-opus-5', some!.costUsd],
        ['claude-unheard-of-9', null]
    ]);
});

test('a session nothing was counted for is left out, and an id of another CLI does not answer for it', async () => {
    const { start } = await workspace({ 'claude/a/s-1.jsonl': assistant('msg_1', 0, 500) });

    expect(
        await start().sessions([
            { provider: 'codex', sessionId: 's-1' },
            { provider: 'claude', sessionId: 'unknown' }
        ])
    ).toEqual([]);
});

test('a Codex thread takes in the threads it spawned, at every depth, but not a fork a person made', async () => {
    const { codex, start } = await workspace({
        'codex/root.jsonl': codexSession('root', 100),
        'codex/child.jsonl': codexThread('child', { forked_from_id: 'root', parent_thread_id: 'root', session_id: 'root' }, 1_000),
        'codex/grandchild.jsonl': codexThread('grandchild', { source: { subagent: { thread_spawn: { parent_thread_id: 'child' } } } }, 10_000),
        'codex/fork.jsonl': codexThread('fork', { forked_from_id: 'root' }, 100_000)
    });

    const asked = ['root', 'child', 'fork'].map((sessionId) => ({ provider: 'codex' as const, sessionId }));
    const inputs = async (): Promise<number[]> => (await start().sessions(asked)).map((session) => session.totals.input);

    expect(await inputs()).toEqual([11_100, 11_000, 100_000]);

    // The history keeps who spawned a thread, also once the CLI removed its transcript.
    await rm(join(codex, 'child.jsonl'));
    expect(await inputs()).toEqual([11_100, 11_000, 100_000]);
});

test('a thread that counted nothing itself still passes on what the threads under it used', async () => {
    // Everything of this thread falls in the first second, where a transcript repeats the one it came from.
    const silent = codexThread('child', { parent_thread_id: 'root' }, 1_000)
        .replaceAll('09:05:01.000', '09:00:00.100')
        .replaceAll('09:05:02.000', '09:00:00.900');

    const { codex, start } = await workspace({
        'codex/root.jsonl': codexSession('root', 100),
        'codex/child.jsonl': silent,
        'codex/grandchild.jsonl': codexThread('grandchild', { parent_thread_id: 'child' }, 10_000)
    });

    const root = async (): Promise<number[]> => (await start().sessions([{ provider: 'codex', sessionId: 'root' }])).map((session) => session.totals.input);
    expect(await root()).toEqual([10_100]);

    // From the lines of the history alone.
    await rm(join(codex, 'child.jsonl'));
    expect(await root()).toEqual([10_100]);
});

test('a thread whose transcript was still empty on the first read counts for the thread that spawned it', async () => {
    const { codex, start } = await workspace({ 'codex/root.jsonl': codexSession('root', 100), 'codex/child.jsonl': '' });
    const root = async (): Promise<number[]> => (await start().sessions([{ provider: 'codex', sessionId: 'root' }])).map((session) => session.totals.input);
    expect(await root()).toEqual([100]);

    await writeFile(join(codex, 'child.jsonl'), codexThread('child', { parent_thread_id: 'root' }, 1_000));
    expect(await root()).toEqual([1_100]);
    // The second time from the lines of the history alone.
    expect(await root()).toEqual([1_100]);
});

test('threads that name each other as parent are counted once each', async () => {
    const { start } = await workspace({
        'codex/a.jsonl': codexThread('a', { parent_thread_id: 'b' }, 100),
        'codex/b.jsonl': codexThread('b', { parent_thread_id: 'a' }, 1_000)
    });

    const sessions = await start().sessions([{ provider: 'codex', sessionId: 'a' }]);

    expect(sessions.map((session) => session.totals.input)).toEqual([1_100]);
});
