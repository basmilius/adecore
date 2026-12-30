import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatInfo } from '@adecore/agent-contracts';
import type { BackendHost } from '../backends/backend.ts';
import { AttachmentStore } from './attachment-store.ts';
import { ChatCore } from './chat-core.ts';
import { idleProviders } from './chat-session.fixture.test.ts';
import { ChatStore } from './chat-store.ts';

let home: string;
let chats: ChatCore;
let backend: BackendHost;
// What a client that never attached heard of the chat, in order.
let heard: ChatInfo[];

const providers = idleProviders({
    onLaunch: (_launch, host) => {
        backend = host;
    }
});

function open(): ChatCore {
    const core = new ChatCore({
        providers,
        store: new ChatStore(home),
        attachments: new AttachmentStore(home),
        env: { HOME: home, PATH: '/bin' },
        limitResume: { allowed: () => true, now: () => 1000, owe: async () => undefined, lapse: async () => undefined, owed: () => true }
    });

    core.subscribe('elsewhere', (message) => {
        if (message.event === 'chat.status') {
            heard.push(message.payload.info);
        }
    });

    return core;
}

// The fake backend does no I/O, so a few event-loop turns drain what a send sets going.
async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

function said(id: string, text: string): void {
    backend.onEvent({ type: 'text.delta', ref: id, text });
    backend.onEvent({ type: 'text.done', ref: id, text });
}

async function endTurn(reply: string): Promise<void> {
    said(`reply-${heard.length}`, reply);
    backend.onEvent({ type: 'turn.done', state: 'done', costUsd: 0 });
    await settle();
}

/* A chat whose agent ended on a question while the other tasks wait. */
async function heldChat(...tasks: string[]): Promise<void> {
    await chats.create({ chatId: 'chat', cwd: home });
    await chats.send('chat', 'Draw the icon');
    await settle();

    for (const task of tasks) {
        await chats.send('chat', task);
    }

    await endTurn('Shall I keep the color?');
}

function waiting(info: ChatInfo | undefined): string[] {
    return info?.queue?.map((message) => message.text) ?? [];
}

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-queue-status-'));
    heard = [];
    chats = open();
});

afterEach(async () => {
    await chats.shutdown();
    await rm(home, { recursive: true, force: true });
});

describe('the status of a chat with a queue', () => {
    test('says to a client that is not attached that a question holds the queue', async () => {
        await heldChat('Write the notes');

        expect(heard.at(-1)).toMatchObject({ status: 'idle', queuePaused: true, queueAsked: { turnId: expect.any(String) } });
        expect(waiting(heard.at(-1))).toEqual(['Write the notes']);
    });

    test('says what waits after a person removes, edits and moves a message', async () => {
        await heldChat('Write the notes', 'Send the mail', 'Close the issue');
        const [notes, mail, issue] = chats.get('chat')!.info.queue!;
        chats.unqueue('chat', notes!.id);
        expect(waiting(heard.at(-1))).toEqual(['Send the mail', 'Close the issue']);

        chats.moveQueued('chat', issue!.id, null);
        expect(waiting(heard.at(-1))).toEqual(['Close the issue', 'Send the mail']);

        await chats.editQueued('chat', mail!.id, 'Send the mail tomorrow');
        expect(waiting(heard.at(-1))).toEqual(['Close the issue', 'Send the mail tomorrow']);
    });

    test('says that an edit replaced only the file of a message', async () => {
        const file = (name: string) => [{ name, mime: 'text/plain', data: Buffer.from(name).toString('base64') }];
        await heldChat('Write the notes');
        const { id } = chats.get('chat')!.info.queue![0]!;

        for (const name of ['old.txt', 'new.txt']) {
            await chats.editQueued('chat', id, '', {}, file(name));
            expect(heard.at(-1)?.queue?.[0]?.attachments?.map((attachment) => attachment.name)).toEqual([name]);
        }
    });

    test('says that a person holds the queue and lets it go', async () => {
        await chats.create({ chatId: 'chat', cwd: home });
        await chats.send('chat', 'Draw the icon');
        await settle();
        await chats.send('chat', 'Write the notes');
        chats.stopQueue('chat', true);
        expect(heard.at(-1)?.queueStops).toBe(true);

        chats.stopQueue('chat', false);
        expect(heard.at(-1)?.queueStops).toBeUndefined();
    });

    test('says nothing for the words of a reply while messages wait', async () => {
        await chats.create({ chatId: 'chat', cwd: home });
        await chats.send('chat', 'Draw the icon');
        await settle();
        await chats.send('chat', 'Write the notes');
        const before = heard.length;

        for (const word of ['One', 'Two', 'Three']) {
            said(word, word);
        }

        expect(heard.length).toBe(before);
    });
});

