import { describe, expect, test } from 'bun:test';
import type { ChatInfo } from '@adecore/agent-contracts';
import type { TurnInput } from '../backends/backend.ts';
import { ClaudeProtocol } from '../backends/claude-protocol.ts';
import { ManualClock } from '../testing/manual-clock.ts';
import { info, flush, rig } from './chat-session.fixture.test.ts';
import type { ChatSession, ChatSessionOptions } from './chat-session.ts';

describe('a queue behind a usage limit', () => {
    test('an unknown reset preserves the queue without owing an automatic resume', async () => {
        let owed = 0;

        const run = rig({
            limitResume: {
                allowed: () => true,
                now: () => 1000,
                owe: async () => {
                    owed += 1;
                },
                lapse: async () => undefined,
                owed: () => false
            }
        });

        run.session.send('original');
        await flush();
        run.session.send('queued');
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, limit: { kind: 'usage' }, error: 'reset unknown' });
        await flush();
        expect(owed).toBe(0);
        expect(run.session.info.resumeAt).toBeUndefined();
        expect(run.session.info.queuePaused).toBe(true);
        expect(run.session.info.queue?.map((message) => message.text)).toEqual(['queued']);
        expect(run.sent.map((input) => input.text)).toEqual(['original']);
        expect(run.session.sendNow(run.session.info.queue![0]!.id)).toBe(true);
        await flush();
        expect(run.sent[1]?.text).toBe('queued');
        await run.session.dispose();
    });

    for (const allowed of [false, true]) {
        test(`waits across a restart with automatic resume ${allowed}`, async () => {
            let owed = 0;

            const hooks = {
                allowed: () => allowed,
                now: () => 1000,
                owe: async () => {
                    owed += 1;
                },
                lapse: async () => {
                    owed = 0;
                },
                owed: () => owed > 0
            };

            const first = rig({ limitResume: hooks });
            first.session.send('original');
            await flush();
            const limitedId = first.session.info.activeTurnId!;
            first.session.send('queued one');
            first.session.send('queued two');
            first.event({ type: 'turn.done', state: 'error', costUsd: 0, limit: { kind: 'usage', resetsAt: 100000 }, error: 'limit' });
            await flush();
            expect(first.sent.map((input) => input.text)).toEqual(['original']);
            expect(first.session.info.queue?.map((message) => message.text)).toEqual(['queued one', 'queued two']);
            expect(first.session.info.resumeAt).toBe(allowed ? 100000 : undefined);
            const second = rig({ info: structuredClone(first.session.info), items: structuredClone(first.session.thread.list()), limitResume: hooks });
            second.session.settleStored(second.session.info.selection, { resumeTurnId: null, reason: null });
            second.session.settleOwedResume();
            await flush();
            expect(second.sent).toEqual([]);

            if (allowed) {
                expect(second.session.takeUpAfterLimit(limitedId)).toBe('opened');
                expect(second.session.takeUpAfterLimit(limitedId)).toBe('lapsed');
                await flush();
                expect(second.sent).toHaveLength(1);
                second.event({ type: 'turn.done', state: 'done', costUsd: 0 });
                await flush();
                expect(second.sent[1]?.text).toBe('queued one');
                second.event({ type: 'turn.done', state: 'done', costUsd: 0 });
                await flush();
                expect(second.sent[2]?.text).toBe('queued two');
            } else {
                expect(second.session.sendNow(second.session.info.queue![0]!.id)).toBe(true);
                await flush();
                expect(second.sent[0]?.text).toBe('queued one');
            }

            await first.session.dispose();
            await second.session.dispose();
        });
    }
});

describe('Stop while a turn is starting', () => {
    for (const stage of ['handshake', 'checkpoint']) {
        test(`stops without waiting for the ${stage} and ignores its late completion`, async () => {
            const checkpoint = Promise.withResolvers<string | null>();

            const blocked = rig(
                stage === 'checkpoint'
                    ? {
                          checkpoints: {
                              take: () => checkpoint.promise,
                              diff: async () => null,
                              settle: async () => null
                          }
                      }
                    : {},
                stage === 'handshake'
            );

            blocked.session.send('never send this');
            await flush();
            blocked.session.cancel();
            await flush();
            expect(blocked.stops()).toBe(1);
            expect(blocked.session.info.activeTurnId).toBeNull();
            expect(blocked.session.thread.list().find((item) => item.kind === 'turn')).toMatchObject({ state: 'aborted' });
            blocked.start.resolve();
            checkpoint.resolve('late-tree');
            await flush();
            expect(blocked.sent).toEqual([]);
            expect(blocked.session.info.status).toBe('idle');
            await blocked.session.dispose();
        });
    }

    test('warns about a stuck start without killing it or timing out an accepted turn', async () => {
        const clock = new ManualClock();
        const blocked = rig({ clock }, true);
        blocked.session.send('go');
        clock.advance(60000);
        expect(blocked.session.thread.list().some((item) => item.kind === 'note' && item.level === 'warning')).toBe(true);
        expect(blocked.stops()).toBe(0);
        blocked.start.resolve();
        await flush();
        clock.advance(3600000);
        expect(blocked.stops()).toBe(0);
        expect(blocked.session.info.activeTurnId).not.toBeNull();
        await blocked.session.dispose();
    });

    test('a rejected handshake visibly fails the turn', async () => {
        const blocked = rig({}, true);
        blocked.session.send('go');
        blocked.start.reject(new Error('handshake refused'));
        await flush();
        expect(blocked.session.info.status).toBe('error');
        expect(blocked.session.thread.list().some((item) => item.kind === 'note' && item.text.includes('handshake refused'))).toBe(true);
        await blocked.session.dispose();
    });
});

