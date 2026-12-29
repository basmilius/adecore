import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatEvent } from '@adecore/agent-contracts';
import type { BackendEvent, BackendHost, BackendLaunch } from '../backends/backend.ts';
import { fakeClaude } from '../testing/fake-claude.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { registryWith } from '../testing/providers.ts';
import { AttachmentStore } from './attachment-store.ts';
import { ChatCore, type ChatCoreHooks } from './chat-core.ts';
import { chatWatch, flush, idleProviders } from './chat-session.fixture.test.ts';
import { ChatStore } from './chat-store.ts';
import type { StreamedToolInput } from './tool-input-streams.ts';

let home: string;
let core: ChatCore | null;
let host: BackendHost | null;
let launched: BackendLaunch | null;
let heard: StreamedToolInput[];
let events: ChatEvent[];

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-tool-input-'));
    core = null;
    host = null;
    launched = null;
    heard = [];
    events = [];
});

afterEach(async () => {
    await core?.shutdown();
    await rm(home, { recursive: true, force: true });
});

const providers = idleProviders({
    onLaunch: (launch, backendHost) => {
        launched = launch;
        host = backendHost;
    }
});

const followWrites: ChatCoreHooks = { toolInputFor: (_chatId, toolName) => (toolName === 'Write' ? (input) => heard.push(input) : undefined) };

/* A chat with a turn under way, whose backend says what `say` hands it. */
async function working(hooks: ChatCoreHooks): Promise<ChatCore> {
    core = new ChatCore({
        providers,
        store: new ChatStore(home),
        attachments: new AttachmentStore(home),
        env: { HOME: home, PATH: '/bin' },
        hooks: { ...hooks, broadcasted: (_chatId, event) => events.push(event) }
    });
    await core.create({ chatId: 'chat', cwd: home });
    await core.send('chat', 'go');

    for (let i = 0; i < 5; i++) {
        await flush();
    }

    return core;
}

function say(...said: BackendEvent[]): void {
    for (const event of said) {
        host?.onEvent(event);
    }
}

async function stored(): Promise<string> {
    const files = (await readdir(home, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
    const texts = await Promise.all(files.map((entry) => readFile(join(entry.parentPath, entry.name), 'utf8')));

    return texts.join('\n');
}

const started: BackendEvent = { type: 'input.started', ref: 'one', name: 'Write' };
const half: BackendEvent = { type: 'input.delta', ref: 'one', text: '{"content":"HALF' };

test('the host hears the whole text so far with every piece, and calls written beside each other stay apart', async () => {
    const asked: string[] = [];

    await working({
        toolInputFor: (chatId, toolName) => {
            asked.push(`${chatId} ${toolName}`);

            return (input) => heard.push(input);
        }
    });

    say(
        started,
        { type: 'input.started', ref: 'two', name: 'Edit' },
        { type: 'input.delta', ref: 'one', text: '{"a":' },
        { type: 'input.delta', ref: 'two', text: '{}' },
        { type: 'input.delta', ref: 'one', text: '1}' },
        { type: 'input.ended', ref: 'one', complete: true },
        { type: 'input.ended', ref: 'two', complete: true }
    );

    expect(asked).toEqual(['chat Write', 'chat Edit']);
    expect(heard.filter((input) => input.toolUseId === 'one')).toEqual([
        { toolUseId: 'one', toolName: 'Write', json: '', state: 'writing' },
        { toolUseId: 'one', toolName: 'Write', json: '{"a":', state: 'writing' },
        { toolUseId: 'one', toolName: 'Write', json: '{"a":1}', state: 'writing' },
        { toolUseId: 'one', toolName: 'Write', json: '{"a":1}', state: 'complete' }
    ]);
    expect(heard.findLast((input) => input.toolUseId === 'two')).toEqual({ toolUseId: 'two', toolName: 'Edit', json: '{}', state: 'complete' });
});

test('nothing of it reaches the thread, the clients or the disk, and a tool the host does not want is not heard', async () => {
    const chats = await working(followWrites);
    const items = structuredClone(chats.get('chat')?.thread.list());
    const count = events.length;
    say(started, half, { type: 'input.started', ref: 'two', name: 'Edit' }, { type: 'input.delta', ref: 'two', text: 'HALF' });

    expect(heard.map((input) => input.toolUseId)).toEqual(['one', 'one']);
    expect(events).toHaveLength(count);
    expect(chats.get('chat')?.thread.list()).toEqual(items);
    await chats.shutdown();
    expect(await stored()).toContain('chat');
    expect(await stored()).not.toContain('HALF');
});

test('a backend is asked for inputs only when the host has the hook', async () => {
    await working({});
    expect(launched).not.toHaveProperty('toolInputs');
    await core?.shutdown();
    await working(followWrites);
    expect(launched).toHaveProperty('toolInputs', true);
});

const ENDINGS: Record<string, (chats: ChatCore) => unknown> = {
    'the turn is stopped': (chats) => {
        say({ type: 'turn.done', state: 'aborted', costUsd: 0 });
        expect(chats.get('chat')?.info.activeTurnId).toBeNull();
    },
    'the process exits': () => say({ type: 'exit', exitCode: 1 }),
    'the connection breaks': () => say({ type: 'failed', message: 'gone', processAlive: true }),
    'the message starts over': () => say({ type: 'input.ended', ref: 'one', complete: false }),
    'the input is cut off at the token limit': () => say({ type: 'input.ended', ref: 'one', complete: true }),
    'the chat is ended': (chats) => chats.get('chat')?.end('Stopped'),
    'the chat is removed': (chats) => chats.kill('chat'),
    'the host goes down': (chats) => chats.shutdown()
};

test.each(Object.entries(ENDINGS))('a half-written input is told broken once when %s', async (_name, finish) => {
    const chats = await working(followWrites);
    say(started, half);
    await finish(chats);
    say({ type: 'input.delta', ref: 'one', text: ' late' }, { type: 'input.ended', ref: 'one', complete: true });

    expect(heard.slice(2)).toEqual([{ toolUseId: 'one', toolName: 'Write', json: '{"content":"HALF', state: 'broken' }]);
});

test('a host that throws does not end the turn', async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => undefined);

    try {
        const chats = await working({
            toolInputFor: () => () => {
                throw new Error('no page');
            }
        });

        say(started);
        expect(logged).toHaveBeenCalledTimes(1);
        expect(chats.get('chat')?.info.activeTurnId).not.toBeNull();
    } finally {
        logged.mockRestore();
    }
});

test('a Stop halfway a Write on Claude Code takes the input back', async () => {
    const watch = chatWatch();

    core = new ChatCore({
        providers: registryWith(['claude']),
        store: new ChatStore(home),
        attachments: new AttachmentStore(home),
        env: { HOME: home, PATH: '/bin' },
        spawn: inProcess(fakeClaude).spawn,
        hooks: {
            toolInputFor: () => (input) => {
                heard.push(input);
                watch.look();
            }
        }
    });
    await core.create({ chatId: 'chat', cwd: home });
    await core.send('chat', 'half a write');
    await watch.until(() => heard.at(-1)?.json.endsWith('Half') === true);
    core.cancel('chat', false, true);
    await watch.until(() => heard.at(-1)?.state !== 'writing');

    expect(heard.at(-1)).toEqual({ toolUseId: 'toolu_half', toolName: 'Write', json: '{"file_path": "a.md", "content": "Half', state: 'broken' });
});
