import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import type { ChatBackgroundOutputResult } from '@adecore/agent-contracts';
import { ChatTransportError } from '../transport';
import { BACKGROUND_POLL_MS, followBackgroundOutput, type BackgroundOutputState } from './background-output';

function running(output: string): ChatBackgroundOutputResult {
    return { output, size: output.length, truncated: false, ended: false };
}

async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await Promise.resolve();
    }
}

function follow(answers: Array<ChatBackgroundOutputResult | Error>, isRunning: boolean) {
    const changes: Array<Partial<BackgroundOutputState>> = [];
    let reads = 0;

    const stop = followBackgroundOutput(
        () => {
            const answer = answers[Math.min(reads++, answers.length - 1)]!;

            return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
        },
        isRunning,
        (change) => changes.push(change)
    );

    return { changes, stop, reads: () => reads };
}

describe('following a background command', () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    test('reads every second while it runs, until a person closes it', async () => {
        const run = follow([running('one'), running('two')], true);
        await settle();
        jest.advanceTimersByTime(BACKGROUND_POLL_MS);
        await settle();

        expect(run.reads()).toBe(2);
        expect(run.changes.at(-1)).toEqual({ answer: running('two'), error: null });

        run.stop();
        jest.advanceTimersByTime(BACKGROUND_POLL_MS * 5);
        await settle();

        expect(run.reads()).toBe(2);
    });

    test('stops after the read that says it ended', async () => {
        const run = follow([running('one'), { ...running('done'), ended: true }], true);
        await settle();
        jest.advanceTimersByTime(BACKGROUND_POLL_MS);
        await settle();
        jest.advanceTimersByTime(BACKGROUND_POLL_MS * 5);
        await settle();

        expect(run.reads()).toBe(2);
    });

    test('reads once a command that already ended', async () => {
        const run = follow([running('last')], false);
        await settle();
        jest.advanceTimersByTime(BACKGROUND_POLL_MS * 5);
        await settle();

        expect(run.reads()).toBe(1);
    });

    test('a failed read keeps the last answer, says why and tries again', async () => {
        const run = follow([running('one'), new Error('The link dropped'), running('three')], true);
        await settle();
        jest.advanceTimersByTime(BACKGROUND_POLL_MS);
        await settle();

        expect(run.changes.at(-1)).toEqual({ error: 'The link dropped' });

        jest.advanceTimersByTime(BACKGROUND_POLL_MS);
        await settle();

        expect(run.reads()).toBe(3);
    });

    test('a refusal that would only repeat ends the reads', async () => {
        const run = follow([new ChatTransportError('chat-unsupported', "The output went with the chat's process")], true);
        await settle();
        jest.advanceTimersByTime(BACKGROUND_POLL_MS * 5);
        await settle();

        expect(run.reads()).toBe(1);
        expect(run.changes).toEqual([{ error: "The output went with the chat's process" }]);
    });
});