describe('a queue after Stop or failure', () => {
    test('a message sent while the Stop acknowledgement is still arriving explicitly continues the queue', async () => {
        const run = rig();
        run.backend.interrupt = () => undefined;
        run.session.send('original');
        await flush();
        run.session.cancel();
        run.session.send('continue');
        expect(run.sent).toHaveLength(1);
        run.event({ type: 'turn.done', state: 'aborted', costUsd: 0 });
        await flush();
        expect(run.sent.map((input) => input.text)).toEqual(['original', 'continue']);
        await run.session.dispose();
    });

    test('a CLI permission fallback updates and persists the effective mode without changing the selected one', async () => {
        let saves = 0;

        const run = rig({
            info: { ...info(), runtimeMode: 'auto' },
            persist: () => {
                saves += 1;
            }
        });

        run.session.send('go');
        await flush();
        run.event({ type: 'session', agentSessionId: 'sid', model: 'haiku', permissionMode: 'auto', effectiveRuntimeMode: 'auto' });
        const before = saves;
        run.event({ type: 'permissions', permissionMode: 'default', effectiveRuntimeMode: 'supervised' });
        expect(run.session.info).toMatchObject({ runtimeMode: 'auto', effectiveRuntimeMode: 'supervised', permissionMode: 'default' });
        expect(saves).toBeGreaterThan(before);
        await run.session.dispose();
    });

    for (const end of ['stop', 'error', 'exit'] as const) {
        test(`holds after ${end}, across reload, until an explicit send`, async () => {
            const first = rig();
            first.session.send('original');
            await flush();
            first.session.send('one');
            first.session.send('two');

            if (end === 'stop') {
                first.session.cancel();
            } else {
                first.event(end === 'exit' ? { type: 'exit', exitCode: 1 } : { type: 'turn.done', state: 'error', costUsd: 0, error: 'failed' });
            }

            await flush();
            expect(first.sent.map((input) => input.text)).toEqual(['original']);
            expect(first.session.info.queuePaused).toBe(true);
            const second = rig({ info: structuredClone(first.session.info), items: structuredClone(first.session.thread.list()) });
            second.session.settleStored(second.session.info.selection, { resumeTurnId: null, reason: null });
            await flush();
            expect(second.sent).toEqual([]);
            second.session.send('three');
            await flush();
            expect(second.sent.map((input) => input.text)).toEqual(['one']);
            expect(second.session.info.queuePaused).toBe(false);

            for (const text of ['two', 'three']) {
                second.event({ type: 'turn.done', state: 'done', costUsd: 0 });
                await flush();
                expect(second.sent.at(-1)?.text).toBe(text);
            }

            await first.session.dispose();
            await second.session.dispose();
        });
    }

    test('Send now interrupts the current turn and continues with the selected queued message', async () => {
        const run = rig();
        run.session.send('original');
        await flush();
        run.session.send('one');
        run.session.send('two');
        expect(run.session.sendNow(run.session.info.queue![1]!.id)).toBe(true);
        await flush();
        expect(run.sent.map((input) => input.text)).toEqual(['original', 'two']);
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();
        expect(run.sent.map((input) => input.text)).toEqual(['original', 'two', 'one']);
        await run.session.dispose();
    });
});

describe('a resume before CLI acceptance', () => {
    test('writes its attempt and note before start, retaining one attempt across a failed start and retry', async () => {
        const failed = rig({}, true);
        failed.session.send('original');
        await flush();
        const turnId = failed.session.info.activeTurnId!;
        await failed.session.dispose();
        const saved = Promise.withResolvers<void>();
        const run = rig({ info: structuredClone(failed.session.info), items: structuredClone(failed.session.thread.list()), save: () => saved.promise }, true);
        const words = { prompt: 'continue', note: 'Resuming after restart', preamble: null };
        const attempt = run.session.resume(turnId, 2, words);
        expect(run.session.thread.get(turnId)).toMatchObject({ attempt: 2, resumePending: true });
        expect(run.session.thread.get(`resume-${turnId}-2`)).toMatchObject({ text: words.note });
        expect(run.session.running).toBe(false);
        saved.resolve();
        await flush();
        run.start.reject(new Error('start failed'));
        await expect(attempt).rejects.toThrow('start failed');
        expect(run.sent).toEqual([]);
        const retry = rig({ info: structuredClone(run.session.info), items: structuredClone(run.session.thread.list()) });
        await retry.session.resume(turnId, 2, words);
        await retry.session.resume(turnId, 2, words);
        expect(retry.sent).toHaveLength(1);
        expect(retry.session.thread.get(turnId)).toMatchObject({ attempt: 2 });
        expect(retry.session.thread.get(turnId)).not.toHaveProperty('resumePending', true);
        expect(retry.session.thread.list().filter((item) => item.id === `resume-${turnId}-2`)).toHaveLength(1);
        await run.session.dispose();
        await retry.session.dispose();
    });
});

