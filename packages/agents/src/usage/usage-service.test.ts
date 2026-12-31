import { afterEach, expect, jest, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent } from '../events.ts';
import { claudeTranscriptRoot } from './roots.ts';
import { UsageService } from './usage-service.ts';
import { UsageStore } from './usage-store.ts';

const made: string[] = [];
const originalFetch = globalThis.fetch;

afterEach(async () => {
    jest.useRealTimers();
    globalThis.fetch = originalFetch;
    await Promise.all(made.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

test('Claude Code transcripts in a folder of their own count under the provider that wrote them, with tokens and cost', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ruimte-usage-service-'));
    made.push(home);
    const configDir = join(home, 'claude-api');
    await mkdir(join(configDir, 'projects', '-work-repo'), { recursive: true });

    const line = {
        type: 'assistant',
        timestamp: '2026-10-13T09:00:00.000Z',
        sessionId: 's-api',
        cwd: '/work/repo',
        message: {
            id: 'msg_api',
            model: 'claude-opus-5',
            usage: { input_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 500 }
        }
    };

    await writeFile(join(configDir, 'projects', '-work-repo', 's-api.jsonl'), `${JSON.stringify(line)}\n`);
    const service = new UsageService({
        home,
        allowPriceFetch: false,
        roots: [claudeTranscriptRoot('anthropic-claude-api', configDir)],
        knownProjects: async () => []
    });

    const summary = await service.summary({ from: '2026-10-13', to: '2026-10-13', resolution: 'day', timeZone: 'UTC' });

    expect(summary.roots).toMatchObject([{ provider: 'anthropic-claude-api', status: 'ok' }]);
    expect(summary.models).toHaveLength(1);
    expect(summary.models[0]).toMatchObject({ provider: 'anthropic-claude-api', model: 'claude-opus-5', totals: { input: 1000, output: 500 } });
    expect(summary.models[0]!.costUsd).toBeGreaterThan(0);
    service.stop();
});

test('a summary does not wait for the price table or the rate, and their arrival is announced', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ruimte-usage-service-'));
    made.push(home);
    const answers: Array<() => void> = [];

    globalThis.fetch = ((url: string) =>
        new Promise<Response>((resolve) => {
            const body = String(url).includes('frankfurter') ? { date: '2026-10-13', rates: { EUR: 0.9 } } : {};
            answers.push(() => resolve(Response.json(body)));
        })) as typeof fetch;

    const service = new UsageService({ home, roots: [], knownProjects: async () => [] });
    const events: AgentEvent[] = [];
    const changed = Promise.withResolvers<void>();

    service.subscribe('client', (event) => {
        events.push(event);

        if (event.event === 'usage.changed') {
            changed.resolve();
        }
    });

    const summary = await service.summary({ from: '2026-10-13', to: '2026-10-13', resolution: 'day', timeZone: 'UTC' });
    expect(summary.rate).toBeNull();
    expect(answers).toHaveLength(2);

    for (const answer of answers) {
        answer();
    }

    await changed.promise;
    expect(events.map((event) => event.event)).toEqual(['usage.changed']);
    const again = await service.summary({ from: '2026-10-13', to: '2026-10-13', resolution: 'day', timeZone: 'UTC' });
    expect(again.rate?.rate).toBe(0.9);
    service.stop();
});

test('the page filters by every account that was used or added, not by the default account of a CLI nobody used', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ruimte-usage-service-'));
    made.push(home);

    const write = async (folder: string, sessionId: string): Promise<void> => {
        await mkdir(join(home, folder, 'projects', '-work-repo'), { recursive: true });
        const line = {
            type: 'assistant',
            timestamp: '2026-10-13T09:00:00.000Z',
            sessionId,
            cwd: '/work/repo',
            message: { id: `msg_${sessionId}`, model: 'claude-opus-5', usage: { input_tokens: 1000, output_tokens: 500 } }
        };
        await writeFile(join(home, folder, 'projects', '-work-repo', `${sessionId}.jsonl`), `${JSON.stringify(line)}\n`);
    };

    await write('default', 's-default');
    await write('gone', 's-gone');

    const service = new UsageService({
        home,
        allowPriceFetch: false,
        roots: [
            { ...claudeTranscriptRoot('claude', join(home, 'default')), accounts: ['claude'] },
            { ...claudeTranscriptRoot('claude', join(home, 'gone')), accounts: ['claude_gone'] }
        ],
        knownProjects: async () => [],
        accounts: () => [
            { id: 'claude', kind: 'claude', label: 'Claude Code' },
            { id: 'copilot', kind: 'copilot', label: 'GitHub Copilot' },
            { id: 'grok', kind: 'grok', label: 'Grok' },
            { id: 'claude_new', kind: 'claude', label: 'New' }
        ]
    });

    // A period without usage lists the same accounts, so the filter does not change with the period.
    for (const day of ['2026-10-13', '2026-10-20']) {
        const summary = await service.summary({ from: day, to: day, resolution: 'day', timeZone: 'UTC' });
        expect(summary.accounts?.map((account) => account.id)).toEqual(['claude', 'claude_new', 'claude_gone']);
    }

    service.stop();
});

