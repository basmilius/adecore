import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatInfo, ChatItem } from '@adecore/agent-contracts';
import type { AgentEvent } from '../events.ts';
import { createAcpProvider } from '../providers/acp-provider.ts';
import { ModelCatalog } from '../providers/catalog.ts';
import { ProviderRegistry } from '../providers/registry.ts';
import { fakeAcpWith, type FakeAcpOptions } from '../testing/fake-acp.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { AttachmentStore } from './attachment-store.ts';
import { ChatCore } from './chat-core.ts';
import { ChatStore } from './chat-store.ts';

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

    const fake = inProcess(fakeAcpWith(options));
    const providers = new ProviderRegistry({ detect: async () => ({ installed: true, version: '0.0.1' }), providers: [provider] });
    const chats = new ChatCore({ providers, store: new ChatStore(home), attachments: new AttachmentStore(home), env: { HOME: home }, spawn: fake.spawn });
    core = chats;
    let info: ChatInfo | null = null;
    const items = new Map<string, ChatItem>();
    const waiters: Array<() => void> = [];

    chats.observe((event: AgentEvent) => {
        if (event.event === 'chat.event') {
            const chatEvent = event.payload.event;

            if (chatEvent.type === 'info') {
                info = chatEvent.info;
            } else if (chatEvent.type === 'item') {
                items.set(chatEvent.item.id, chatEvent.item);
            }
        }

        for (const wake of waiters.splice(0)) {
            wake();
        }
    });

    const until = async (done: () => boolean): Promise<void> => {
        while (!done()) {
            await new Promise<void>((resolve) => waiters.push(resolve));
        }
    };

    const replies = (): string[] => [...items.values()].flatMap((item) => (item.kind === 'assistant' ? [item.text] : []));

    const ask = async (text: string): Promise<void> => {
        const before = replies().length;
        await chats.send('chat-1', text);
        await until(() => info?.activeTurnId === null && replies().length > before);
    };

    return { chats, fake, info: () => info, items: () => [...items.values()], replies, ask };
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
