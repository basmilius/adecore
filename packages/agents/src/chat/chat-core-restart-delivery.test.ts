import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BackendHost, ChatBackend, TurnInput } from '../backends/backend.ts';
import { CODEX_REJECTED_HISTORY } from '../backends/codex-protocol.ts';
import { ProviderRegistry } from '../providers/registry.ts';
import { claudeProvider } from '../testing/providers.ts';
import { AttachmentStore } from './attachment-store.ts';
import { ChatCore, type ChatCoreOptions } from './chat-core.ts';
import { flush } from './chat-session.fixture.test.ts';
import type { ChatSession } from './chat-session.ts';
import { ChatStore } from './chat-store.ts';

const PNG = { name: 'shot.png', mime: 'image/png', data: Buffer.from('png bytes').toString('base64') };

let home: string;
let cores: ChatCore[];

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-restart-delivery-'));
    cores = [];
});

afterEach(async () => {
    await Promise.all(cores.map((core) => core.shutdown()));
    await rm(home, { recursive: true, force: true });
});

/* A host over the test's folder, so the one booted after a `shutdown` is the machine after a restart. Its CLI does only what the test says. */
function boot(options: Partial<ChatCoreOptions> = {}, start: () => Promise<void> = async () => undefined) {
    const sent: TurnInput[] = [];
    let host: BackendHost | null = null;

    const backend: ChatBackend = {
        acknowledgesTurns: true,
        running: true,
        pid: null,
        start,
        sendTurn: (input) => {
            sent.push(input);
        },
        steerTurn: () => new Promise(() => undefined),
        compact: () => undefined,
        interrupt: () => undefined,
        respondApproval: () => false,
        respondQuestion: () => false,
        stop: () => undefined,
        dispose: async () => undefined
    };

    const attachments = new AttachmentStore(home);

    const core = new ChatCore({
        attachments,
        store: new ChatStore(home, { attachments }),
        providers: new ProviderRegistry({
            detect: async () => ({ installed: true, version: 'test' }),
            providers: [
                {
                    ...claudeProvider,
                    createBackend: (_launch, made) => {
                        host = made;

                        return backend;
                    }
                }
            ]
        }),
        onInterruptedRun: async () => true,
        ...options
    });

    cores.push(core);

    const event: BackendHost['onEvent'] = (said) => host!.onEvent(said);

    return {
        core,
        sent,
        event,
        chat: (): ChatSession => core.get('chat')!,
        /* The CLI takes the last prompt and answers it. */
        finishTurn: () => {
            event({ type: 'turn.accepted', promptId: sent.at(-1)!.promptId! });
            event({ type: 'turn.done', state: 'done', costUsd: 0 });
        }
    };
}

/* A chat that finished one turn, so it has a session to resume. */
async function talked(options: Partial<ChatCoreOptions> = {}) {
    const run = boot(options);
    await run.core.create({ chatId: 'chat', provider: 'claude', cwd: home });
    await run.core.send('chat', 'fix the lexer');
    await run.core.persisted('chat');
    await flush();
    run.event({ type: 'session', agentSessionId: 'session-1', model: 'haiku', permissionMode: 'default' });
    run.finishTurn();

    return run;
}

function userTexts(session: ChatSession): string[] {
    return session.thread.list().flatMap((item) => (item.kind === 'user' ? [item.text] : []));
}

/* Lets the writes of a chat land and its prompt go out, without a clock. */
async function drained(core: ChatCore): Promise<void> {
    await core.persisted('chat');
    await flush();
}