describe('provider acceptance of a wake', () => {
    test('persists before sending and clears delivery only for its own acknowledgement', async () => {
        const saved = Promise.withResolvers<void>();
        const run = rig({ save: () => saved.promise });
        Object.defineProperty(run.backend, 'acknowledgesTurns', { value: true });
        const turnId = run.session.wake({ text: 'settled result', label: 'Task', taskIds: ['task'] })!;
        await flush();
        expect(run.sent).toEqual([]);
        expect(run.session.thread.get(turnId)).toMatchObject({ deliveryPending: true });
        saved.resolve();
        await flush();
        expect(run.sent).toHaveLength(1);
        run.event({ type: 'turn.accepted', promptId: 'foreign' });
        expect(run.session.thread.get(turnId)).toMatchObject({ deliveryPending: true });
        run.event({ type: 'turn.accepted', promptId: run.sent[0]!.promptId! });
        expect(run.session.thread.get(turnId)).not.toHaveProperty('deliveryPending', true);
        run.event({ type: 'turn.done', state: 'error', costUsd: 0 });
        expect(run.session.thread.get(turnId)).toMatchObject({ state: 'error' });
        await run.session.dispose();
    });

    for (const failure of ['start', 'write', 'exit']) {
        test(`keeps results and consumed notices across a ${failure} failure and restart`, async () => {
            let notices = ['A native task was lost', 'A message from another node'];
            const first = rig({ promptNotes: { next: () => ({ shown: [], heard: notices.splice(0) }), reset: () => undefined } }, failure === 'start');
            Object.defineProperty(first.backend, 'acknowledgesTurns', { value: true });

            if (failure === 'write') {
                first.backend.sendTurn = () => {
                    throw new Error('broken pipe');
                };
            }

            const turnId = first.session.wake({ text: 'result', label: 'Task', taskIds: ['task'] })!;

            if (failure === 'start') {
                first.start.reject(new Error('failed start'));
            }

            await flush();

            if (failure === 'exit') {
                first.event({ type: 'exit', exitCode: 1 });
            }

            expect(first.session.thread.get(turnId)).toMatchObject({ state: 'error', deliveryPending: true });
            expect(first.session.preambles.join('\n')).toContain('A message from another node');

            const second = rig({
                info: structuredClone(first.session.info),
                items: structuredClone(first.session.thread.list()),
                preambles: [...first.session.preambles]
            });

            second.session.send('continue consciously');
            await flush();
            expect(second.sent[0]?.preamble).toContain('A native task was lost');
            expect(second.sent[0]?.preamble).toContain('A message from another node');
            expect(second.session.preambles).toEqual([]);
            second.session.clear(true);
            expect(second.session.preambles).toEqual([]);
            await first.session.dispose();
            await second.session.dispose();
        });
    }
});

test('a legacy result proves wake acceptance, while a failed durable save sends nothing', async () => {
    const legacy = rig();
    Object.defineProperty(legacy.backend, 'acknowledgesTurns', { value: true });
    const turnId = legacy.session.wake({ text: 'result', label: 'Task', taskIds: ['task'] })!;
    await flush();
    legacy.event({ type: 'turn.done', state: 'done', costUsd: 0 });
    expect(legacy.session.thread.get(turnId)).not.toHaveProperty('deliveryPending', true);

    const failed = rig({
        save: async () => {
            throw new Error('disk full');
        }
    });

    const failedTurn = failed.session.wake({ text: 'result', label: 'Task', taskIds: ['task'] })!;
    await flush();
    expect(failed.sent).toEqual([]);
    expect(failed.session.thread.get(failedTurn)).toMatchObject({ state: 'error', deliveryPending: true });
    await legacy.session.dispose();
    await failed.session.dispose();
});

for (const unknown of [false, true]) {
    test(`Claude window resets persist before the queue with an unknown window ${unknown}`, async () => {
        const protocol = new ClaudeProtocol(null, () => 1000);
        const owed: { at: number; resumeAt: number | undefined; queue: string[] }[] = [];
        let persisted: ChatInfo | null = null;

        const run = rig({
            persist: () => {
                persisted = structuredClone(run.session.info);
            },
            limitResume: {
                allowed: () => true,
                now: () => 1000,
                owed: () => owed.length > 0,
                owe: async (_turnId, at) => {
                    owed.push({ at, resumeAt: persisted?.resumeAt, queue: persisted?.queue?.map((entry) => entry.text) ?? [] });
                },
                lapse: async () => undefined
            }
        });

        run.session.send('original');
        await flush();
        protocol.beginPrompt(run.sent[0]!.promptId!);
        run.session.send('queued');

        protocol.handle({
            type: 'rate_limit_event',
            rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', ...(unknown ? {} : { resetsAt: 900 }) }
        });

        protocol.handle({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 500 } });
        protocol.handle({ type: 'assistant', error: 'rate_limit', message: { id: 'limited', content: [] } });

        for (const event of protocol.handle({
            type: 'result',
            subtype: 'error_during_execution',
            is_error: true,
            user_message_uuids: [run.sent[0]!.promptId!]
        })) {
            run.event(event);
        }

        await flush();
        expect(run.session.info.queuePaused).toBe(true);
        expect(run.sent.map((input) => input.text)).toEqual(['original']);

        if (unknown) {
            expect(owed).toEqual([]);
            expect(run.session.info.resumeAt).toBeUndefined();
        } else {
            expect(owed).toEqual([{ at: 900000, resumeAt: 900000, queue: ['queued'] }]);
            expect(run.session.takeUpAfterLimit(run.session.thread.list().find((item) => item.kind === 'turn')!.id)).toBe('opened');
            await flush();
            expect(run.sent).toHaveLength(2);
            expect(run.sent[1]?.text).not.toBe('queued');
            run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
            await flush();
            expect(run.sent[2]?.text).toBe('queued');
        }

        await run.session.dispose();
    });
}

