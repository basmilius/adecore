import { describe, expect, jest, test } from 'bun:test';
import type { ChatSpawnOptions, SpawnChatProcess } from '../chat-process.ts';
import { detectCli } from './detect.ts';

function answering(output: string, seen: ChatSpawnOptions[]): SpawnChatProcess {
    return (options) => {
        seen.push(options);
        queueMicrotask(() => options.onExit(0));

        return {
            pid: 1,
            stdin: { write: () => true, flush: () => undefined, end: () => undefined },
            stdout: new Response(output).body!,
            kill: () => undefined
        };
    };
}

describe('detectCli', () => {
    test('puts the flags before --version', async () => {
        const seen: ChatSpawnOptions[] = [];
        const detection = await detectCli('grok', {}, answering('grok 1.0.62 (1474f9cbdd91) [stable]\n', seen), ['--no-auto-update']);
        expect(seen[0]?.command).toEqual(['grok', '--no-auto-update', '--version']);
        expect(detection).toEqual({ installed: true, version: '1.0.62' });
    });

    test('keeps what names a prerelease, which a version gate leaves out', async () => {
        expect((await detectCli('codex', {}, answering('codex-cli 0.166.0-alpha.1\n', []))).version).toBe('0.166.0-alpha.1');
        expect((await detectCli('copilot', {}, answering('GitHub Copilot CLI 1.0.101.\n', []))).version).toBe('1.0.101');
    });

    test('ends a CLI that does not answer, which then counts as not installed', async () => {
        const signals: string[] = [];
        jest.useFakeTimers();

        try {
            const detection = detectCli('codex', {}, () => ({
                pid: 1,
                stdin: { write: () => true, flush: () => undefined, end: () => undefined },
                stdout: new ReadableStream(),
                kill: (signal) => signals.push(signal)
            }));

            jest.advanceTimersByTime(20_000);
            expect(await detection).toEqual({ installed: false, version: null });
            expect(signals).toEqual(['SIGKILL']);
        } finally {
            jest.useRealTimers();
        }
    });
});