describe('a turn the host went down in', () => {
    test('gets its own prompt again, with its files and notes, when the CLI never took it', async () => {
        const first = await talked({
            hooks: { promptNotesFor: () => ({ next: (brief) => ({ shown: [], heard: brief === undefined ? [] : [brief] }), reset: () => undefined }) }
        });

        const { turnId } = await first.core.send('chat', 'now the parser', { mentions: ['src/parser.ts'], brief: 'Keep it short.' }, [PNG]);
        await drained(first.core);
        expect(first.sent).toHaveLength(2);
        await first.core.shutdown();

        const second = boot();
        await second.core.recoverInterrupted();
        await second.core.resumeRun('chat', turnId, 2);
        expect(second.sent).toEqual([
            expect.objectContaining({
                text: 'now the parser',
                preamble: 'Keep it short.',
                mentions: ['src/parser.ts'],
                attachments: [expect.objectContaining({ name: 'shot.png' })]
            })
        ]);
        expect(userTexts(second.chat())).toEqual(['fix the lexer', 'now the parser']);
        // The person never saw the brief, and the restart does not show it to them.
        expect(
            second
                .chat()
                .thread.list()
                .some((item) => item.kind === 'note' && item.text.includes('Keep it short.'))
        ).toBe(false);

        second.event({ type: 'turn.accepted', promptId: second.sent[0]!.promptId! });
        expect(second.chat().thread.get(turnId)).not.toHaveProperty('deliveryPending', true);
    });

    test('gets its own prompt again when it was the first of its chat', async () => {
        const first = boot({}, () => new Promise(() => undefined));
        await first.core.create({ chatId: 'chat', provider: 'claude', cwd: home });
        const { turnId } = await first.core.send('chat', 'fix the lexer');
        await first.core.shutdown();

        const second = boot();
        await second.core.recoverInterrupted();
        await second.core.resumeRun('chat', turnId, 2);
        expect(second.sent.map((input) => input.text)).toEqual(['fix the lexer']);
    });

    test.each([
        ['had gone out in a new session', false],
        ['still waited for the background work of the old one', true]
    ])('gets its own prompt again, behind the thread as text, when the API refused the history and it %s', async (_shape, held) => {
        const first = await talked();

        if (held) {
            first.event({ type: 'task.started', ref: 'agent', description: 'Read the docs', subagentType: null, prompt: null, background: true });
        }

        const { turnId } = await first.core.send('chat', 'now the parser', { brief: 'Keep it short.' });
        await drained(first.core);
        first.event({ type: 'turn.accepted', promptId: first.sent.at(-1)!.promptId! });
        first.event({ type: 'turn.done', state: 'error', costUsd: 0, code: CODEX_REJECTED_HISTORY, error: 'refused' });
        await drained(first.core);
        expect(first.sent).toHaveLength(held ? 2 : 3);
        await first.core.shutdown();

        const second = boot();
        await second.core.recoverInterrupted();
        await second.core.resumeRun('chat', turnId, 2);
        expect(second.sent.map((input) => input.text)).toEqual(['now the parser']);
        expect(second.sent[0]!.preamble!.split('fix the lexer')).toHaveLength(2);
        expect(second.sent[0]!.preamble).toContain('Keep it short.');
        expect(second.chat().historyOwed).toBe(true);

        second.finishTurn();
        expect(second.chat().historyOwed).toBe(false);
        expect(second.chat().thread.get(turnId)).toMatchObject({ state: 'done' });
    });

    test.each([
        ['said it took the prompt', (run: ReturnType<typeof boot>) => run.event({ type: 'turn.accepted', promptId: run.sent.at(-1)!.promptId! })],
        [
            'went to work without a word about the prompt',
            (run: ReturnType<typeof boot>) => run.event({ type: 'tool.started', ref: 'push', name: 'Bash', input: { command: 'git push' }, parentRef: null })
        ]
    ])('is told to go on when the CLI %s, and to look before it repeats its last step', async (_shape, take) => {
        const first = await talked();
        const { turnId } = await first.core.send('chat', 'now the parser');
        await drained(first.core);
        take(first);
        await first.core.shutdown();

        const second = boot();
        await second.core.recoverInterrupted();
        await second.core.resumeRun('chat', turnId, 2);
        expect(second.sent).toHaveLength(1);
        expect(second.sent[0]!.text).toContain('Continue where you left off');
        expect(second.sent[0]!.text).toContain('check that before you repeat');
    });
});