describe('a resume owed after a limit', () => {
    const owing = () => {
        const owed = { count: 0, lapsed: 0 };

        const hooks = {
            allowed: () => true,
            now: () => 1000,
            owe: async () => {
                owed.count += 1;
            },
            lapse: async () => {
                owed.lapsed += 1;
            },
            owed: () => owed.count > owed.lapsed
        };

        return { owed, hooks };
    };

    test('goes with a clear, so the empty chat shows no limit and a wake opens a turn', async () => {
        const { owed, hooks } = owing();
        const run = rig({ limitResume: hooks });
        run.session.send('original');
        await flush();
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, limit: { kind: 'usage', resetsAt: 100000 }, error: 'limit' });
        await flush();
        expect(run.session.info.resumeAt).toBe(100000);

        run.session.clear(false);
        await flush();
        expect(run.session.info.resumeAt).toBeUndefined();
        expect(run.session.info.limit).toBeUndefined();
        expect(run.session.info.failure).toBeUndefined();
        expect(owed.lapsed).toBe(1);
        expect(run.session.wake({ text: 'A task you gave has settled.', label: 'Lexer', taskIds: [] })).not.toBeNull();
        await run.session.dispose();
    });

    test('lapses when the turn went on in a fork, which leaves the chat no longer limited and a note under that turn', async () => {
        const { owed, hooks } = owing();
        const run = rig({ limitResume: hooks });
        run.session.send('original');
        await flush();
        const limitedId = run.session.info.activeTurnId!;
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, limit: { kind: 'usage', resetsAt: 100000 }, error: 'limit' });
        await flush();
        expect(run.session.info.limit).toEqual({ kind: 'usage', resetsAt: 100000 });

        run.session.continuedElsewhere('Continued in a fork');
        await flush();
        expect(run.session.info.limit).toBeUndefined();
        expect(run.session.info.failure).toBeUndefined();
        expect(run.session.info.resumeAt).toBeUndefined();
        expect(owed.lapsed).toBe(1);
        expect(run.session.thread.list().find((item) => item.id === `continued-${limitedId}`)).toMatchObject({ text: 'Continued in a fork' });
        await run.session.dispose();
    });

    test('lapses when the host ends the chat, unless the host keeps it, and then runs once', async () => {
        const { owed, hooks } = owing();
        const run = rig({ limitResume: hooks });
        run.session.send('original');
        await flush();
        const limitedId = run.session.info.activeTurnId!;
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, limit: { kind: 'usage', resetsAt: 100000 }, error: 'limit' });
        await flush();

        run.session.end('The project was closed', { keepResume: true });
        expect(run.session.info.resumeAt).toBe(100000);
        expect(run.session.info.running).toBe(false);
        expect(owed.lapsed).toBe(0);

        expect(run.session.takeUpAfterLimit(limitedId)).toBe('opened');
        expect(run.session.info.resumeAt).toBeUndefined();
        expect(run.session.takeUpAfterLimit(limitedId)).toBe('lapsed');

        run.event({ type: 'turn.done', state: 'error', costUsd: 0, limit: { kind: 'usage', resetsAt: 900000 }, error: 'limit' });
        await flush();
        expect(run.session.info.resumeAt).toBe(900000);
        const lapsed = owed.lapsed;
        run.session.end('Stopped');
        expect(run.session.info.resumeAt).toBeUndefined();
        expect(owed.lapsed).toBe(lapsed + 1);
        await run.session.dispose();
    });

    test('takes its time off when it comes due and opens no turn', async () => {
        const { hooks } = owing();
        const run = rig({ limitResume: hooks });
        run.session.send('original');
        await flush();
        const limitedId = run.session.info.activeTurnId!;
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, limit: { kind: 'usage', resetsAt: 100000 }, error: 'limit' });
        await flush();
        expect(run.session.info.resumeAt).toBe(100000);

        expect(run.session.takeUpAfterLimit('turn-gone')).toBe('lapsed');
        expect(run.session.info.resumeAt).toBeUndefined();
        expect(run.session.takeUpAfterLimit(limitedId)).toBe('opened');
        await run.session.dispose();
    });
});

describe('input during an active turn', () => {
    test('explicit steering reaches the backend without interrupting or opening another turn', async () => {
        const run = rig();
        const steered: TurnInput[] = [];

        run.backend.steerTurn = async (input) => {
            steered.push(input);

            return true;
        };

        run.session.send('original');
        await flush();
        const turnId = run.session.info.activeTurnId!;
        expect(await run.session.sendInput('change direction', { delivery: 'steer' })).toEqual({ queued: false, turnId });
        expect(steered).toMatchObject([{ text: 'change direction', byPerson: true }]);
        expect(run.session.info.queue).toEqual([]);
        expect(run.session.thread.list().filter((item) => item.kind === 'turn')).toHaveLength(1);
        expect(
            run.session.thread
                .list()
                .filter((item) => item.kind === 'user')
                .map((item) => item.text)
        ).toEqual(['original', 'change direction']);

        await run.session.dispose();
    });

    test('a message that starts with a path steers with what it refers to, and a slash command waits', async () => {
        const run = rig({ references: () => ({ chats: [], references: ['node-1'], note: 'Refers to node-1' }) });
        const steered: TurnInput[] = [];

        run.backend.steerTurn = async (input) => {
            steered.push(input);

            return true;
        };

        run.session.send('original');
        await flush();
        expect(await run.session.sendInput('/src/app.ts explain this', { delivery: 'steer', references: ['node-1'] })).toMatchObject({ queued: false });
        expect(steered).toMatchObject([{ text: '/src/app.ts explain this', preamble: 'Refers to node-1' }]);
        expect(await run.session.sendInput('/review src/app.ts', { delivery: 'steer' })).toMatchObject({ queued: true });
        expect(steered).toHaveLength(1);
        await run.session.dispose();
    });

    test('a command with a slash in its name stays a command, once the CLI listed it or by the skill it names', async () => {
        const run = rig({ references: () => ({ chats: [], references: ['node-1'], note: 'Refers to node-1' }) });
        run.backend.steerTurn = () => Promise.resolve(true);
        run.session.send('/apps/web:deploy now', { references: ['node-1'] });
        await flush();
        run.event({ type: 'session', agentSessionId: 'session', model: null, slashCommands: ['tools/lint'] });

        expect(await run.session.sendInput('/tools/lint now', { delivery: 'steer' })).toMatchObject({ queued: true });
        expect(await run.session.sendInput('/tools/lint.ts:12 fails', { delivery: 'steer' })).toMatchObject({ queued: false });
        expect(run.sent.map((input) => [input.text, input.preamble])).toEqual([['/apps/web:deploy now', null]]);
        await run.session.dispose();
    });

    test('default input waits for completion even with a steering backend', async () => {
        const run = rig();
        let steers = 0;

        run.backend.steerTurn = async () => {
            steers += 1;

            return true;
        };

        run.session.send('original');
        await flush();
        expect(await run.session.sendInput('next task')).toMatchObject({ queued: true });
        expect(steers).toBe(0);
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();
        expect(run.sent.map((input) => input.text)).toEqual(['original', 'next task']);
        await run.session.dispose();
    });

    test('a message for a turn whose CLI still starts joins it once the prompt went out', async () => {
        const run = rig({}, true);
        const heard: string[] = [];

        run.backend.steerTurn = async (input) => {
            expect(input.byPerson).toBeUndefined();
            heard.push(...run.sent.map((sent) => sent.text), input.text);

            return true;
        };

        run.session.send('original');
        await flush();
        const taken = run.session.steerMessages({ text: 'use submenus', preamble: '' });
        await flush();
        expect(heard).toEqual([]);

        run.start.resolve();
        expect(await taken).toBe(true);
        expect(heard).toEqual(['original', 'use submenus']);
        await run.session.dispose();
    });

    test('a message waits on when the turn is stopped before its CLI is up', async () => {
        const run = rig({}, true);
        let steers = 0;

        run.backend.steerTurn = async () => {
            steers += 1;

            return true;
        };

        run.session.send('original');
        await flush();
        const taken = run.session.steerMessages({ text: 'use submenus', preamble: '' });
        run.session.cancel();

        expect(await taken).toBe(false);
        expect(steers).toBe(0);
        await run.session.dispose();
    });
});

