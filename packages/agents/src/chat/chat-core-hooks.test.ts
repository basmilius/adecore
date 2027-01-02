import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatEvent, ChatItem, Task } from '@adecore/agent-contracts';
import type { BackendHost, BackendLaunch } from '../backends/backend.ts';
import type { AgentEvent } from '../events.ts';
import { ProviderRegistry } from '../providers/registry.ts';
import { codexProvider } from '../testing/providers.ts';
import { AttachmentStore } from './attachment-store.ts';
import { ChatCore, type ChatCoreHooks } from './chat-core.ts';
import { idleProviders, info } from './chat-session.fixture.test.ts';
import { ChatStore } from './chat-store.ts';

let home: string;
let store: ChatStore;
let launches: BackendLaunch[];
let core: ChatCore | null;
let backendHost: BackendHost | null;

const providers = idleProviders({
    onLaunch: (launch, host) => {
        launches.push(launch);
        backendHost = host;
    }
});

function open(hooks: ChatCoreHooks = {}): ChatCore {
    core = new ChatCore({ providers, store, attachments: new AttachmentStore(home), env: { HOME: home, PATH: '/bin' }, hooks });

    return core;
}

function said(text: string): ChatItem {
    return { id: `user-${text}`, kind: 'user', createdAt: 1, turnId: null, text };
}

// The fake backend does no I/O, so a few event-loop turns drain what a send sets going.
async function settle(): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-core-hooks-'));
    store = new ChatStore(home);
    launches = [];
    core = null;
    backendHost = null;
});

afterEach(async () => {
    await core?.shutdown();
    await rm(home, { recursive: true, force: true });
});

