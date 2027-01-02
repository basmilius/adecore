import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatItem } from '@adecore/agent-contracts';
import type { BackendEvent, BackendHost, ChatBackend, TurnInput } from '../backends/backend.ts';
import { ProviderRegistry } from '../providers/registry.ts';
import { claudeProvider } from '../testing/providers.ts';
import { AttachmentStore } from './attachment-store.ts';
import type { BackendRunner, CarriedBackend } from './backend-runner.ts';
import { ChatCore } from './chat-core.ts';
import { ChatStore } from './chat-store.ts';

/* A CLI that lives in the test, so it outlives the core that started it. */
class OutsideCli {
    readonly sent: TurnInput[] = [];
    readonly answered: string[] = [];
    state: unknown = null;
    ended = false;
    private host: BackendHost | null = null;
    private missed: BackendEvent[] = [];

    say(event: BackendEvent): void {
        if (this.host === null) {
            this.missed.push(event);
        } else {
            this.host.onEvent(event);
        }
    }

    /* What was missed comes later, as over a socket. */
    listen(host: BackendHost): void {
        queueMicrotask(() => {
            this.host = host;
            this.missed.splice(0).forEach((event) => host.onEvent(event));
        });
    }

    backend(): ChatBackend {
        const end = (): void => {
            this.ended = true;
        };

        return {
            acknowledgesTurns: true,
            running: true,
            pid: 7,
            start: async () => undefined,
            sendTurn: (input) => {
                this.sent.push(input);
            },
            compact: () => undefined,
            interrupt: () => undefined,
            respondApproval: (requestId) => {
                this.answered.push(requestId);

                return true;
            },
            respondQuestion: () => false,
            handOver: (state) => {
                this.state = JSON.parse(JSON.stringify(state));
                this.host = null;

                return true;
            },
            stop: end,
            dispose: async () => end()
        };
    }
}

class OutsideRunner implements BackendRunner {
    readonly started: OutsideCli[] = [];
    left = new Map<string, OutsideCli>();

    create(_chat: unknown, _launch: unknown, host: BackendHost): ChatBackend {
        const cli = new OutsideCli();
        this.started.push(cli);
        cli.listen(host);

        return cli.backend();
    }

    handsOver(): boolean {
        return true;
    }

    carriedChats(): readonly string[] {
        return [...this.left.keys()];
    }

    carried(chatId: string): CarriedBackend | null {
        const cli = this.left.get(chatId);
        this.left.delete(chatId);

        return cli === undefined
            ? null
            : {
                  state: cli.state,
                  adopt: (_calls, host) => {
                      cli.listen(host);

                      return cli.backend();
                  },
                  drop: () => {
                      cli.ended = true;
                  }
              };
    }
}

let home: string;

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-hand-over-'));
});

afterEach(() => rm(home, { recursive: true, force: true }));

const providers = new ProviderRegistry({ detect: async () => ({ installed: true, version: 'test' }), providers: [claudeProvider] });

function coreOn(runner: OutsideRunner): ChatCore {
    return new ChatCore({ attachments: new AttachmentStore(home), store: new ChatStore(home), providers, runner });
}

