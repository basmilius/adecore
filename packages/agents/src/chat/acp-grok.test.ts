import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAcpProvider } from '../providers/acp-provider.ts';
import { ModelCatalog } from '../providers/catalog.ts';
import { fakeAcpCapture } from '../testing/fake-acp-capture.ts';
import { watchAcp } from './acp-watch.fixture.test.ts';
import type { ChatCore } from './chat-core.ts';
import capture from './fixtures/grok-1.0.62-usage.json';

let home: string;
let core: ChatCore | null;

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-acp-grok-'));
    core = null;
});

afterEach(async () => {
    await core?.shutdown();
    await rm(home, { recursive: true, force: true });
});

test("fills the context meter from Grok's own count of the context, against the window its model names", async () => {
    const catalog = new ModelCatalog({
        defaultModel: 'grok-4.7',
        profiles: { agent: { options: [], contextWindowTokens: {} } },
        models: [{ slug: 'grok-4.7', name: 'Grok 4.7', profile: 'agent' }]
    });

    const provider = createAcpProvider({
        kind: 'grok',
        name: 'Grok',
        command: 'grok',
        args: ['agent', 'stdio'],
        catalog,
        modes: { supervised: ['default'] },
        accountProbe: false
    });

    const { chats, info, until } = watchAcp({ home, provider, agent: fakeAcpCapture(capture), version: '1.0.62' });
    core = chats;
    await chats.create({ chatId: 'grok', cwd: home, provider: 'grok' });
    await chats.send('grok', 'Reply with the single word ok.');
    await until(() => info()?.usage.turns === 1 && info()?.activeTurnId === null);

    // The window comes from the session that reported the models, after the chat began without one.
    expect(info()).toMatchObject({ selection: { model: 'grok-4.7' }, usage: { contextTokens: 21939, contextWindow: 256000 } });
});