describe('a message that waited when the host went down', () => {
    test('pauses the queue when no turn is taken up again', async () => {
        const first = await talked();
        await first.core.send('chat', 'now the parser');
        await first.core.send('chat', 'then the tests');
        await first.core.shutdown();

        const second = boot({ onInterruptedRun: async () => false });
        await second.core.recoverInterrupted();
        expect(second.chat().info).toMatchObject({ status: 'idle', activeTurnId: null, queuePaused: true });
        expect(second.chat().info.queue?.map((message) => message.text)).toEqual(['then the tests']);
        expect(second.sent).toEqual([]);
    });

    test('goes out once a host that holds the chat again while it loads lets go', async () => {
        const first = await talked();
        first.chat().beginRelocate();
        await first.core.send('chat', 'now the parser');
        await first.core.shutdown();

        const second = boot({ hooks: { opened: async (session) => session.beginRelocate() } });
        await second.core.recoverInterrupted();
        await second.core.create({ chatId: 'chat' });
        expect(second.chat().info.queuePaused).not.toBe(true);
        expect(second.sent).toEqual([]);

        second.chat().endRelocate();
        await drained(second.core);
        expect(second.sent.map((input) => input.text)).toEqual(['now the parser']);
    });

    test('keeps the pause when the chat moves only after it loaded', async () => {
        const first = await talked();
        await first.core.send('chat', 'now the parser');
        await first.core.send('chat', 'then the tests');
        await first.core.shutdown();

        const second = boot({ onInterruptedRun: async () => false });
        await second.core.recoverInterrupted();
        second.chat().beginRelocate();
        second.chat().endRelocate();
        expect(second.chat().info.queuePaused).toBe(true);
        expect(second.sent).toEqual([]);
    });

    test('goes out by itself once the subagent it waited for is gone, and tells the agent so', async () => {
        const first = await talked();
        first.event({ type: 'task.started', ref: 'agent', description: 'Read the docs', subagentType: null, prompt: null, background: true });
        first.core.configure({ chatId: 'chat', runtimeMode: 'supervised' });
        expect((await first.core.send('chat', 'now the parser')).queued).toBe(true);
        expect(first.chat().info.queueHeld).toBeDefined();
        await first.core.shutdown();

        const second = boot();
        await second.core.recoverInterrupted();
        await drained(second.core);
        expect(second.sent.map((input) => input.text)).toEqual(['now the parser']);
        expect(second.sent[0]!.preamble).toContain('subagent "Read the docs"');
        expect(second.chat().info.queue).toEqual([]);
        expect(second.chat().info.queueHeld).toBeUndefined();
    });
});

describe('a send repeated under its request id after a restart', () => {
    test('is known while the message still waits on the answer to its steer', async () => {
        const first = await talked();
        const running = await first.core.send('chat', 'now the parser');
        await drained(first.core);
        first.event({ type: 'turn.accepted', promptId: first.sent.at(-1)!.promptId! });
        void first.core.send('chat', 'and the tests', { delivery: 'steer' }, [], 'request-1');
        await flush();
        const waiting = first.chat().info.queue![0]!;
        await first.core.shutdown();

        const second = boot();
        await second.core.recoverInterrupted();
        expect(await second.core.send('chat', 'and the tests', { delivery: 'steer' }, [], 'request-1')).toEqual({ queued: true, turnId: waiting.turnId! });
        expect(second.chat().info.queue).toHaveLength(1);

        await second.core.resumeRun('chat', running.turnId, 2);
        second.finishTurn();
        await drained(second.core);
        // The CLI that went may have it, so only the person sends it again.
        expect(second.sent.map((input) => input.text)).not.toContain('and the tests');
        expect(second.chat().info.queue).toMatchObject([{ steering: true, undelivered: 'unsure' }]);
        second.core.sendNow('chat', waiting.id);
        await drained(second.core);
        expect(second.sent.at(-1)!.text).toBe('and the tests');
        expect((await second.core.send('chat', 'and the tests', {}, [], 'request-1')).queued).toBe(false);
        expect(userTexts(second.chat())).toEqual(['fix the lexer', 'now the parser', 'and the tests']);
    });

    test('is known once the message is in the thread', async () => {
        const first = await talked();
        const sent = await first.core.send('chat', 'now the parser', {}, [], 'request-1');
        await first.core.shutdown();

        const second = boot();
        await second.core.recoverInterrupted();
        expect(await second.core.send('chat', 'now the parser', {}, [], 'request-1')).toEqual(sent);
        expect(second.chat().info.queue ?? []).toEqual([]);
        expect(userTexts(second.chat())).toEqual(['fix the lexer', 'now the parser']);
    });
});