describe('a queued message written anew', () => {
    test('keeps its place, its id and its turn, and goes out first with the new text', async () => {
        const run = rig();
        run.session.send('original');
        await flush();
        run.session.send('first');
        run.session.send('second');
        const [first, second] = run.session.info.queue!;

        const edited = run.session.editQueued(first!.id, 'first, changed', { mentions: ['notes.md'] });

        expect(edited).toMatchObject({ id: first!.id, turnId: first!.turnId, createdAt: first!.createdAt, text: 'first, changed', mentions: ['notes.md'] });
        expect(run.session.info.queue!.map((message) => message.id)).toEqual([first!.id, second!.id]);
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();
        expect(run.sent.map((input) => input.text)).toEqual(['original', 'first, changed']);
        await run.session.dispose();
    });

    test('changes nothing once the message went out', async () => {
        const run = rig();
        run.session.send('original');
        await flush();
        run.session.send('next');
        const [next] = run.session.info.queue!;
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();

        expect(run.session.editQueued(next!.id, 'too late')).toBeNull();
        expect(run.sent.map((input) => input.text)).toEqual(['original', 'next']);
        await run.session.dispose();
    });

    test('changes nothing while the message is being steered in', async () => {
        const run = rig();
        const acceptance = Promise.withResolvers<boolean>();
        run.backend.steerTurn = () => acceptance.promise;
        run.session.send('original');
        await flush();
        const sending = run.session.sendInput('followup', { delivery: 'steer' });
        await flush();
        const held = run.session.info.queue![0]!;

        expect(run.session.editQueued(held.id, 'changed')).toBeNull();
        expect(run.session.info.queue![0]!.text).toBe('followup');
        acceptance.resolve(true);
        await sending;
        await run.session.dispose();
    });
});

test('a steer accepted across turn completion is recorded once in the original turn', async () => {
    const run = rig();
    const acceptance = Promise.withResolvers<boolean>();
    run.backend.steerTurn = () => acceptance.promise;
    run.session.send('original');
    await flush();
    const original = run.session.info.activeTurnId!;
    const sending = run.session.sendInput('followup', { delivery: 'steer', mentions: ['notes.md'] });
    await flush();
    const held = run.session.info.queue![0]!;
    expect(run.session.unqueue(held.id)).toBeNull();
    expect(run.session.sendNow(held.id)).toBe(false);
    run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
    await flush();
    expect(run.sent.map((input) => input.text)).toEqual(['original']);
    acceptance.resolve(true);
    expect(await sending).toEqual({ queued: false, turnId: original });
    expect(run.session.info.queue).toEqual([]);
    expect(run.session.thread.list().filter((item) => item.kind === 'user' && item.text === 'followup')).toMatchObject([
        { turnId: original, mentions: ['notes.md'] }
    ]);
    expect(run.sent.map((input) => input.text)).toEqual(['original']);
    await run.session.dispose();
});

test('a steer refused at completion falls back to exactly one new turn', async () => {
    const run = rig();
    const acceptance = Promise.withResolvers<boolean>();
    run.backend.steerTurn = () => acceptance.promise;
    run.session.send('original');
    await flush();
    const sending = run.session.sendInput('followup', { delivery: 'steer' });
    await flush();
    run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
    acceptance.resolve(false);
    await sending;
    await flush();
    expect(run.sent.map((input) => input.text)).toEqual(['original', 'followup']);
    expect(run.session.info.queue).toEqual([]);
    await run.session.dispose();
});

test('a steer the CLI gives back on Stop, before the stopped turn closes, waits in the queue', async () => {
    const run = rig();
    const acceptance = Promise.withResolvers<boolean>();
    run.backend.steerTurn = () => acceptance.promise;

    run.backend.interrupt = () => {
        acceptance.resolve(false);
    };

    run.session.send('original');
    await flush();
    const sending = run.session.sendInput('followup', { delivery: 'steer' });
    await flush();
    run.session.cancel();
    await sending;
    await flush();
    run.event({ type: 'turn.done', state: 'aborted', costUsd: 0 });
    await flush();
    expect(run.session.info.queue).toMatchObject([{ text: 'followup', steering: true, undelivered: 'unsent' }]);
    expect(run.session.thread.list().filter((item) => item.kind === 'user' && item.text === 'followup')).toEqual([]);
    expect(run.sent.map((input) => input.text)).toEqual(['original']);
    await run.session.dispose();
});

