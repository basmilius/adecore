import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatItem } from '@adecore/agent-contracts';
import { createAcpProvider, type AcpProviderSpec } from '../providers/acp-provider.ts';
import { createAntigravityProvider } from '../providers/acp-vendors.ts';
import { ModelCatalog } from '../providers/catalog.ts';
import { fakeAcpCapture } from '../testing/fake-acp-capture.ts';
import { fakeAcpWith } from '../testing/fake-acp.ts';
import { watchAcp } from './acp-watch.fixture.test.ts';
import type { ChatCore } from './chat-core.ts';
import copilotCapture from './fixtures/copilot-1.0.101-denied.json';
import grokCapture from './fixtures/grok-1.0.62-denied.json';

let home: string;
let core: ChatCore | null;
let opened = 0;

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-acp-denied-'));
    core = null;
});

afterEach(async () => {
    await core?.shutdown();
    await rm(home, { recursive: true, force: true });
});

const AGENTS = {
    grok: { name: 'Grok', command: 'grok', modes: { supervised: ['default'] }, version: '1.0.62', capture: grokCapture },
    copilot: {
        name: 'GitHub Copilot',
        command: 'copilot',
        modes: { supervised: ['https://agentclientprotocol.com/protocol/session-modes#agent'] },
        version: '1.0.101',
        capture: copilotCapture
    }
} as const;

/* A chat in supervised mode on a recorded turn whose one permission request is denied; `answers` holds what the agent was told. */
function open(kind: keyof typeof AGENTS, options: Partial<AcpProviderSpec> = {}) {
    const agent = AGENTS[kind];

    const catalog = new ModelCatalog({
        defaultModel: 'default',
        profiles: { agent: { options: [], contextWindowTokens: {} } },
        models: [{ slug: 'default', name: 'Default', profile: 'agent' }]
    });

    const provider = createAcpProvider({
        kind,
        name: agent.name,
        command: agent.command,
        catalog,
        model: (selection) => (selection.model === 'default' ? null : selection.model),
        modes: agent.modes,
        accountProbe: false,
        ...options
    });

    const answers: unknown[] = [];
    const { chats, info, items, until } = watchAcp({ home, provider, agent: fakeAcpCapture(agent.capture, answers), version: agent.version });
    core = chats;
    const chatId = `${kind}-${++opened}`;

    const run = async (): Promise<void> => {
        await chats.create({ chatId, cwd: home, provider: kind, runtimeMode: 'supervised' });
        await chats.send(chatId, 'Create probe.txt.');
        await until(() => items().some((item) => item.kind === 'approval' && item.decision === 'pending'));
        const approval = items().find((item) => item.kind === 'approval');
        chats.approve(chatId, approval?.kind === 'approval' ? approval.requestId : '', 'deny');
        await until(() => info()?.activeTurnId === null && items().some((item) => item.kind === 'turn' && item.state !== 'running'));
    };

    return { run, answers, info, items };
}

function tools(items: ChatItem[]) {
    return items.flatMap((item) => (item.kind === 'tool' ? [{ name: item.name, state: item.state, changes: item.changes }] : []));
}

test('a Grok turn that ends on a denied call ends as done, with the text it streamed before the call', async () => {
    const chat = open('grok');
    await chat.run();
    expect(chat.answers).toEqual([{ outcome: { outcome: 'selected', optionId: 'reject-once' } }]);
    const items = chat.items();
    expect(items.filter((item) => item.kind === 'turn').map((item) => item.state)).toEqual(['done']);
    expect(items.flatMap((item) => (item.kind === 'assistant' ? [item.text] : []))).toEqual(['Ik maak `probe.txt` aan.']);
    expect(items.flatMap((item) => (item.kind === 'approval' ? [item.decision] : []))).toEqual(['deny']);
    expect(tools(items)).toEqual([{ name: 'Change', state: 'error', changes: undefined }]);
});

test('a call Copilot was denied shows as a failed call without its diff, and its cancellation line stays out of the thread', async () => {
    const chat = open('copilot');
    await chat.run();
    expect(chat.answers).toEqual([{ outcome: { outcome: 'selected', optionId: 'reject_once' } }]);
    const items = chat.items();
    expect(items.filter((item) => item.kind === 'turn').map((item) => item.state)).toEqual(['done']);
    expect(items.flatMap((item) => (item.kind === 'assistant' ? [item.text] : []))).toEqual(['I will create probe.txt in the current folder.']);
    expect(tools(items)).toEqual([{ name: 'Change', state: 'error', changes: undefined }]);
});

test("leaves naming the chat to the host and takes Grok's own session titles only when the spec asks", async () => {
    const plain = open('grok');
    await plain.run();
    expect(plain.info()?.suggestedTitle).toBeUndefined();
    await core?.shutdown();
    core = null;
    const adopting = open('grok', { adoptTitles: true });
    await adopting.run();
    expect(adopting.info()?.suggestedTitle).toBe('Create probe.txt containing word hi');
});

test('an Antigravity chat on a machine where no browser opens asks for a sign-in with `agy acp --login`', async () => {
    const { chats, items, until } = watchAcp({
        home,
        provider: createAntigravityProvider(),
        agent: fakeAcpWith({ authMethod: 'oauth-personal', noBrowser: true, version: '1.5.15' }),
        version: '1.5.15'
    });

    core = chats;
    await chats.create({ chatId: 'antigravity-1', cwd: home, provider: 'antigravity', runtimeMode: 'supervised' });
    await chats.send('antigravity-1', 'hello');
    await until(() => items().some((item) => item.kind === 'note' && item.level === 'error'));
    const note = items().find((item) => item.kind === 'note' && item.level === 'error');

    expect(note?.kind === 'note' ? note.text : '').toStartWith('Antigravity is not signed in. authenticate failed: No browser is available here');
    expect(note?.kind === 'note' ? note.text : '').toEndWith('Run `agy acp --login` in a terminal on this machine, then send your message again.');
});
