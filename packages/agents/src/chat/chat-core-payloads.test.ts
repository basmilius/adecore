import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatCheckpointDiff, ChatToolItem, ChatTurnItem } from '@adecore/agent-contracts';
import type { BackendEvent } from '../backends/backend.ts';
import { AttachmentStore } from './attachment-store.ts';
import { ChatCore } from './chat-core.ts';
import { idleProviders, info } from './chat-session.fixture.test.ts';
import { ChatStore } from './chat-store.ts';

const providers = idleProviders();

const OUTPUT = Array.from({ length: 4000 }, (_, index) => `line ${index} of a long build log`).join('\n');

const DIFF: ChatCheckpointDiff = {
    files: Array.from({ length: 40 }, (_, index) => ({
        path: `src/f${index}.ts`,
        kind: 'update',
        added: 2,
        deleted: 1,
        diff: `@@ -1 +1,2 @@\n${'+'.repeat(3000)}\n`
    })),
    truncated: false
};

let home: string;
let store: ChatStore;
let core: ChatCore;

function thread(): [ChatTurnItem, ChatToolItem] {
    return [
        { id: 't1', kind: 'turn', createdAt: 1, turnId: 't1', state: 'done', endedAt: 2, costUsd: 0, checkpoint: 'tree', checkpointDiff: DIFF },
        {
            id: 'tool',
            kind: 'tool',
            createdAt: 1,
            turnId: 't1',
            toolUseId: 'tool',
            name: 'Bash',
            input: {},
            output: OUTPUT,
            state: 'done',
            parentToolUseId: null
        }
    ];
}

function payloads(chatId: string): Promise<string[]> {
    return readdir(join(store.dir, `${chatId}.payloads`)).catch(() => []);
}

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-core-payloads-'));
    const attachments = new AttachmentStore(home);
    store = new ChatStore(home, { attachments });
    core = new ChatCore({ attachments, store, providers });
    await store.write('chat', info({ chatId: 'chat', cwd: home }), thread());
});

afterEach(async () => {
    await core.shutdown();
    await rm(home, { recursive: true, force: true });
});

test('an attach carries the beginning of a large output and diff, and the whole comes on request', async () => {
    await core.create({ chatId: 'chat' });
    const { items } = await core.attachWithBookmarks('chat', 'client');
    const [turn, tool] = items as [ChatTurnItem, ChatToolItem];

    expect(tool.output?.length).toBeLessThan(OUTPUT.length);
    expect(tool.outputRef?.bytes).toBe(OUTPUT.length);
    expect(turn.checkpointDiff?.files).toHaveLength(DIFF.files.length);
    expect(turn.checkpointDiffRef).toBeDefined();
    expect(await core.toolOutput('chat', 'tool')).toBe(OUTPUT);
    expect(await core.turnDiff('chat', 't1')).toEqual(DIFF);
    await expect(core.toolOutput('chat', 't1')).rejects.toMatchObject({ code: 'item-not-found' });
});

test('a clear takes the payloads of the thread it emptied along', async () => {
    await core.create({ chatId: 'chat' });

    expect(await payloads('chat')).toHaveLength(2);

    await core.clear('chat');

    expect(await payloads('chat')).toEqual([]);
});

test('a fork keeps its payloads when the chat it came from is removed', async () => {
    const items = (await core.readChat('chat'))?.items ?? [];
    await core.writeRecord('fork', info({ chatId: 'fork', cwd: home }), items);

    expect(await core.deleteRecord('chat')).toBe(true);
    expect(await payloads('chat')).toEqual([]);

    await core.create({ chatId: 'fork' });

    expect(await core.toolOutput('fork', 'tool')).toBe(OUTPUT);
    expect(await core.turnDiff('fork', 't1')).toEqual(DIFF);
});

test('removing a loaded chat removes its payloads', async () => {
    await core.create({ chatId: 'chat' });
    await core.kill('chat');

    expect(await payloads('chat')).toEqual([]);
});

/* An open chat with a running turn whose backend says what `say` is given. */
async function openChat(): Promise<{ say(event: BackendEvent): void; tool(ref: string): ChatToolItem; whole(ref: string): Promise<string | null> }> {
    let say: (event: BackendEvent) => void = () => undefined;

    core = new ChatCore({
        attachments: new AttachmentStore(home),
        store,
        providers: idleProviders({
            onLaunch: (_launch, host) => {
                say = host.onEvent;
            }
        })
    });
    await core.create({ chatId: 'live', cwd: home });
    await core.attachWithBookmarks('live', 'client');
    core.require('live').send('build it');
    await core.persisted('live');

    const tool = (ref: string) => core.require('live').thread.find('tool', (item) => item.toolUseId === ref)!;

    return { say: (event) => say(event), tool, whole: (ref) => core.toolOutput('live', tool(ref).id) };
}

test('an open chat keeps the beginning of a large output once its record is written', async () => {
    const chat = await openChat();
    chat.say({ type: 'tool.started', ref: 'bash', parentRef: null, name: 'Bash', input: {} });
    chat.say({ type: 'tool.done', ref: 'bash', output: OUTPUT, state: 'done' });

    expect(chat.tool('bash').output).toBe(OUTPUT);

    await core.save('live');

    expect(chat.tool('bash').output!.length).toBeLessThan(OUTPUT.length);
    expect(OUTPUT.startsWith(chat.tool('bash').output!)).toBe(true);
    expect(await chat.whole('bash')).toBe(OUTPUT);

    // A second write knows the payload by its ref alone and must not prune it.
    await core.save('live');

    expect(await chat.whole('bash')).toBe(OUTPUT);
});

test('an output that changed while the record was written keeps what it became', async () => {
    const chat = await openChat();
    const later = `again\n${OUTPUT}`;
    chat.say({ type: 'tool.started', ref: 'bash', parentRef: null, name: 'Bash', input: {} });
    chat.say({ type: 'tool.done', ref: 'bash', output: OUTPUT, state: 'done' });
    const write = store.write.bind(store);

    store.write = async (...args) => {
        const size = await write(...args);
        chat.say({ type: 'tool.done', ref: 'bash', output: later, state: 'done' });
        store.write = write;

        return size;
    };

    await core.save('live');

    expect(await chat.whole('bash')).toBe(later);

    await core.save('live');

    expect(await chat.whole('bash')).toBe(later);
});

test('a call that still runs and a workflow keep their whole output', async () => {
    const chat = await openChat();
    const launched = `Workflow launched in background. ${OUTPUT}`;
    chat.say({ type: 'tool.started', ref: 'flow', parentRef: null, name: 'Workflow', input: {} });
    chat.say({ type: 'tool.done', ref: 'flow', output: launched, state: 'done' });
    await core.save('live');

    expect(chat.tool('flow').output).toBe(launched);

    chat.say({ type: 'task.done', ref: 'flow', taskId: 'task', ok: true, summary: 'All checks passed.' });
    await core.save('live');

    expect(await chat.whole('flow')).toBe(`${launched}\n\nAll checks passed.`);
});