test('a lost steering acknowledgement retains the message and pauses automatic replay', async () => {
    const run = rig();

    run.backend.steerTurn = async () => {
        throw new Error('lost connection');
    };

    run.session.send('original');
    await flush();
    // The queue holds the message, so the send went through and no client puts a second copy of it anywhere.
    expect(await run.session.sendInput('followup', { delivery: 'steer' })).toMatchObject({ queued: true });
    run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
    await flush();
    expect(run.session.info.queue).toMatchObject([{ text: 'followup', steering: true, undelivered: 'unsure' }]);
    expect(run.session.info.queuePaused).toBe(true);
    expect(run.sent.map((input) => input.text)).toEqual(['original']);
    await run.session.dispose();
});

test('multiple followups enter the native queue before either is acknowledged', async () => {
    const run = rig();
    const acceptance = Promise.withResolvers<boolean>();
    const texts: string[] = [];

    run.backend.steerTurn = (input) => {
        texts.push(input.text);

        return acceptance.promise;
    };

    run.session.send('original');
    await flush();
    const first = run.session.sendInput('one', { delivery: 'steer' });
    const second = run.session.sendInput('two', { delivery: 'steer' });
    await flush();
    expect(texts).toEqual(['one', 'two']);
    expect(run.session.info.queue?.map((entry) => entry.text)).toEqual(['one', 'two']);
    acceptance.resolve(true);
    await Promise.all([first, second]);

    expect(
        run.session.thread
            .list()
            .filter((item) => item.kind === 'user')
            .map((item) => item.text)
    ).toEqual(['original', 'one', 'two']);

    await run.session.dispose();
});

test('an end-of-turn message cannot start while another steer still awaits acceptance', async () => {
    const run = rig();
    const acceptance = Promise.withResolvers<boolean>();
    run.backend.steerTurn = () => acceptance.promise;
    run.session.send('original');
    await flush();
    await run.session.sendInput('next task', { delivery: 'queue' });
    const sending = run.session.sendInput('correction', { delivery: 'steer' });
    await flush();
    run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
    await flush();
    expect(run.sent.map((input) => input.text)).toEqual(['original']);
    acceptance.resolve(true);
    await sending;
    await flush();
    expect(run.sent.map((input) => input.text)).toEqual(['original', 'next task']);
    await run.session.dispose();
});

test('a steer Claude takes only after a long command answers the send in time, and is recorded once it is taken', async () => {
    const clock = new ManualClock();
    const run = rig({ clock });
    const acceptance = Promise.withResolvers<boolean>();
    run.backend.steerTurn = () => acceptance.promise;
    run.session.send('original');
    await flush();
    const original = run.session.info.activeTurnId!;
    const sending = run.session.sendInput('followup', { delivery: 'steer' });
    await flush();
    clock.advance(15_000);
    expect(await sending).toMatchObject({ queued: true });
    expect(run.session.info.queue?.map((entry) => entry.text)).toEqual(['followup']);

    acceptance.resolve(true);
    await flush();
    expect(run.session.info.queue).toEqual([]);
    expect(run.session.thread.list().filter((item) => item.kind === 'user' && item.text === 'followup')).toMatchObject([{ turnId: original }]);
    await run.session.dispose();
});

test('a steer refused after the send was answered keeps the message and pauses the queue', async () => {
    const clock = new ManualClock();
    const run = rig({ clock });
    const acceptance = Promise.withResolvers<boolean>();
    run.backend.steerTurn = () => acceptance.promise;
    run.session.send('original');
    await flush();
    const sending = run.session.sendInput('followup', { delivery: 'steer' });
    await flush();
    clock.advance(15_000);
    await sending;

    acceptance.reject(new Error('Claude ended its turn without taking your message'));
    await flush();
    expect(run.session.info.queue).toMatchObject([{ text: 'followup', undelivered: 'unsure' }]);
    expect(run.session.info.queuePaused).toBe(true);
    await run.session.dispose();
});