describe('the hooks of ChatCore', () => {
    test('decide where a chat may start, what it starts on and whether lists show it', async () => {
        const chats = open({
            admit: async (_chatId, cwd) => {
                if (cwd !== home) {
                    throw new Error(`not a project: ${cwd}`);
                }
            },
            openingSelection: () => ({ model: 'claude-opus-5', options: {} }),
            runtimeModeFor: () => 'supervised',
            hiddenFor: (chatId) => chatId === 'hidden'
        });

        await expect(chats.create({ chatId: 'elsewhere', cwd: '/somewhere/else' })).rejects.toThrow('not a project: /somewhere/else');
        const info = await chats.create({ chatId: 'hidden', cwd: home, runtimeMode: 'full-access' });
        expect(info).toMatchObject({ hidden: true, runtimeMode: 'supervised', selection: { model: 'claude-opus-5' } });
        expect((await chats.create({ chatId: 'shown', cwd: home })).hidden).toBeUndefined();
    });

    test("reach the chat's CLI: what it is told, the folders it reads and its environment", async () => {
        const chats = open({
            instructionsFor: (chatId) => `You are the agent of ${chatId}.`,
            resumeNoteFor: () => 'Remember the brief.',
            foldersFor: () => ['/brand/kit'],
            envFor: (chatId, base) => ({ ...base, APP_CHAT: chatId })
        });

        await chats.create({ chatId: 'briefed', cwd: home });
        await chats.send('briefed', 'hello');
        await settle();

        expect(launches.at(-1)).toMatchObject({
            instructions: 'You are the agent of briefed.',
            resumeNote: 'Remember the brief.',
            folders: ['/brand/kit'],
            env: { APP_CHAT: 'briefed', PATH: '/bin' }
        });
    });

    test("tell the chat's CLI whether a task it gave still owes it a wake", async () => {
        let wakes: Array<Task['wake']> = ['sent', 'pending'];

        const task = (wake: Task['wake'], index: number): Task => ({
            id: `t${index}`,
            projectId: 'project',
            parentId: 'parent',
            childId: `child-${index}`,
            title: 'Fix it',
            prompt: 'fix it',
            status: wake === 'pending' ? 'open' : 'done',
            result: null,
            createdAt: 1,
            settledAt: null,
            wake
        });

        const chats = open({ taskRows: () => wakes.map(task) });
        await chats.create({ chatId: 'parent', cwd: home });
        await chats.send('parent', 'hello');
        await settle();
        const owesWake = launches.at(-1)?.owesWake;

        expect(owesWake?.()).toBe(true);
        wakes = ['sent', 'none'];
        expect(owesWake?.()).toBe(false);
    });

    test('run a chat without the configuration of its folder, or refuse a CLI that cannot', async () => {
        let trusted = false;
        const chats = open({ projectConfigFor: () => trusted });
        await chats.create({ chatId: 'untrusted', cwd: home });
        await chats.send('untrusted', 'hello');
        await settle();
        expect(launches.at(-1)).toMatchObject({ projectConfig: false });
        trusted = true;
        await chats.create({ chatId: 'trusted', cwd: home });
        await chats.send('trusted', 'hello');
        await settle();
        expect(launches.at(-1)?.projectConfig).toBeUndefined();
    });

    test('name the folder a chat keeps its memory in, and start its next turn in a new process once that changes', async () => {
        let folder: string | undefined = '/memory/one';
        const chats = open({ memoryFolderFor: () => folder });

        const say = async (text: string): Promise<void> => {
            await chats.send('remembers', text);
            await settle();
            backendHost!.onEvent({ type: 'turn.done', state: 'done', costUsd: 0 });
            await settle();
        };

        await chats.create({ chatId: 'remembers', cwd: home });
        await say('first');
        await say('second');
        expect(launches.map((launch) => launch.memoryFolder)).toEqual(['/memory/one']);

        folder = '/memory/two';
        await say('third');
        folder = undefined;
        await say('fourth');
        expect(launches.map((launch) => launch.memoryFolder)).toEqual(['/memory/one', '/memory/two', undefined]);
        expect('memoryFolder' in launches.at(-1)!).toBe(false);
    });

    test('leave the memory folder out for a CLI that is not Claude Code', async () => {
        core = new ChatCore({
            providers: idleProviders({ provider: codexProvider, onLaunch: (launch) => launches.push(launch) }),
            store,
            attachments: new AttachmentStore(home),
            env: { HOME: home, PATH: '/bin' },
            hooks: { memoryFolderFor: () => '/memory/one' }
        });

        await core.create({ chatId: 'other', cwd: home, provider: 'codex' });
        await core.send('other', 'hello');
        await settle();
        expect(launches).toHaveLength(1);
        expect('memoryFolder' in launches[0]!).toBe(false);
    });

    test('refuse the turn of a CLI that cannot ignore the configuration of its folder', async () => {
        const incapable = new ProviderRegistry({
            detect: async () => ({ installed: true, version: 'test' }),
            providers: [{ ...providers.get('claude'), ignoresProjectConfig: false }]
        });

        core = new ChatCore({
            providers: incapable,
            store,
            attachments: new AttachmentStore(home),
            env: { HOME: home, PATH: '/bin' },
            hooks: { projectConfigFor: () => false }
        });

        await core.create({ chatId: 'refused', cwd: home });
        const before = launches.length;
        await core.send('refused', 'hello');
        await settle();
        const items = core.attach('refused', 'client').items;
        expect(JSON.stringify(items)).toContain('cannot run without the configuration of its folder');
        expect(launches.length).toBe(before);
    });

    test('leave the configuration of the folder alone without the hook', async () => {
        const chats = open();
        await chats.create({ chatId: 'plain', cwd: home });
        await chats.send('plain', 'hello');
        await settle();
        expect(launches.at(-1)?.projectConfig).toBeUndefined();
    });

    test('hear a chat open and keep extras in its record', async () => {
        const opened: { chatId: string; stored: boolean }[] = [];

        const chats = open({
            opened: async (session, stored) => {
                opened.push({ chatId: session.id, stored: stored !== null });
            },
            recordExtras: () => ({ pinned: true })
        });

        await store.write('kept', info({ chatId: 'kept', cwd: home }), [said('before')]);
        await chats.create({ chatId: 'kept' });
        await chats.create({ chatId: 'fresh', cwd: home });

        expect(opened).toEqual([
            { chatId: 'kept', stored: true },
            { chatId: 'fresh', stored: false }
        ]);

        await chats.save('fresh');
        expect((await store.read('fresh'))?.extras).toEqual({ pinned: true });
    });

    test('run along with a clear and a removal, in their order', async () => {
        const calls: string[] = [];

        const chats = open({
            clearing: async (chatId) => {
                calls.push(`clearing ${chatId}`);
            },
            cleared: async (chatId) => {
                calls.push(`cleared ${chatId}`);
            },
            forgotten: (chatId) => {
                calls.push(`forgotten ${chatId}`);
            },
            removed: async (chatId, chat) => {
                calls.push(`removed ${chatId} with ${chat.items.length} items`);
            }
        });

        await store.write('chat-1', info({ chatId: 'chat-1', cwd: home }), [said('one'), said('two')]);
        await chats.create({ chatId: 'chat-1' });
        await chats.clear('chat-1');
        await store.write('chat-2', info({ chatId: 'chat-2', cwd: home }), [said('three')]);
        await chats.create({ chatId: 'chat-2' });
        await chats.kill('chat-2');
        expect(calls).toEqual(['clearing chat-1', 'cleared chat-1', 'forgotten chat-2', 'removed chat-2 with 1 items']);
    });

    test('see every event a chat sends, and the host can send a client one of its own', async () => {
        const seen: ChatEvent['type'][] = [];

        const chats = open({
            broadcasted: (_chatId, event) => {
                seen.push(event.type);
            }
        });

        const heard: AgentEvent[] = [];
        chats.subscribe('client-1', (event) => heard.push(event));
        await chats.create({ chatId: 'chat-1', cwd: home });
        chats.attach('chat-1', 'client-1');
        await chats.addNote('chat-1', 'info', 'A note from the host');
        expect(seen).toContain('item');
        chats.sendTo('client-1', { event: 'chat.subagentChanged', payload: { chatId: 'chat-1', toolUseId: 'task-1' } });
        expect(heard.at(-1)).toEqual({ event: 'chat.subagentChanged', payload: { chatId: 'chat-1', toolUseId: 'task-1' } });
    });

    test('mark a waiting message held by the limit until it is heard', async () => {
        const chats = open();
        await chats.create({ chatId: 'chat-1', cwd: home });
        await chats.addNote('chat-1', 'info', 'Lead sent a message: go on', { from: 'chat-2', title: 'Lead', text: 'go on', state: 'waiting' });
        const message = (): unknown => {
            const line = chats
                .get('chat-1')!
                .thread.list()
                .find((item) => item.kind === 'note' && item.message !== undefined);

            return line?.kind === 'note' ? line.message : undefined;
        };

        chats.get('chat-1')!.holdMessages([{ from: 'chat-2', text: 'go on' }]);
        expect(message()).toEqual({ from: 'chat-2', title: 'Lead', text: 'go on', state: 'waiting', limited: true });

        chats.get('chat-1')!.settleMessages([{ from: 'chat-2', text: 'go on' }], 'heard');
        expect(message()).toEqual({ from: 'chat-2', title: 'Lead', text: 'go on' });
    });

    test('a message heard in the turn it landed in joins that turn, one from before it stays above it', async () => {
        const chats = open();
        await chats.create({ chatId: 'chat-1', cwd: home });
        await chats.addNote('chat-1', 'info', 'Lead sent a message: before', { from: 'chat-2', title: 'Lead', text: 'before', state: 'waiting' });
        await chats.send('chat-1', 'start');
        await settle();
        await chats.addNote('chat-1', 'info', 'Lead sent a message: during', { from: 'chat-2', title: 'Lead', text: 'during', state: 'waiting' });

        const session = chats.get('chat-1')!;
        const turnOf = (text: string): string | null | undefined =>
            session.thread.list().find((item) => item.kind === 'note' && item.message?.text === text)?.turnId;

        expect(session.info.activeTurnId).not.toBeNull();
        expect(turnOf('during')).toBeNull();

        session.settleMessages(
            [
                { from: 'chat-2', text: 'before' },
                { from: 'chat-2', text: 'during' }
            ],
            'heard'
        );
        expect(turnOf('before')).toBeNull();
        expect(turnOf('during')).toBe(session.info.activeTurnId);
    });

    test('tell every client when a chat between turns starts or ends a command in the background', async () => {
        const chats = open();
        const heard: AgentEvent[] = [];
        chats.subscribe('client-1', (event) => heard.push(event));
        await chats.create({ chatId: 'chat-1', cwd: home });
        await chats.send('chat-1', 'start the dev server');
        await settle();
        backendHost!.onEvent({ type: 'turn.done', state: 'done', costUsd: 0 });

        const backgroundSaid = () =>
            heard.flatMap((event) => (event.event === 'chat.status' && event.payload.chatId === 'chat-1' ? [event.payload.info.background?.length ?? 0] : []));

        const before = backgroundSaid().length;
        backendHost!.onEvent({ type: 'background.started', taskId: 'b1', ref: null, monitor: false, description: 'Dev server' });
        backendHost!.onEvent({ type: 'background.ended', taskId: 'b1' });
        expect(backgroundSaid().slice(before)).toEqual([1, 0]);
    });

    test('tell every client that a turn failed while the host holds the chat for a person, and keep it on disk', async () => {
        const chats = open();
        const heard: AgentEvent[] = [];
        chats.subscribe('client-1', (event) => heard.push(event));
        await chats.create({ chatId: 'chat-1', cwd: home });
        await chats.send('chat-1', 'start');
        await settle();
        chats.holdForPerson('chat-1', 'card');
        heard.length = 0;
        backendHost!.onEvent({ type: 'turn.done', state: 'error', costUsd: 0, error: 'API Error: 500' });

        const said = heard.flatMap((event) => (event.event === 'chat.status' ? [event.payload.info] : [])).at(-1);
        expect(said).toMatchObject({ status: 'needs-you', failure: { kind: 'error' } });

        await chats.shutdown();
        expect((await store.read('chat-1'))?.info.failure).toEqual(said!.failure!);
    });

    test('a turn the host went down in ends in the words of the host', async () => {
        const chats = new ChatCore({
            providers,
            store,
            attachments: new AttachmentStore(home),
            onInterruptedRun: async () => false,
            hooks: { unownedReason: () => 'no project holds this chat any more' }
        });

        core = chats;

        await store.write('chat-1', info({ chatId: 'chat-1', cwd: home, agentSessionId: 'session-1', status: 'running', activeTurnId: 'turn-1' }), [
            { id: 'turn-1', kind: 'turn', createdAt: 1, turnId: 'turn-1', state: 'running', origin: 'user', endedAt: null, costUsd: 0 }
        ]);

        await chats.create({ chatId: 'chat-1' });

        const notes = chats
            .get('chat-1')!
            .thread.list()
            .filter((item) => item.kind === 'note');

        expect(notes.map((note) => (note.kind === 'note' ? note.text : ''))).toEqual([expect.stringContaining('no project holds this chat any more')]);
    });
});