async function settled(): Promise<void> {
    for (let i = 0; i < 5; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

/* A chat in its first turn, whose CLI took the prompt. */
async function working(core: ChatCore, runner: OutsideRunner): Promise<OutsideCli> {
    await core.create({ chatId: 'chat', cwd: home });
    core.require('chat').send('Build it');
    const { promise, resolve } = Promise.withResolvers<TurnInput>();
    const poll = (): void => {
        const input = runner.started.at(0)?.sent.at(0);

        if (input === undefined) {
            setImmediate(poll);
        } else {
            resolve(input);
        }
    };
    poll();
    const input = await promise;
    const cli = runner.started[0]!;
    cli.say({ type: 'turn.accepted', promptId: input.promptId! });
    cli.say({ type: 'session', agentSessionId: 'session', model: null });

    return cli;
}

function rows(core: ChatCore, kind: ChatItem['kind']): ChatItem[] {
    return core
        .require('chat')
        .thread.list()
        .filter((item) => item.kind === kind);
}

test('a turn goes on in the next core where the last one left it, with what its CLI said in between', async () => {
    const runner = new OutsideRunner();
    const first = coreOn(runner);
    const cli = await working(first, runner);
    cli.say({ type: 'thinking.delta', ref: 'think', text: 'Let me ' });
    cli.say({ type: 'tool.started', ref: 'call', name: 'Bash', input: { command: 'make' }, parentRef: null });
    cli.say({ type: 'text.delta', ref: 'reply', text: 'Half of ' });
    cli.say({ type: 'approval.requested', requestId: 'ask', ref: null, toolName: 'Write', input: {}, description: null, canAllowAlways: false });
    const before = first
        .require('chat')
        .thread.list()
        .map((item) => item.id);
    expect(first.outlivesHost('chat')).toBe(true);
    await first.shutdown();
    expect(cli.ended).toBe(false);

    runner.left.set('chat', cli);
    cli.say({ type: 'text.delta', ref: 'reply', text: 'a sentence' });
    cli.say({ type: 'tool.done', ref: 'call', output: 'made', state: 'done' });

    const next = coreOn(runner);
    await next.recoverInterrupted();
    await settled();
    expect(
        next
            .require('chat')
            .thread.list()
            .map((item) => item.id)
    ).toEqual(before);
    expect(rows(next, 'tool')).toMatchObject([{ state: 'done' }]);
    expect(rows(next, 'assistant')).toMatchObject([{ text: 'Half of a sentence', streaming: true }]);
    expect(rows(next, 'approval')).toMatchObject([{ decision: 'pending' }]);
    expect(rows(next, 'note')).toEqual([]);

    expect(next.require('chat').approve('ask', 'allow')).toBe(true);
    expect(cli.answered).toEqual(['ask']);
    cli.say({ type: 'turn.done', state: 'done', costUsd: 1 });
    expect(next.require('chat').info).toMatchObject({ status: 'idle', activeTurnId: null, running: true });
    expect(rows(next, 'turn')).toMatchObject([{ state: 'done' }]);
    await next.shutdown();
});

test('an idle CLI ends with its host, and so does one whose prompt was not taken yet', async () => {
    const runner = new OutsideRunner();
    const core = coreOn(runner);
    const cli = await working(core, runner);
    cli.say({ type: 'turn.done', state: 'done', costUsd: 0 });
    expect(core.outlivesHost('chat')).toBe(false);

    core.require('chat').send('And then');
    expect(core.outlivesHost('chat')).toBe(false);
    await core.shutdown();
    expect(cli.ended).toBe(true);
    expect(cli.state).toBeNull();
});

test('a chat left by a version it cannot read ends that CLI and closes the turn', async () => {
    const runner = new OutsideRunner();
    const first = coreOn(runner);
    const cli = await working(first, runner);
    await first.shutdown();
    runner.left.set('chat', cli);
    cli.state = { version: 0 };

    const next = coreOn(runner);
    await next.recoverInterrupted();
    expect(cli.ended).toBe(true);
    expect(rows(next, 'turn')).toMatchObject([{ state: 'aborted' }]);
    await next.shutdown();
});

test('a CLI left for a chat that is gone is ended', async () => {
    const runner = new OutsideRunner();
    const cli = new OutsideCli();
    runner.left.set('gone', cli);
    const core = coreOn(runner);
    await core.takeUpCarried();
    expect(cli.ended).toBe(true);
    expect(core.list()).toEqual([]);
});

test('a host that closes while it loads the chat leaves the CLI for the next one', async () => {
    const runner = new OutsideRunner();
    const first = coreOn(runner);
    const cli = await working(first, runner);
    await first.shutdown();
    runner.left.set('chat', cli);

    const closing = coreOn(runner);
    const loading = closing.create({ chatId: 'chat' });
    await closing.shutdown();
    await expect(loading).rejects.toMatchObject({ code: 'host-closing' });
    expect(cli.ended).toBe(false);
});
