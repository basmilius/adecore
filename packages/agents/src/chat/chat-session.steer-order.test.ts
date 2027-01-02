import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentHost } from '../host/agent-host.ts';
import { fakeClaude } from '../testing/fake-claude.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { chatWatch } from './chat-session.fixture.test.ts';

let dataDir: string;
let host: AgentHost;
let until: ReturnType<typeof chatWatch>['until'];

beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'agents-steer-order-'));

    host = await AgentHost.open({
        dataDir,
        env: { HOME: dataDir, PATH: process.env.PATH },
        background: false,
        command: ['claude'],
        spawn: inProcess(fakeClaude).spawn
    });

    const watch = chatWatch();
    until = watch.until;
    watch.observe(host.chats);
    await host.chats.create({ chatId: 'lead', provider: 'claude', cwd: dataDir });
});

afterEach(async () => {
    await host.close();
    await rm(dataDir, { recursive: true, force: true });
});

test('a steer Claude reads after the answer it was writing stands below that answer, which is no final answer', async () => {
    const chat = host.chats.get('lead')!;
    const said = () => chat.thread.list().flatMap((item) => (item.kind === 'user' || item.kind === 'assistant' ? [item] : []));

    await host.chats.send('lead', 'hold answer: The parser is fixed.');
    await until(() => said().some((item) => item.kind === 'assistant' && item.streaming));
    expect(await host.chats.send('lead', 'also check the docs', { delivery: 'steer' })).toMatchObject({ queued: false });
    await until(() => chat.info.activeTurnId === null);

    expect(said().map((item) => [item.kind, item.text, item.kind === 'assistant' ? item.phase : null])).toEqual([
        ['user', 'hold answer: The parser is fixed.', null],
        ['assistant', 'The parser is fixed.', undefined],
        ['user', 'also check the docs', null],
        ['assistant', 'echo: also check the docs', 'final_answer']
    ]);
});