describe('letting go of a hold a client read', () => {
    test('goes on with the queue it holds', async () => {
        await heldChat('Write the notes');
        const { seq } = chats.attach('chat', 'reader');
        chats.stopQueue('chat', false, seq);
        await settle();

        expect(chats.get('chat')!.info).toMatchObject({ status: 'running', queuePaused: false });
        expect(waiting(chats.get('chat')!.info)).toEqual([]);
    });

    test('still counts after the thread went on under the same hold', async () => {
        await heldChat('Write the notes', 'Send the mail');
        const { seq } = chats.attach('chat', 'reader');
        chats.unqueue('chat', chats.get('chat')!.info.queue![0]!.id);
        chats.stopQueue('chat', false, seq);
        await settle();

        expect(waiting(chats.get('chat')!.info)).toEqual([]);
    });

    test('is refused once a newer question holds the queue, and leaves that hold', async () => {
        await heldChat('Write the notes', 'Send the mail');
        const { seq } = chats.attach('chat', 'reader');
        chats.stopQueue('chat', false);
        await settle();
        await endTurn('Shall I send it as well?');

        expect(() => chats.stopQueue('chat', false, seq)).toThrow(expect.objectContaining({ code: 'request-not-found' }));
        expect(chats.get('chat')!.info).toMatchObject({ queuePaused: true, queueAsked: { turnId: expect.any(String) } });
        expect(waiting(chats.get('chat')!.info)).toEqual(['Send the mail']);
    });

    test('is refused where a person paused the queue since', async () => {
        await heldChat('Write the notes');
        const { seq } = chats.attach('chat', 'reader');
        chats.stopQueue('chat', true);

        expect(() => chats.stopQueue('chat', false, seq)).toThrow(expect.objectContaining({ code: 'request-not-found' }));
        expect(chats.get('chat')!.info.queueStops).toBe(true);
    });

    test.each([
        ['a usage limit', { limit: { kind: 'usage', resetsAt: 100_000 }, error: 'Limit reached' }, 100_000],
        ['an error', { error: 'Overloaded' }, undefined]
    ] as const)('is refused once a wake ended on %s behind the same question', async (_name, ending, resumeAt) => {
        await heldChat('Write the notes');
        const { seq } = chats.attach('chat', 'reader');
        const { queueAsked } = chats.get('chat')!.info;
        expect(chats.get('chat')!.wake({ text: 'A task settled.', label: 'Task', taskIds: ['task'] })).not.toBeNull();
        await settle();
        backend.onEvent({ type: 'turn.done', state: 'error', costUsd: 0, ...ending });
        await settle();
        expect(chats.get('chat')!.info).toMatchObject({ queuePaused: true, queueAsked });
        expect(chats.get('chat')!.info.resumeAt).toBe(resumeAt);

        expect(() => chats.stopQueue('chat', false, seq)).toThrow(expect.objectContaining({ code: 'request-not-found' }));
        expect(chats.get('chat')!.info.resumeAt).toBe(resumeAt);
        expect(waiting(chats.get('chat')!.info)).toEqual(['Write the notes']);
    });

    test('is refused at a place the chat did not reach, as one read before it was made again', async () => {
        await heldChat('Write the notes');
        const { seq } = chats.attach('chat', 'reader');
        await chats.kill('chat');
        await chats.create({ chatId: 'chat', cwd: home });
        await chats.send('chat', 'Draw the logo');
        await settle();
        await chats.send('chat', 'Send the mail');
        chats.stopQueue('chat', true);
        expect(chats.attach('chat', 'reader').seq!).toBeLessThan(seq!);

        expect(() => chats.stopQueue('chat', false, seq)).toThrow(expect.objectContaining({ code: 'request-not-found' }));
        expect(chats.get('chat')!.info.queueStops).toBe(true);
    });

    test('is judged by the hold of the chat as it was loaded again', async () => {
        await heldChat('Write the notes');
        await chats.shutdown();
        chats = open();
        await chats.create({ chatId: 'chat' });
        const { seq } = chats.attach('chat', 'reader');
        chats.stopQueue('chat', false, seq);
        await settle();

        expect(waiting(chats.get('chat')!.info)).toEqual([]);
    });
});
