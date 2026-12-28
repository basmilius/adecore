import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAcpProvider } from '../providers/acp-provider.ts';
import { ModelCatalog } from '../providers/catalog.ts';
import { fakeAcpWith, type FakeAcpOptions } from '../testing/fake-acp.ts';
import { watchAcp } from './acp-watch.fixture.test.ts';
import type { ChatCore } from './chat-core.ts';

let home: string;
let core: ChatCore | null;

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-acp-live-'));
    core = null;
});

afterEach(async () => {
    await core?.shutdown();
    await rm(home, { recursive: true, force: true });
});

/* A chat on a fake agent that offers `fake-small` and `fake-large` and the modes `ask`, `edit` and `yolo`. */
function open(options: FakeAcpOptions = {}) {
    const catalog = new ModelCatalog({
        defaultModel: 'fake-small',
        profiles: { agent: { options: [], contextWindowTokens: {} } },
        models: [
            { slug: 'fake-small', name: 'Fake small', profile: 'agent' },
            { slug: 'fake-large', name: 'Fake large', profile: 'agent' }
        ]
    });

    const provider = createAcpProvider({
        kind: 'grok',
        name: 'Fake',
        command: 'fake-acp',
        catalog,
        modes: { supervised: ['ask'], 'auto-accept-edits': ['edit'], 'full-access': ['yolo'] },
        accountProbe: false
    });

    const { chats, fake, info, items, until } = watchAcp({ home, provider, agent: fakeAcpWith(options), version: '0.0.1' });
    core = chats;

    const replies = (): string[] => items().flatMap((item) => (item.kind === 'assistant' ? [item.text] : []));

    const ask = async (text: string): Promise<void> => {
        const before = replies().length;
        await chats.send('chat-1', text);
        await until(() => info()?.activeTurnId === null && replies().length > before);
    };

    return { chats, fake, info, items, replies, ask };
}

test('a chat on an ACP agent changes its model and mode without a new process', async () => {
    const chat = open();
    await chat.chats.create({ chatId: 'chat-1', cwd: home, provider: 'grok', runtimeMode: 'supervised' });
    await chat.ask('mode?');
    expect(chat.replies().at(-1)).toBe('mode: ask, model: fake-small');
    chat.chats.configure({ chatId: 'chat-1', selection: { model: 'fake-large', options: {} }, runtimeMode: 'full-access' });
    await chat.ask('mode?');
    expect(chat.replies().at(-1)).toBe('mode: yolo, model: fake-large');
    expect(chat.fake.started).toHaveLength(1);
    expect(chat.info()).toMatchObject({ model: 'fake-large', effectiveRuntimeMode: 'full-access', permissionMode: 'yolo' });
});

test('a subagent an ACP agent runs in a session of its own is a thread under its row', async () => {
    const chat = open();
    await chat.chats.create({ chatId: 'chat-1', cwd: home, provider: 'grok', runtimeMode: 'full-access' });
    await chat.ask('delegate');
    const subagent = chat.items().find((item) => item.kind === 'subagent');
    expect(subagent).toMatchObject({ description: 'Look around', status: 'done', result: 'Found it.', background: false });
    const under = chat
        .items()
        .filter((item) => 'parentToolUseId' in item && item.parentToolUseId === (subagent?.kind === 'subagent' ? subagent.toolUseId : ''));
    expect(under.map((item) => item.kind)).toEqual(['tool', 'assistant']);
    expect(chat.replies()).toEqual(['Found it.', 'delegated']);
});
