import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatInfo, ChatItem } from '@adecore/agent-contracts';
import { AgentHost } from '../host/agent-host.ts';
import { fakeClaude } from '../testing/fake-claude.ts';
import { inProcess, type InProcessCli } from '../testing/fake-cli.ts';
import { claudeProjectSlug } from './claude-transcript.ts';

let home: string;
let claude: InProcessCli;
let host: AgentHost;
let waiting: Array<() => void>;

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-transcript-'));
    claude = inProcess(fakeClaude);
    host = await AgentHost.open({
        dataDir: home,
        env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH },
        background: false,
        command: ['claude'],
        spawn: claude.spawn
    });
    waiting = [];
    host.chats.observe(() => queueMicrotask(() => waiting.splice(0).forEach((look) => look())));
    await host.chats.create({ chatId: 'chat', provider: 'claude', cwd: home });
});

afterEach(async () => {
    await host.close();
    await rm(home, { recursive: true, force: true });
});

function info(): ChatInfo {
    return host.chats.get('chat')!.info;
}

// Looked at after every chat event; no clock is involved.
function until(done: (current: ChatInfo) => boolean): Promise<void> {
    return new Promise((resolve) => {
        const look = (): void => {
            if (done(info())) {
                resolve();
            } else {
                waiting.push(look);
            }
        };

        look();
    });
}

async function turn(text: string): Promise<void> {
    await host.chats.send('chat', text);
    await until((current) => current.activeTurnId === null && (current.queue ?? []).length === 0);
}

/* Appends lines to the session's transcript as Claude Code writes them. */
async function written(...lines: Array<{ type: 'user' | 'assistant'; uuid: string }>): Promise<void> {
    const dir = join(home, '.claude', 'projects', claudeProjectSlug(home));
    await mkdir(dir, { recursive: true });
    const text = lines.map((line) => JSON.stringify({ ...line, sessionId: info().agentSessionId, message: { role: line.type, content: 'words' } }));
    await appendFile(join(dir, `${info().agentSessionId}.jsonl`), `${text.join('\n')}\n`);
}

function lastTurn(): ChatItem | undefined {
    return host.chats
        .history('chat')
        .items.filter((item) => item.kind === 'turn')
        .at(-1);
}

/* What the last turn streamed, written to the transcript the way the running process would. */
async function wroteLastTurn(): Promise<void> {
    const last = lastTurn();
    const uuid = last?.kind === 'turn' ? last.native?.lastUuid : undefined;
    expect(uuid).toBeString();
    await written({ type: 'user', uuid: `prompt-${uuid}` }, { type: 'assistant', uuid: uuid! });
}

test('a turn after a terminal resume added to the session starts a new process that resumes it', async () => {
    await turn('hello');
    await wroteLastTurn();
    await written({ type: 'user', uuid: 'terminal-prompt' }, { type: 'assistant', uuid: 'terminal-reply' });

    await turn('again');
    expect(claude.started).toHaveLength(2);
    expect(claude.started.at(-1)!.argv).toContain(`--resume=${info().agentSessionId}`);
});

test('a transcript that grew only by what the process streamed keeps the process', async () => {
    await turn('hello');
    await wroteLastTurn();
    await turn('again');
    await wroteLastTurn();

    await turn('once more');
    expect(claude.started).toHaveLength(1);
});

test('a process with a background command running keeps it, whatever the transcript gained', async () => {
    await turn('background bash: late');
    expect(info().background ?? []).not.toHaveLength(0);
    await wroteLastTurn();
    await written({ type: 'user', uuid: 'terminal-prompt' }, { type: 'assistant', uuid: 'terminal-reply' });

    await turn('again');
    expect(claude.started).toHaveLength(1);
    expect(lastTurn()).toMatchObject({ state: 'done' });
});
