import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatInfo, ChatItem } from '@adecore/agent-contracts';
import { AgentHost } from '../host/agent-host.ts';
import { fakeClaude } from '../testing/fake-claude.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { fakeCodexWith } from '../testing/fake-codex.ts';
import { chatWatch } from './chat-session.fixture.test.ts';

test('a Claude /clear moves the chat to the new conversation, with an empty context and no goal, and a resume takes it up', async () => {
    const home = await mkdtemp(join(tmpdir(), 'adecore-clear-'));
    const claude = inProcess(fakeClaude);
    const host = await AgentHost.open({
        dataDir: home,
        env: { HOME: home, PATH: process.env.PATH },
        background: false,
        command: ['claude'],
        spawn: claude.spawn
    });
    const chats = host.chats;
    const { observe, until } = chatWatch();
    observe(chats);
    const info = (): ChatInfo => chats.get('chat')!.info;

    const turn = async (text: string, done: (info: ChatInfo) => boolean = () => true): Promise<void> => {
        await chats.send('chat', text);
        await until(() => info().activeTurnId === null && (info().queue ?? []).length === 0 && done(info()));
    };

    try {
        await chats.create({ chatId: 'chat', provider: 'claude', cwd: home });
        await turn('/goal ship it');
        await turn('hello');
        const before = info();
        expect(before.goal).toMatchObject({ objective: 'ship it' });
        expect(before.usage.contextTokens).toBeGreaterThan(0);

        await turn('/clear', (current) => current.agentSessionId !== before.agentSessionId);
        const after = info();
        expect(after.usage.contextTokens).toBe(0);
        expect(after.goal ?? null).toBeNull();

        await chats.restart('chat');
        await turn('again');
        expect(claude.started.at(-1)!.argv).toContain(`--resume=${after.agentSessionId}`);
    } finally {
        await host.close();
        await rm(home, { recursive: true, force: true });
    }
});

test('a clear lets go of a message held for a new Codex thread, so the cleared chat keeps its own', async () => {
    const home = await mkdtemp(join(tmpdir(), 'adecore-clear-'));
    const rejected = new Set<string>();
    const codex = inProcess(fakeCodexWith({ rejectsHistory: rejected }));

    const host = await AgentHost.open({
        dataDir: home,
        env: { HOME: home, PATH: process.env.PATH },
        background: false,
        command: ['claude'],
        codexCommand: ['codex'],
        spawn: codex.spawn
    });

    const chats = host.chats;
    const { observe, until } = chatWatch();
    observe(chats);

    const items = (): ChatItem[] => chats.get('chat')!.thread.list();

    const turn = async (text: string): Promise<void> => {
        await chats.send('chat', text);
        await until(() => chats.get('chat')!.info.activeTurnId === null);
    };

    try {
        await chats.create({ chatId: 'chat', provider: 'codex', cwd: home });
        await turn('the lexer reads tabs wrong\nserve');
        rejected.add(chats.get('chat')!.info.agentSessionId!);
        await chats.send('chat', 'fix it');
        await until(() => items().some((item) => item.kind === 'note' && item.text.includes('background work of the old session')));

        await chats.clear('chat', true);
        await turn('hello');
        const launches = codex.started.length;
        const sessionId = chats.get('chat')!.info.agentSessionId;
        expect(sessionId).not.toBeNull();

        await turn('again');
        expect(codex.started).toHaveLength(launches);
        expect(chats.get('chat')!.info.agentSessionId).toBe(sessionId);
        expect(items().filter((item) => item.kind === 'note')).toEqual([]);
    } finally {
        await host.close();
        await rm(home, { recursive: true, force: true });
    }
});