describe('what a message pointed at', () => {
    const named: ChatSessionOptions['references'] = (attached) => ({
        chats: (attached.chats ?? []).filter((id) => id !== 'gone'),
        references: (attached.references ?? []).filter((id) => id !== 'gone'),
        names: { 'view-sketch': 'Sketch' },
        note: `Read ${[...(attached.chats ?? []), ...(attached.references ?? [])].join(', ')}.`
    });

    test('goes on the user item as the host named it, with its note in front of the prompt', async () => {
        const run = rig({ references: named });
        run.session.send('draw a sun in #Sketch', { chats: ['chat-b'], references: ['view-sketch', 'gone'] });
        await flush();
        const user = run.session.thread.list().find((item) => item.kind === 'user');
        expect(user).toMatchObject({ chats: ['chat-b'], references: ['view-sketch'], referenceNames: { 'view-sketch': 'Sketch' } });
        expect(run.sent[0]?.preamble).toContain('Read chat-b, view-sketch, gone.');
        await run.session.dispose();
    });

    test('waits in the queue and still reaches the host when the message goes', async () => {
        const run = rig({ references: named });
        run.session.send('original');
        await flush();
        run.session.send('and #Notes', { references: ['note-1'] });
        expect(run.session.info.queue?.[0]?.references).toEqual(['note-1']);
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();
        const users = run.session.thread.list().filter((item) => item.kind === 'user');
        expect(users.at(-1)).toMatchObject({ text: 'and #Notes', references: ['note-1'] });
        await run.session.dispose();
    });

    test('keeps the spelling it was sent with, through the queue and an edit, and only of what the host knows', async () => {
        const asked: unknown[] = [];

        const run = rig({
            references: (attached) => {
                asked.push(attached.names);

                return named(attached);
            }
        });

        const spelled = { 'view-sketch': 'Sketch 2', gone: 'Gone' };
        run.session.send('#Sketch 2', { references: ['view-sketch', 'gone'], referenceNames: spelled });
        await flush();
        run.session.send('and #Sketch 2', { references: ['view-sketch'], referenceNames: spelled });
        const waiting = run.session.info.queue![0]!;
        expect(waiting.referenceNames).toEqual(spelled);
        run.session.editQueued(waiting.id, 'or #Sketch 3', { references: ['view-sketch'], referenceNames: { 'view-sketch': 'Sketch 3' } });
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        await flush();

        const users = run.session.thread.list().filter((item) => item.kind === 'user');
        expect(users.map((item) => item.referenceNames)).toEqual([{ 'view-sketch': 'Sketch 2' }, { 'view-sketch': 'Sketch 3' }]);
        expect(asked).toEqual([spelled, { 'view-sketch': 'Sketch 3' }]);
        await run.session.dispose();
    });

    test('keeps the spelling of a message that steers', async () => {
        const run = rig({ references: named });
        run.backend.steerTurn = async () => true;
        run.session.send('original');
        await flush();
        await run.session.sendInput('#Sketch 2', { delivery: 'steer', references: ['view-sketch'], referenceNames: { 'view-sketch': 'Sketch 2' } });

        const users = run.session.thread.list().filter((item) => item.kind === 'user');
        expect(users.at(-1)?.referenceNames).toEqual({ 'view-sketch': 'Sketch 2' });
        await run.session.dispose();
    });

    test('is dropped without a host that names it', async () => {
        const run = rig();
        run.session.send('look at #Sketch', { references: ['view-sketch'] });
        await flush();
        const user = run.session.thread.list().find((item) => item.kind === 'user');
        expect(user && 'references' in user).toBe(false);
        await run.session.dispose();
    });

    test('hands the CLI the files and skills a wake names, as a sent message would', async () => {
        const run = rig();
        run.session.wake({ text: 'Run again', label: 'Routine', taskIds: [], mentions: ['src/a.ts'], skills: ['report'] });
        await flush();
        expect(run.sent[0]).toMatchObject({ text: 'Run again', mentions: ['src/a.ts'], skills: ['report'] });
        await run.session.dispose();
    });
});

test('what the agent heard in front of a prompt is a note the host said', async () => {
    const run = rig({ preambles: ['Host: you take over a conversation'] });
    run.session.send('Go on');
    await flush();
    expect(run.sent[0]?.preamble).toBe('Host: you take over a conversation');
    expect(run.session.thread.list().filter((item) => item.kind === 'note')).toEqual([
        expect.objectContaining({ text: 'Host: you take over a conversation', said: true })
    ]);
    await run.session.dispose();
});

describe('a chat that hands its CLI the earlier conversation as text', () => {
    const HISTORY = 'The conversation so far: the lexer reads tabs wrong.';

    test('refuses to compact before a message took it along, and keeps it for that message', async () => {
        const run = rig({ preambles: [HISTORY], historyOwed: true });
        expect(() => run.session.compact()).toThrow('This chat has not handed its earlier conversation to Claude Code yet');
        expect(run.session.info.activeTurnId).toBeNull();
        expect(run.session.preambles).toEqual([HISTORY]);
        expect(run.session.historyOwed).toBe(true);

        run.session.send('Go on');
        await flush();
        expect(run.sent[0]?.preamble).toBe(HISTORY);
        expect(run.session.historyOwed).toBe(false);
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        run.session.compact();
        expect(run.session.info.activeTurnId).not.toBeNull();
        await run.session.dispose();
    });

    test('owes it until the CLI took the message that carries it, and a slash command carries none', async () => {
        const run = rig({ preambles: [HISTORY], historyOwed: true });
        Object.defineProperty(run.backend, 'acknowledgesTurns', { value: true });
        run.session.send('/review');
        await flush();
        run.event({ type: 'turn.accepted', promptId: run.sent[0]!.promptId! });
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        expect(run.sent[0]?.preamble).toBeNull();
        expect(run.session.historyOwed).toBe(true);

        run.session.send('Go on');
        await flush();
        expect(run.sent[1]?.preamble).toBe(HISTORY);
        expect(run.session.historyOwed).toBe(true);
        run.event({ type: 'turn.accepted', promptId: run.sent[1]!.promptId! });
        expect(run.session.historyOwed).toBe(false);
        await run.session.dispose();
    });
});