describe('the hooks that stand in for a subclass', () => {
    test('opening hands the core the start the host planned, and the explicit payload is only a request', async () => {
        const chats = open({ opening: (payload) => ({ ...payload, cwd: home, runtimeMode: 'supervised' }) });

        expect(await chats.create({ chatId: 'planned', cwd: '/somewhere/else' })).toMatchObject({ cwd: home, runtimeMode: 'supervised' });
    });

    test('admitUi lets the host refuse a client before a link or a query is resolved', async () => {
        const asked: string[] = [];
        const chats = open({
            admitUi: async (chatId, clientId) => {
                asked.push(`${chatId}:${clientId}`);
                throw new Error('not here');
            }
        });
        await chats.create({ chatId: 'chat-1', cwd: home });

        await expect(chats.linkUi({ chatId: 'chat-1' } as never, 'client-1')).rejects.toThrow('not here');
        await expect(chats.queryUi({ chatId: 'chat-1' } as never, 'client-1')).rejects.toThrow('not here');
        expect(asked).toEqual(['chat-1:client-1', 'chat-1:client-1']);
    });

    test('deleted runs once a record nobody loaded is gone, and not for a loaded chat', async () => {
        const deleted: string[] = [];
        const chats = open({ deleted: async (chatId) => void deleted.push(chatId) });
        await chats.writeRecord('fork', info({ chatId: 'fork', cwd: home }), [said('copied')]);
        await chats.create({ chatId: 'loaded', cwd: home });

        expect(await chats.deleteRecord('loaded')).toBe(false);
        expect(await chats.deleteRecord('fork')).toBe(true);
        expect(deleted).toEqual(['fork']);
    });

    test('the app-server opened beside a chat runs the plain command of its provider, without what a launch adds', () => {
        const decorated = { ...codexProvider, launch: (launch: BackendLaunch) => ({ ...launch, command: [...launch.command, '--with-host'] }) };

        const chats = new ChatCore({
            providers: new ProviderRegistry({ providers: [decorated] }),
            store,
            attachments: new AttachmentStore(home),
            env: { HOME: home, PATH: '/bin' }
        });
        core = chats;

        expect(chats.threadProcess({ cwd: home, account: undefined, provider: 'codex' }).command).toEqual(codexProvider.command);
    });
});

