import type { UsageIndex } from './index-file.ts';
import { RowWriter } from './rows.ts';
import { encodeScan } from './scan-state.ts';

/* One answer in a Claude transcript, newline included. */
export function assistant(id: string, seconds: number, output: number, model = 'claude-opus-5'): string {
    return `${JSON.stringify({
        type: 'assistant',
        timestamp: new Date(Date.parse('2026-09-10T09:00:00.000Z') + seconds * 1000).toISOString(),
        sessionId: 's-1',
        cwd: '/work/repo',
        message: { id, model, usage: { input_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: output } }
    })}\n`;
}

/* A whole Codex transcript that counts one call. */
export function codexSession(threadId: string, input = 100): string {
    return [
        { type: 'session_meta', timestamp: '2026-09-10T09:00:00.000Z', payload: { id: threadId, cwd: '/work/repo' } },
        { type: 'turn_context', timestamp: '2026-09-10T09:00:01.000Z', payload: { model: 'gpt-5.6-sol' } },
        {
            type: 'event_msg',
            timestamp: '2026-09-10T09:00:02.000Z',
            payload: { type: 'token_count', info: { total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 30 } } }
        }
    ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join('');
}

/* The single index file released versions kept, for the tests that migrate one. */
export function encodeIndex(index: UsageIndex): string {
    const writer = new RowWriter();

    const files = Object.fromEntries(
        [...index].map(([path, file]) => [
            path,
            { ...encodeScan(file), r: file.records.map((record) => writer.row(record)), t: file.tail.map((record) => writer.row(record)) }
        ])
    );

    return JSON.stringify({ version: 3, ...writer.tables, files });
}
