import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatEvent } from '@adecore/agent-contracts';
import { ChatLog, parseLog } from './chat-log.ts';

function delta(text: string): ChatEvent {
    return { type: 'delta', itemId: 'a1', text };
}

let dir: string;
let path: string;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ruimte-chat-log-'));
    path = join(dir, 'chats', 'chat.log');
});

afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

describe('ChatLog', () => {
    test('replays only the contiguous suffix of a damaged log and keeps cursor boundaries after compaction', () => {
        const lines = [1, 2, 5, 6, 9, 10].map((seq) => ({ seq, at: seq, event: delta(String(seq)) }));
        const log = new ChatLog(null, { seq: 10, resetSeq: 0, lines });
        expect(log.after(5)).toBeNull();
        expect(log.after(6)).toBeNull();
        expect(log.after(7)).toBeNull();
        expect(log.after(8)).toEqual([delta('9'), delta('10')]);
        expect(log.after(9)).toEqual([delta('10')]);
        expect(log.after(10)).toEqual([]);
        log.compact(9);
        expect(log.after(8)).toBeNull();
        expect(log.after(9)).toEqual([delta('10')]);
        log.append(delta('11'), 11);
        expect(log.after(10)).toEqual([delta('11')]);
        expect(log.after(9)).toEqual([delta('10'), delta('11')]);
    });

    test('numbers every event from one and writes a line for each', async () => {
        const log = new ChatLog(path);
        expect([log.append(delta('a'), 10), log.append(delta('b'), 11)]).toEqual([1, 2]);
        log.close();

        expect(parseLog(await readFile(path, 'utf8'))).toEqual([
            { seq: 1, at: 10, event: delta('a') },
            { seq: 2, at: 11, event: delta('b') }
        ]);
    });

    test('a torn last line is left out and what came before it still reads', async () => {
        const log = new ChatLog(path);
        log.append(delta('a'), 10);
        log.close();
        await appendFile(path, '{"seq":2,"at":11,"event":{"type":"del');
        expect(parseLog(await readFile(path, 'utf8')).map((line) => line.seq)).toEqual([1]);
    });

    test('a line appended after a torn tail is read back, and so is every line after it', async () => {
        const first = new ChatLog(path);
        first.append(delta('a'), 10);
        first.close();
        await appendFile(path, '{"seq":2,"at":11,"event":{"type":"del');
        const lines = parseLog(await readFile(path, 'utf8'));
        const log = new ChatLog(path, { seq: 1, resetSeq: 0, lines });
        log.append(delta('b'), 12);
        log.append(delta('c'), 13);
        log.close();

        expect(parseLog(await readFile(path, 'utf8')).map((line) => `${line.seq}:${line.event.type === 'delta' ? line.event.text : ''}`)).toEqual([
            '1:a',
            '2:b',
            '3:c'
        ]);
    });

    test('answers what came after a seq only while it holds all of it', () => {
        const log = new ChatLog(path, { seq: 4, resetSeq: 0, lines: [] });
        log.append(delta('a'), 1);
        log.append({ type: 'info', info: {} as never }, 2);
        log.append(delta('c'), 3);
        expect(log.after(7)).toEqual([]);
        expect(log.after(5)?.map((event) => event.type)).toEqual(['info', 'delta']);
        expect(log.after(4)).toHaveLength(3);
        // Folded into the snapshot before this life of the log began, or never handed out.
        expect(log.after(3)).toBeNull();
        expect(log.after(8)).toBeNull();
        log.close();
    });

    test('a seq from before a reset is never answered from after it', () => {
        const log = new ChatLog(path);
        log.append(delta('a'), 1);
        log.append({ type: 'reset', info: {} as never, items: [] }, 2);
        log.append(delta('c'), 3);
        expect(log.resetSeq).toBe(2);
        expect(log.after(1)).toBeNull();
        expect(log.after(2)).toEqual([delta('c')]);
        log.close();
    });

    test('folding keeps the lines a snapshot does not hold yet and appends after them', async () => {
        const log = new ChatLog(path);

        for (const text of ['a', 'b', 'c']) {
            log.append(delta(text), 1);
        }

        log.compact(2);
        expect(parseLog(await readFile(path, 'utf8')).map((line) => line.seq)).toEqual([3]);
        expect(log.after(1)).toBeNull();
        expect(log.after(2)).toEqual([delta('c')]);
        log.append(delta('d'), 1);
        // An older snapshot landing after this fold changes nothing.
        log.compact(1);
        log.close();
        expect(parseLog(await readFile(path, 'utf8')).map((line) => line.seq)).toEqual([3, 4]);
        expect(log.size).toBe((await readFile(path, 'utf8')).length);

        log.compact(4);
        expect(await Bun.file(path).exists()).toBe(false);
        expect(log.size).toBe(0);
    });

    test('counts its size in the bytes the file holds, also for text past ASCII', async () => {
        const log = new ChatLog(path);
        log.append(delta('héllo wörld 😀'), 1);
        log.append(delta('日本語'), 1);
        log.close();
        const bytes = (await readFile(path)).byteLength;
        expect(log.size).toBe(bytes);
        expect(new ChatLog(null, { seq: 2, resetSeq: 0, lines: parseLog(await readFile(path, 'utf8')) }).size).toBe(bytes);
        log.compact(1);
        expect(log.size).toBe((await readFile(path)).byteLength);
    });

    test('answers up to the bytes asked for, also after a reload and a fold', async () => {
        const log = new ChatLog(path);
        log.append(delta('before'), 1);
        const from = log.size;
        log.append(delta('日本語'), 1);
        log.append(delta('c'), 1);
        const missed = log.size - from;
        log.close();
        const reloaded = new ChatLog(null, { seq: 3, resetSeq: 0, lines: parseLog(await readFile(path, 'utf8')) });

        for (const held of [log, reloaded]) {
            expect(held.after(1, missed)).toEqual([delta('日本語'), delta('c')]);
            expect(held.after(1, missed - 1)).toBeNull();
            held.compact(1);
            expect(held.after(1, missed)).toHaveLength(2);
            expect(held.after(1, missed - 1)).toBeNull();
            held.append(delta('d'), 1);
            expect(held.after(1, held.size)).toHaveLength(3);
            expect(held.after(1, held.size - 1)).toBeNull();
            expect(held.after(1)).toHaveLength(3);
            held.close();
        }
    });

    test('a line in front of a hole in the log does not count for what came after it', () => {
        const lines = [1, 3, 4].map((seq) => ({ seq, at: 1, event: delta(seq === 1 ? 'x'.repeat(1000) : 'y') }));
        const log = new ChatLog(null, { seq: 4, resetSeq: 0, lines });
        expect(log.after(2, 500)).toHaveLength(2);
    });

    test('picks up where the files left it', () => {
        const lines = [3, 4].map((seq) => ({ seq, at: 1, event: delta(String(seq)) }));
        const log = new ChatLog(path, { seq: 2, resetSeq: 1, lines });
        expect(log.seq).toBe(4);
        expect(log.after(2)).toHaveLength(2);
        expect(log.append(delta('next'), 1)).toBe(5);
        log.close();
    });

    test('a line that missed the disk says so until a fold writes the file again', async () => {
        const blocked = join(dir, 'blocked');
        await writeFile(blocked, '');
        const log = new ChatLog(join(blocked, 'chat.log'));
        expect(log.onDisk).toBe(true);
        const seq = log.append(delta('a'), 10);
        expect(log.onDisk).toBe(false);

        await rm(blocked);
        log.compact(seq);
        expect(log.onDisk).toBe(true);
    });
});