test('a default account without usage stays in the list while the page is held to it', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ruimte-usage-service-'));
    made.push(home);

    const service = new UsageService({
        home,
        allowPriceFetch: false,
        roots: [],
        knownProjects: async () => [],
        accounts: () => [
            { id: 'claude', kind: 'claude', label: 'Claude Code' },
            { id: 'codex', kind: 'codex', label: 'Codex' },
            { id: 'codex_work', kind: 'codex', label: 'Work' }
        ]
    });

    const listed = async (accounts?: string[]): Promise<string[] | undefined> => {
        const summary = await service.summary({ from: '2026-10-13', to: '2026-10-13', resolution: 'day', timeZone: 'UTC', accounts });

        return summary.accounts?.map((account) => account.id);
    };

    expect(await listed()).toEqual(['codex_work']);
    expect(await listed(['codex'])).toEqual(['codex', 'codex_work']);
    service.stop();
});

test('the history is let go ten minutes after the last question, not while a page is open, and the next question reads it again', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ruimte-usage-service-'));
    made.push(home);
    const folder = join(home, 'claude', 'projects', '-work-repo');
    const transcript = join(folder, 's-1.jsonl');
    await mkdir(folder, { recursive: true });
    await writeFile(
        transcript,
        `${JSON.stringify({
            type: 'assistant',
            timestamp: '2026-10-13T09:00:00.000Z',
            sessionId: 's-1',
            cwd: '/work/repo',
            message: { id: 'msg_1', model: 'claude-opus-5', usage: { input_tokens: 1000, output_tokens: 500 } }
        })}\n`
    );

    jest.useFakeTimers();
    const service = new UsageService({
        home,
        allowPriceFetch: false,
        roots: [claudeTranscriptRoot('claude', join(home, 'claude'))],
        knownProjects: async () => []
    });
    const load = jest.spyOn(UsageStore.prototype, 'load');

    const spent = async (): Promise<number | undefined> => (await service.sessions([{ provider: 'claude', sessionId: 's-1' }]))[0]?.totals.output;

    try {
        expect(await spent()).toBe(500);

        jest.advanceTimersByTime(9 * 60_000);

        expect(await spent()).toBe(500);

        jest.advanceTimersByTime(9 * 60_000);

        expect(await spent()).toBe(500);
        expect(load).toHaveBeenCalledTimes(1);

        // What only the history still knows comes back with it.
        await rm(transcript);
        await spent();
        jest.advanceTimersByTime(11 * 60_000);

        expect(await spent()).toBe(500);
        expect(load).toHaveBeenCalledTimes(2);

        // Nothing spent is no answer while the history does not read, and the next question tries it again.
        jest.advanceTimersByTime(11 * 60_000);
        const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        load.mockRejectedValueOnce(new Error('EMFILE'));

        await expect(spent()).rejects.toThrow('could not be read');
        logged.mockRestore();
        expect(await spent()).toBe(500);
        expect(load).toHaveBeenCalledTimes(4);

        service.follow('client');
        jest.advanceTimersByTime(30 * 60_000);

        expect(await spent()).toBe(500);
        expect(load).toHaveBeenCalledTimes(4);
    } finally {
        load.mockRestore();
        service.stop();
    }
});