describe('a record nobody loaded', () => {
    test('is written whole and taken back, and a loaded chat is left alone', async () => {
        const chats = open();
        await chats.writeRecord('fork', info({ chatId: 'fork', cwd: home }), [said('copied')], ['You are a fork.']);
        expect(await chats.hasStored('fork')).toBe(true);
        expect(await chats.readChat('fork')).toMatchObject({ items: [{ text: 'copied' }] });
        expect(await chats.deleteRecord('fork')).toBe(true);
        expect(await chats.hasStored('fork')).toBe(false);

        await chats.create({ chatId: 'loaded', cwd: home });
        await expect(chats.writeRecord('loaded', info({ chatId: 'loaded', cwd: home }), [])).rejects.toThrow('already loaded');
        expect(await chats.deleteRecord('loaded')).toBe(false);
        expect(chats.get('loaded')).toBeDefined();
    });

    test('that hands its CLI the earlier conversation keeps that owed across a load, so the loaded chat refuses to compact', async () => {
        const chats = open();
        await chats.writeRecord('fork', info({ chatId: 'fork', cwd: home }), [said('copied')], ['The conversation so far'], { historyOwed: true });
        expect(await store.read('fork')).toMatchObject({ preambles: ['The conversation so far'], historyOwed: true });

        await chats.create({ chatId: 'fork' });
        expect(chats.get('fork')!.historyOwed).toBe(true);
        expect(() => chats.compact('fork')).toThrow('has not handed its earlier conversation');
        expect(launches).toHaveLength(0);
    });

    test('a page of history needs no cursor for the newest one', async () => {
        const chats = open();
        await store.write('chat-1', info({ chatId: 'chat-1', cwd: home }), [said('one'), said('two'), said('three')]);
        await chats.create({ chatId: 'chat-1' });
        expect(chats.history('chat-1', undefined, 2).items.map((item) => (item.kind === 'user' ? item.text : ''))).toEqual(['two', 'three']);
    });
});

test('a host title policy reaches an open non-Codex chat without changing its backend', async () => {
    let policy: 'native' | 'generated' = 'native';
    const requests: string[] = [];
    core = new ChatCore({
        providers,
        store,
        attachments: new AttachmentStore(home),
        titlePolicy: (chatId, provider) => {
            expect([chatId, provider]).toEqual(['named', 'claude']);
            return policy;
        },
        nameChat: async (provider, input) => {
            requests.push(`${provider}/${input.prompt}`);
            return 'Chosen title';
        }
    });
    await core.create({ chatId: 'named', cwd: home });
    policy = 'generated';
    await core.send('named', 'Review this change');
    await settle();

    if (backendHost === null) {
        throw new Error('The chat did not start its backend');
    }

    backendHost.onEvent({ type: 'title', title: 'Native title' });
    backendHost.onEvent({ type: 'turn.done', state: 'done', costUsd: 0 });
    await settle();
    expect(core.list().find((chat) => chat.chatId === 'named')?.suggestedTitle).toBe('Chosen title');
    expect(requests).toEqual(['claude/Review this change']);
});