describe('a change to the chat while a background shell runs', () => {
    const WAIT_NOTE = 'Your message waits until "gh run watch 42" ends, because the model changed.';

    // One turn that left a shell running, on a process launched with the folders the host handed then.
    async function withShell(folders: () => readonly string[] = () => []) {
        const run = rig({ folders });
        const stopped: string[] = [];
        run.backend.stopTask = (taskId) => void stopped.push(taskId);
        run.session.send('start');
        await flush();
        run.event({ type: 'background.started', taskId: 'watch', ref: null, monitor: false, description: 'gh run watch 42' });
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });

        return { ...run, stopped };
    }

    function endShell(run: Awaited<ReturnType<typeof withShell>>): void {
        run.event({ type: 'background.ended', taskId: 'watch' });
        // Claude Code opens a turn of its own to say what came of the shell.
        run.event({ type: 'text.done', ref: 'report', text: 'The run passed', parentRef: null });
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
    }

    function waitNotes(run: Awaited<ReturnType<typeof withShell>>) {
        return run.session.thread.list().filter((item) => item.kind === 'note' && item.id.startsWith('settings-wait-'));
    }

    test('of the folders alone sends a message at once, and the process is replaced after the shell ends', async () => {
        let folders: readonly string[] = [];
        const run = await withShell(() => folders);
        folders = ['/visuals'];
        expect(run.session.send('next').queued).toBe(false);
        await flush();
        expect(run.sent.map((input) => input.text)).toEqual(['start', 'next']);
        expect(run.stops()).toBe(0);
        expect(waitNotes(run)).toEqual([]);
        expect(run.session.info.queueHeld).toBeUndefined();
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        endShell(run);
        run.session.send('later');
        await flush();
        expect(run.stops()).toBe(1);
        expect(run.launched()?.folders).toEqual(['/visuals']);
        expect(run.sent.map((input) => input.text)).toEqual(['start', 'next', 'later']);
        await run.session.dispose();
    });

    test('of the model holds the message, with a note that names the shell and offers to stop it', async () => {
        const run = await withShell();
        run.session.configure({ selection: { model: 'haiku', options: {} } });
        expect(run.session.send('next').queued).toBe(true);
        await flush();
        expect(run.sent.map((input) => input.text)).toEqual(['start']);
        expect(waitNotes(run)).toEqual([expect.objectContaining({ text: WAIT_NOTE, stops: 'watch' })]);
        expect(run.session.info).toMatchObject({ status: 'idle', activeTurnId: null, queueHeld: { task: 'watch' } });
        await run.session.stopTask('watch');
        expect(run.stopped).toEqual(['watch']);
        endShell(run);
        await flush();
        expect(run.stops()).toBe(1);
        expect(run.launched()?.selection.model).toBe(run.session.info.selection.model);
        expect(run.sent.map((input) => input.text)).toEqual(['start', 'next']);
        expect(run.session.info.queueHeld).toBeUndefined();
        await run.session.dispose();
    });

    test('says no longer that the queue waits once a person pauses or empties it', async () => {
        const run = await withShell();
        run.session.configure({ runtimeMode: 'auto' });
        run.session.send('next');
        expect(run.session.info.queueHeld).toEqual({ task: 'watch' });
        run.session.cancel();
        expect(run.session.info).toMatchObject({ queuePaused: true });
        expect(run.session.info.queueHeld).toBeUndefined();
        run.session.unqueue(run.session.info.queue![0]!.id);
        expect(run.session.info.queueHeld).toBeUndefined();
        await run.session.dispose();
    });

    test('lets compact through for the folders alone and refuses it for a pick of the person', async () => {
        let folders: readonly string[] = [];
        const run = await withShell(() => folders);
        folders = ['/visuals'];
        run.session.compact();
        await flush();
        expect(run.session.info.activeTurnId).not.toBeNull();
        expect(run.stops()).toBe(0);
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
        run.session.configure({ runtimeMode: 'auto' });
        expect(() => run.session.compact()).toThrow(expect.objectContaining({ code: 'chat-busy' }));
        expect(run.session.info.activeTurnId).toBeNull();
        await run.session.dispose();
    });
});

describe('a new process on the session of the one before it', () => {
    /* A chat whose processes end only when the test says so, with one turn behind it. */
    async function withSlowExit() {
        const starts: number[] = [];
        const exits: Array<() => void> = [];
        const run = rig();

        run.backend.start = async () => {
            starts.push(exits.length);
        };

        run.backend.dispose = () => new Promise((resolve) => exits.push(resolve));
        run.session.send('one');
        await flush();
        run.event({ type: 'turn.done', state: 'done', costUsd: 0 });

        return { run, starts, exits };
    }

    test.each([
        ['a change replaced it', (session: ChatSession) => void session.setAccount('claude-work')],
        ['it was let go', (session: ChatSession) => void session.dropProcess()],
        ['the host ended it', (session: ChatSession) => session.end('Stopped')]
    ])('starts once that one is gone, after %s', async (_shape, end) => {
        const { run, starts, exits } = await withSlowExit();
        end(run.session);
        run.session.send('two');
        await flush();
        expect(exits).toHaveLength(1);
        expect(starts).toEqual([0]);

        exits[0]!();
        await flush();
        expect(starts).toEqual([0, 1]);
        expect(run.sent.map((input) => input.text)).toEqual(['one', 'two']);
    });

    test('never starts when the turn it was for is stopped meanwhile', async () => {
        const { run, starts, exits } = await withSlowExit();
        run.session.setAccount('claude-work');
        run.session.send('two');
        await flush();
        run.session.cancel();
        exits[0]!();
        await flush();
        expect(starts).toEqual([0]);
        expect(run.session.info).toMatchObject({ status: 'idle', activeTurnId: null });
    });

    test('waits for a process that was stopped while it started', async () => {
        const run = rig({}, true);
        const exits: Array<() => void> = [];
        const { start } = run.backend;
        let starts = 0;

        run.backend.start = () => {
            starts += 1;

            return start();
        };

        run.backend.dispose = () => new Promise((resolve) => exits.push(resolve));
        run.session.send('one');
        await flush();
        run.session.cancel();
        run.session.send('two');
        await flush();
        expect(starts).toBe(1);

        exits[0]!();
        await flush();
        expect(starts).toBe(2);
    });

    test('still waits for the first process after a stop of the one that waited for it', async () => {
        const { run, starts, exits } = await withSlowExit();
        run.session.setAccount('claude-work');
        run.session.send('two');
        await flush();
        run.session.cancel();
        run.session.send('three');
        // The process that never started has nothing to end.
        exits[1]!();
        await flush();
        expect(starts).toEqual([0]);

        exits[0]!();
        await flush();
        expect(starts).toEqual([0, 2]);
        expect(run.sent.map((input) => input.text)).toEqual(['one', 'three']);
    });
});
