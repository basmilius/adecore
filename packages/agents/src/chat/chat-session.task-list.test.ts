import { describe, expect, test } from 'bun:test';
import { steeredItemId, type ChatAttachment, type ChatQuote } from '@adecore/agent-contracts';
import type { TurnInput } from '../backends/backend.ts';
import { flush, rig } from './chat-session.fixture.test.ts';
import type { ChatSession } from './chat-session.ts';

type Rig = ReturnType<typeof rig>;

/* A chat at work on `first`, with `rest` waiting behind it. */
async function listOf(first: string, ...rest: string[]): Promise<Rig> {
    const run = rig();
    run.session.send(first);
    await flush();

    for (const text of rest) {
        await run.session.sendInput(text, { delivery: 'queue' });
    }

    return run;
}

let replies = 0;

async function finish(run: Rig, reply = 'Done.'): Promise<void> {
    replies += 1;
    run.event({ type: 'text.done', ref: `reply-${replies}`, text: reply });
    run.event({ type: 'turn.done', state: 'done', costUsd: 0 });
    await flush();
}

const started = (session: ChatSession): string[] => (session.info.queueStarted ?? []).map((task) => `${task.text}: ${task.state}`);
const waiting = (session: ChatSession): string[] => (session.info.queue ?? []).map((message) => message.text);
const sent = (run: Rig): string[] => run.sent.map((input) => input.text);

/* The chat as a host that starts again reads it, with no turn to take up. */
function reloaded(run: Rig): Rig {
    const next = rig({ info: structuredClone(run.session.info), items: structuredClone(run.session.thread.list()) });
    next.session.settleStored(next.session.info.selection, { resumeTurnId: null, reason: null });

    return next;
}

const picture: ChatAttachment = { id: 'att-1', name: 'sketch.png', mime: 'image/png', size: 5, path: '/tmp/sketch.png' };

const quoted = '> Which port?\n\nKeep it.';
const quote: ChatQuote = { from: 0, to: 13, answer: { from: 15, to: 23 } };

describe('a list of tasks', () => {
    test('keeps the quotes of a task that moved, and names it by its answer once it went out', async () => {
        const run = await listOf('one', 'two');
        await run.session.sendInput(quoted, { quotes: [quote] });
        run.session.moveQueued(run.session.info.queue![1]!.id, null);
        expect(run.session.info.queue).toMatchObject([{ text: quoted, quotes: [quote] }, { text: 'two' }]);
        await finish(run);
        expect(run.session.thread.find('user', (item) => item.text === quoted)?.quotes).toEqual([quote]);
        expect(started(run.session)).toEqual(['one: done', 'Keep it.: running']);
        await run.session.dispose();
    });

    test('goes out one per turn, in order and with its files, and keeps what went out until it is through', async () => {
        const run = await listOf('one');
        expect(run.session.info.queueStarted).toBeUndefined();
        await run.session.sendInput('two', { attachments: [picture] });
        await run.session.sendInput('three');
        expect(started(run.session)).toEqual(['one: running']);

        await finish(run);
        expect(sent(run)).toEqual(['one', 'two']);
        expect(run.sent[1]?.attachments).toEqual([picture]);
        expect(started(run.session)).toEqual(['one: done', 'two: running']);
        expect(run.session.info.queueStarted?.[1]?.attachments).toEqual([picture]);

        await finish(run);
        expect(started(run.session)).toEqual(['one: done', 'two: done', 'three: running']);
        expect(waiting(run.session)).toEqual([]);

        await finish(run);
        expect(run.session.info.queueStarted).toBeUndefined();
        expect(sent(run)).toEqual(['one', 'two', 'three']);
        await run.session.dispose();
    });

    test('is none once the only task that waited is taken away', async () => {
        const run = await listOf('one', 'two');
        run.session.unqueue(run.session.info.queue![0]!.id);
        expect(run.session.info.queueStarted).toBeUndefined();
        await finish(run);
        expect(sent(run)).toEqual(['one']);
        await run.session.dispose();
    });

    test('sends a removed task never and an edited one with its new text, in its place', async () => {
        const run = await listOf('one', 'two', 'three', 'four');
        const [two, three] = run.session.info.queue!;
        run.session.unqueue(two!.id);
        run.session.editQueued(three!.id, 'three, changed');
        await finish(run);
        await finish(run);
        expect(sent(run)).toEqual(['one', 'three, changed', 'four']);
        await run.session.dispose();
    });

    test('a task moves behind another, or first, and goes out from there', async () => {
        const run = await listOf('one', 'two', 'three', 'four');
        const [two, three, four] = run.session.info.queue!;
        expect(run.session.moveQueued(two!.id, four!.id)).toBe(true);
        expect(waiting(run.session)).toEqual(['three', 'four', 'two']);
        expect(run.session.moveQueued(four!.id, null)).toBe(true);
        expect(waiting(run.session)).toEqual(['four', 'three', 'two']);
        expect(run.session.moveQueued(three!.id, three!.id)).toBe(true);
        expect(waiting(run.session)).toEqual(['four', 'three', 'two']);

        await finish(run);
        // `four` went out meanwhile, so behind it is the front now, and it cannot move itself any more.
        expect(run.session.moveQueued(two!.id, four!.id)).toBe(true);
        expect(waiting(run.session)).toEqual(['two', 'three']);
        expect(run.session.moveQueued(four!.id, null)).toBe(false);
        await run.session.dispose();
    });

    test('begins with the first task that waits where no message of a person opened the turn', async () => {
        const run = rig();
        run.session.wake({ text: 'A task settled.', label: 'Task done', taskIds: [] });
        await flush();
        await run.session.sendInput('one', { listed: true });
        await run.session.sendInput('two', { listed: true });
        expect(run.sent).toHaveLength(1);
        expect(waiting(run.session)).toEqual(['one', 'two']);
        expect(run.session.info.queueStarted).toBeUndefined();
        await finish(run);
        expect(started(run.session)).toEqual(['one: running']);
        expect(waiting(run.session)).toEqual(['two']);
        await run.session.dispose();
    });

    test('a turn of the CLI itself is stepped on by a message, as before, and not by a task', async () => {
        const run = rig();
        run.session.wake({ text: 'A task settled.', label: 'Task done', taskIds: [] });
        await flush();
        expect(await run.session.sendInput('stop that')).toMatchObject({ queued: false });
        await run.session.dispose();
    });

    test('a message that joins the running turn is no task', async () => {
        const run = await listOf('one');
        const taken = Promise.withResolvers<boolean>();
        run.backend.steerTurn = () => taken.promise;
        const steer = run.session.sendInput('look here', { delivery: 'steer' });
        expect(run.session.info.queue).toMatchObject([{ text: 'look here', steering: true }]);
        expect(run.session.info.queueStarted).toBeUndefined();
        taken.resolve(true);
        await steer;
        expect(run.session.info.queue).toEqual([]);
        await run.session.dispose();
    });
});

describe('a message sent into the running turn', () => {
    /* A chat at work on `one` with `tasks` behind it, whose turn takes no message in. */
    async function refusing(...tasks: string[]): Promise<Rig> {
        const run = await listOf('one', ...tasks);
        run.backend.steerTurn = async () => false;

        return run;
    }

    const steer = (run: Rig, text: string) => run.session.sendInput(text, { delivery: 'steer' });
    const undelivered = (run: Rig) =>
        (run.session.info.queue ?? []).flatMap((message) => (message.steering ? [`${message.text}: ${message.undelivered}`] : []));

    test('that the turn missed goes to the agent before the next task, and is no task itself', async () => {
        const run = await refusing('two');
        await steer(run, 'look here');
        expect(run.session.info.queue).toMatchObject([{ text: 'look here', steering: true }, { text: 'two' }]);
        expect(undelivered(run)).toEqual(['look here: undefined']);
        const messageId = run.session.info.queue![0]!.id;

        await finish(run);
        expect(sent(run)).toEqual(['one', 'look here']);
        expect(run.session.thread.find('user', (item) => item.text === 'look here')?.id).toBe(steeredItemId(messageId));
        expect(started(run.session)).toEqual(['one: done']);
        expect(waiting(run.session)).toEqual(['two']);

        await finish(run);
        expect(sent(run)).toEqual(['one', 'look here', 'two']);
        expect(started(run.session)).toEqual(['one: done', 'two: running']);
        await run.session.dispose();
    });

    test('is in the thread before it leaves the queue', async () => {
        const seen: string[] = [];

        const run = rig({
            emit: (event) => {
                if (event.type === 'item' && event.item.kind === 'user' && event.item.text === 'look here') {
                    seen.push('in the thread');
                } else if (event.type === 'info' && !event.info.queue?.some((message) => message.steering)) {
                    seen.push('out of the queue');
                }
            }
        });

        run.backend.steerTurn = async () => false;
        run.session.send('one');
        await flush();
        await steer(run, 'look here');
        seen.length = 0;
        await finish(run);
        expect(sent(run)).toEqual(['one', 'look here']);
        expect(seen[0]).toBe('in the thread');
        expect(seen).toContain('out of the queue');
        await run.session.dispose();
    });

    test('keeps its order when several were missed', async () => {
        const run = await refusing('two');
        await steer(run, 'first');
        await steer(run, 'second');
        await finish(run);
        await finish(run);
        await finish(run);
        expect(sent(run)).toEqual(['one', 'first', 'second', 'two']);
        await run.session.dispose();
    });

    test('keeps its quotes when it was missed, and the ones the text does not hold are dropped once', async () => {
        const run = await refusing('two');
        await run.session.sendInput(quoted, { delivery: 'steer', quotes: [quote, { from: 0, to: 900 }] });
        expect(run.session.info.queue?.[0]).toMatchObject({ steering: true, quotes: [quote] });
        await finish(run);
        expect(run.session.thread.find('user', (item) => item.text === quoted)?.quotes).toEqual([quote]);
        await run.session.dispose();
    });

    test('keeps its quotes while it waits for the person, and when they edit and send it', async () => {
        const run = await refusing();
        await run.session.sendInput(quoted, { delivery: 'steer', quotes: [quote] });
        run.session.cancel();
        await flush();
        const [message] = run.session.info.queue!;
        expect(message).toMatchObject({ undelivered: 'unsent', quotes: [quote] });
        run.session.editQueued(message!.id, quoted, { quotes: [quote] });
        expect(run.session.info.queue).toMatchObject([{ undelivered: 'unsent', quotes: [quote] }]);
        run.session.sendNow(message!.id);
        await flush();
        expect(run.session.thread.find('user', (item) => item.text === quoted)?.quotes).toEqual([quote]);
        await run.session.dispose();
    });

    test('makes no list where no task waits', async () => {
        const run = await refusing();
        await steer(run, 'look here');
        expect(run.session.info.queueStarted).toBeUndefined();
        await finish(run, 'Shall I?');
        expect(sent(run)).toEqual(['one', 'look here']);
        expect(run.session.info.queueAsked).toBeUndefined();
        expect(run.session.info.queue).toEqual([]);
        await run.session.dispose();
    });

    test('goes out while the person holds the list, which stays held after it', async () => {
        const run = await refusing('two');
        run.session.stopQueue(true);
        await steer(run, 'look here');
        await finish(run);
        expect(sent(run)).toEqual(['one', 'look here']);
        await finish(run);
        expect(sent(run)).toEqual(['one', 'look here']);
        expect(run.session.info).toMatchObject({ queueStops: true, queuePaused: true });
        expect(waiting(run.session)).toEqual(['two']);
        await run.session.dispose();
    });

    test('is no answer to a question the agent asked after it', async () => {
        const run = await refusing('two');
        await steer(run, 'look here');
        await finish(run, 'Shall I keep the color?');
        expect(sent(run)).toEqual(['one', 'look here']);
        expect(started(run.session)).toEqual(['one: running']);
        await finish(run);
        expect(sent(run)).toEqual(['one', 'look here']);
        expect(run.session.info.queueAsked).toBeDefined();

        await run.session.sendInput('Yes');
        await flush();
        await finish(run);
        expect(sent(run)).toEqual(['one', 'look here', 'Yes', 'two']);
        await run.session.dispose();
    });

    test('waits for the person after Stop, while a task they let go passes it', async () => {
        const run = await refusing('two');
        await steer(run, 'look here');
        run.session.cancel(false, true);
        run.event({ type: 'turn.done', state: 'aborted', costUsd: 0 });
        await flush();
        expect(sent(run)).toEqual(['one']);
        expect(undelivered(run)).toEqual(['look here: unsent']);

        run.session.stopQueue(false);
        await flush();
        expect(sent(run)).toEqual(['one', 'two']);
        await finish(run);
        expect(sent(run)).toEqual(['one', 'two']);
        expect(run.session.info.queueStarted).toBeUndefined();

        const { id } = run.session.info.queue![0]!;
        expect(run.session.sendNow(id)).toBe(true);
        await flush();
        expect(sent(run)).toEqual(['one', 'two', 'look here']);
        expect(run.session.info.queue).toEqual([]);
        await run.session.dispose();
    });

    test('written after Stop goes out once the turn ended, and the one before it does not', async () => {
        const run = await refusing('two');
        run.backend.interrupt = () => undefined;
        await steer(run, 'before');
        run.session.cancel(false, true);
        await steer(run, 'after');
        run.event({ type: 'turn.done', state: 'aborted', costUsd: 0 });
        await flush();
        expect(sent(run)).toEqual(['one', 'after']);
        expect(undelivered(run)).toEqual(['before: unsent']);
        await run.session.dispose();
    });

    test.each([
        ['an error', { error: 'broken' }],
        ['a usage limit', { error: 'limit', limit: { kind: 'usage' as const, resetsAt: 100000 } }]
    ])('waits for the person after %s and can be removed', async (_, end) => {
        const run = await refusing('two');
        await steer(run, 'look here');
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, ...end });
        await flush();
        expect(sent(run)).toEqual(['one']);
        expect(undelivered(run)).toEqual(['look here: unsent']);
        expect(run.session.unqueue(run.session.info.queue![0]!.id)?.text).toBe('look here');
        expect(waiting(run.session)).toEqual(['two']);
        await run.session.dispose();
    });

    test.each([
        ['an error', { error: 'broken' }],
        ['a usage limit', { error: 'limit', limit: { kind: 'usage' } }]
    ] as const)('waits for the person when the turn ends in %s', async (_end, end) => {
        const run = await refusing('two');
        await steer(run, 'look here');
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, ...end });
        await flush();
        expect(sent(run)).toEqual(['one']);
        expect(undelivered(run)).toEqual(['look here: unsent']);
        await run.session.dispose();
    });

    test('waits for the person when the process goes with the turn', async () => {
        const run = await refusing();
        await steer(run, 'look here');
        run.event({ type: 'exit', message: 'gone' } as unknown as Parameters<Rig['event']>[0]);
        await flush();
        expect(sent(run)).toEqual(['one']);
        expect(undelivered(run)).toEqual(['look here: unsent']);
        await run.session.dispose();
    });

    test('is never sent again by itself when its acknowledgement was lost', async () => {
        const run = await listOf('one');

        run.backend.steerTurn = async () => {
            throw new Error('lost connection');
        };

        expect(await steer(run, 'look here')).toMatchObject({ queued: true });
        expect(undelivered(run)).toEqual(['look here: unsure']);
        await finish(run);
        expect(await run.session.sendInput('something else')).toMatchObject({ queued: false });
        await flush();
        await finish(run);
        expect(sent(run)).toEqual(['one', 'something else']);
        expect(undelivered(run)).toEqual(['look here: unsure']);
        await run.session.dispose();
    });

    test('that was under way when the host went down is kept for the person', async () => {
        const run = await listOf('one', 'two');
        run.backend.steerTurn = () => new Promise(() => undefined);
        void steer(run, 'look here');
        const next = reloaded(run);
        expect(undelivered(next)).toEqual(['look here: unsure']);
        next.session.stopQueue(false);
        await flush();
        expect(sent(next)).toEqual(['two']);
        await run.session.dispose();
        await next.session.dispose();
    });

    test('cannot be edited, moved or withdrawn while it is under way', async () => {
        const run = await listOf('one', 'two');
        run.backend.steerTurn = () => new Promise(() => undefined);
        void steer(run, 'look here');
        const [message, two] = run.session.info.queue!;
        expect(run.session.unqueue(message!.id)).toBeNull();
        expect(run.session.editQueued(message!.id, 'other')).toBeNull();
        expect(run.session.moveQueued(message!.id, two!.id)).toBe(false);
        expect(run.session.sendNow(message!.id)).toBe(false);
        expect(run.session.moveQueued(two!.id, null)).toBe(true);
        expect(waiting(run.session)).toEqual(['look here', 'two']);
        await run.session.dispose();
    });
});

describe('Send now on a task while a turn runs', () => {
    test('hands it to that turn, and it leaves the list', async () => {
        const run = await listOf('one', 'two', 'three');
        const steered: TurnInput[] = [];
        const taken = Promise.withResolvers<boolean>();

        run.backend.steerTurn = (input) => {
            steered.push(input);

            return taken.promise;
        };

        const { id } = run.session.info.queue![1]!;
        const turnId = run.session.info.activeTurnId!;
        expect(run.session.sendNow(id)).toBe(true);
        expect(run.session.info.queue).toMatchObject([{ text: 'three', steering: true }, { text: 'two' }]);
        taken.resolve(true);
        await flush();
        expect(steered).toMatchObject([{ text: 'three', byPerson: true }]);
        expect(run.session.info.activeTurnId).toBe(turnId);
        expect(run.session.thread.find('user', (item) => item.text === 'three')).toMatchObject({ id: steeredItemId(id), turnId });
        expect(waiting(run.session)).toEqual(['two']);
        await run.session.dispose();
    });

    test('goes ahead of the list as its own turn when the turn missed it', async () => {
        const run = await listOf('one', 'two', 'three');
        run.backend.steerTurn = async () => false;
        run.session.sendNow(run.session.info.queue![1]!.id);
        await flush();
        await finish(run);
        expect(sent(run)).toEqual(['one', 'three']);
        expect(started(run.session)).toEqual(['one: done']);
        await run.session.dispose();
    });

    test('stops the turn where the provider cannot steer', async () => {
        const run = await listOf('one', 'two', 'three');
        run.session.sendNow(run.session.info.queue![1]!.id);
        await flush();
        expect(sent(run)).toEqual(['one', 'three']);
        expect(started(run.session)).toEqual(['one: stopped', 'three: running']);
        await run.session.dispose();
    });
});

describe('a pause a person sets', () => {
    test('lets the running task end and sends nothing after it until the person lifts it', async () => {
        const run = await listOf('one', 'two', 'three');
        run.session.stopQueue(true);
        expect(run.session.info.activeTurnId).not.toBeNull();
        await finish(run);
        expect(sent(run)).toEqual(['one']);
        expect(run.session.info).toMatchObject({ queueStops: true, queuePaused: true });
        expect(started(run.session)).toEqual(['one: done']);

        run.session.stopQueue(false);
        await flush();
        expect(sent(run)).toEqual(['one', 'two']);
        expect(run.session.info.queueStops).toBeUndefined();
        await finish(run);
        expect(sent(run)).toEqual(['one', 'two', 'three']);
        await run.session.dispose();
    });

    test('taken back while the task still runs changes nothing', async () => {
        const run = await listOf('one', 'two');
        run.session.stopQueue(true);
        run.session.stopQueue(false);
        expect(sent(run)).toEqual(['one']);
        await finish(run);
        expect(sent(run)).toEqual(['one', 'two']);
        await run.session.dispose();
    });

    test('stays through a task the person sends now, one they add and a word to the agent', async () => {
        const run = await listOf('one', 'two', 'three');
        run.session.stopQueue(true);
        await finish(run);
        run.session.sendNow(run.session.info.queue![1]!.id);
        await flush();
        expect(sent(run)).toEqual(['one', 'three']);
        await finish(run);

        expect(await run.session.sendInput('four', { listed: true })).toMatchObject({ queued: true });
        expect(waiting(run.session)).toEqual(['two', 'four']);
        expect(await run.session.sendInput('and what about this?')).toMatchObject({ queued: false });
        await flush();
        await finish(run);
        expect(sent(run)).toEqual(['one', 'three', 'and what about this?']);
        expect(started(run.session)).toEqual(['one: done', 'three: done']);
        expect(run.session.info.queueStops).toBe(true);
        await run.session.dispose();
    });

    test('goes with the list', async () => {
        const run = await listOf('one', 'two');
        run.session.stopQueue(true);
        run.session.unqueue(run.session.info.queue![0]!.id);
        expect(run.session.info.queueStops).toBeUndefined();
        run.session.stopQueue(true);
        expect(run.session.info.queueStops).toBeUndefined();
        await run.session.dispose();
    });
});

describe('a turn that ends with a question', () => {
    test('holds the list, takes what the person writes as the answer, and goes on once that turn is done', async () => {
        const run = await listOf('one', 'two');
        const asking = run.session.info.activeTurnId!;
        await finish(run, 'The icon stays. Shall I keep the color as well?');
        expect(sent(run)).toEqual(['one']);
        expect(run.session.info).toMatchObject({ queueAsked: { turnId: asking }, queuePaused: true });

        // An older client says `queue` with every message, also with the answer.
        expect(await run.session.sendInput('Yes, both', { delivery: 'queue' })).toMatchObject({ queued: false });
        await flush();
        expect(sent(run)).toEqual(['one', 'Yes, both']);
        expect(run.session.info.queueAsked).toBeUndefined();
        expect(started(run.session)).toEqual(['one: running']);

        await finish(run);
        expect(sent(run)).toEqual(['one', 'Yes, both', 'two']);
        expect(started(run.session)).toEqual(['one: done', 'two: running']);
        await run.session.dispose();
    });

    test('takes another task without going on, and goes on when the person says so', async () => {
        const run = await listOf('one', 'two');
        await finish(run, 'Shall I?');
        await run.session.sendInput('three', { listed: true });
        expect(waiting(run.session)).toEqual(['two', 'three']);
        expect(sent(run)).toEqual(['one']);
        run.session.sendNow(run.session.info.queue![0]!.id);
        await flush();
        expect(sent(run)).toEqual(['one', 'two']);
        expect(run.session.info.queueAsked).toBeUndefined();
        expect(started(run.session)).toEqual(['one: done', 'two: running']);
        await run.session.dispose();
    });

    test('says nothing where no task waits', async () => {
        const run = await listOf('one');
        await finish(run, 'Shall I?');
        expect(run.session.info.queueAsked).toBeUndefined();
        expect(await run.session.sendInput('Yes')).toMatchObject({ queued: false });
        await run.session.dispose();
    });
});

describe('a task that does not end well', () => {
    test('holds the list after Stop, and a steer goes to the agent ahead of it', async () => {
        const run = await listOf('one', 'two');
        run.session.cancel(false, true);
        await flush();
        expect(run.session.info.queuePaused).toBe(true);
        expect(started(run.session)).toEqual(['one: stopped']);
        expect(sent(run)).toEqual(['one']);

        expect(await run.session.sendInput('not like that', { delivery: 'steer' })).toMatchObject({ queued: false });
        await flush();
        expect(sent(run)).toEqual(['one', 'not like that']);
        expect(started(run.session)).toEqual(['one: running']);
        await finish(run);
        expect(sent(run)).toEqual(['one', 'not like that', 'two']);
        await run.session.dispose();
    });

    test('holds the list after an error until the person lets it go', async () => {
        const run = await listOf('one', 'two');
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, error: 'broken' });
        await flush();
        expect(started(run.session)).toEqual(['one: failed']);
        expect(sent(run)).toEqual(['one']);
        run.session.stopQueue(false);
        await flush();
        expect(sent(run)).toEqual(['one', 'two']);
        await run.session.dispose();
    });

    test('holds the list behind a usage limit and goes on with the same task after the reset', async () => {
        let owed = false;

        const run = rig({
            limitResume: {
                allowed: () => true,
                now: () => 1000,
                owe: async () => {
                    owed = true;
                },
                lapse: async () => {
                    owed = false;
                },
                owed: () => owed
            }
        });

        run.session.send('one');
        await flush();
        const limited = run.session.info.activeTurnId!;
        await run.session.sendInput('two');
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, limit: { kind: 'usage', resetsAt: 100000 }, error: 'limit' });
        await flush();
        expect(sent(run)).toEqual(['one']);
        expect(started(run.session)).toEqual(['one: failed']);

        expect(run.session.takeUpAfterLimit(limited)).toBe('opened');
        await flush();
        expect(started(run.session)).toEqual(['one: running']);
        await finish(run);
        expect(started(run.session)).toEqual(['one: done', 'two: running']);
        expect(run.sent.at(-1)?.text).toBe('two');
        await run.session.dispose();
    });

    test('is still under way while the agents it left in the background work', async () => {
        const run = await listOf('one', 'two');

        run.event({
            type: 'task.started',
            ref: 'agent',
            taskId: 'native-agent',
            subagentType: null,
            description: 'Look around',
            prompt: null,
            background: true
        } as unknown as Parameters<Rig['event']>[0]);
        await finish(run, 'An agent is on it.');
        expect(run.session.info.delegating).toBe(true);
        expect(sent(run)).toEqual(['one']);
        expect(started(run.session)).toEqual(['one: running']);
        expect(run.session.info.queueHeld).toEqual({});

        run.event({ type: 'task.done', ref: 'agent', taskId: 'native-agent', summary: 'Complete', ok: true } as unknown as Parameters<Rig['event']>[0]);
        await flush();
        // Claude Code opens a turn of its own to report on it, which is still the first task's.
        expect(sent(run)).toEqual(['one']);
        run.event({ type: 'text.delta', ref: 'report', text: 'The agent' });
        expect(run.session.info.activeTurnId).not.toBeNull();
        await run.session.sendInput('three');
        expect(sent(run)).toEqual(['one']);
        expect(started(run.session)).toEqual(['one: running']);
        await finish(run, 'The agent found it.');
        expect(sent(run)).toEqual(['one', 'two']);
        expect(started(run.session)).toEqual(['one: done', 'two: running']);
        await run.session.dispose();
    });
});

describe('a list the host went down with', () => {
    test('keeps its order, its files and what went out, and waits for the person', async () => {
        const run = await listOf('one', 'two');
        await finish(run);
        await run.session.sendInput('three', { attachments: [picture] });
        await run.session.sendInput('four');
        const next = reloaded(run);
        expect(started(next.session)).toEqual(['one: done', 'two: stopped']);
        expect(waiting(next.session)).toEqual(['three', 'four']);
        expect(next.session.info.queuePaused).toBe(true);
        await flush();
        expect(next.sent).toEqual([]);

        next.session.stopQueue(false);
        await flush();
        expect(next.sent).toMatchObject([{ text: 'three', attachments: [picture] }] satisfies Partial<TurnInput>[]);
        await run.session.dispose();
        await next.session.dispose();
    });

    test('still knows a pause and a question', async () => {
        const run = await listOf('one', 'two');
        run.session.stopQueue(true);
        await finish(run, 'Shall I?');
        const next = reloaded(run);
        expect(next.session.info).toMatchObject({ queueStops: true, queueAsked: run.session.info.queueAsked! });
        expect(await next.session.sendInput('Yes')).toMatchObject({ queued: false });
        await flush();
        await finish(next);
        expect(next.sent.map((input) => input.text)).toEqual(['Yes']);
        expect(waiting(next.session)).toEqual(['two']);
        await run.session.dispose();
        await next.session.dispose();
    });

    test('is gone after a clear and once the host ends the chat', async () => {
        const cleared = await listOf('one', 'two');
        cleared.session.stopQueue(true);
        await cleared.session.clear(true);
        expect(cleared.session.info).toMatchObject({ queue: [], queuePaused: false });
        expect(cleared.session.info.queueStarted ?? cleared.session.info.queueStops).toBeUndefined();

        const ended = await listOf('one', 'two');
        ended.session.end('Stopped');
        expect(ended.session.info.queue).toEqual([]);
        expect(ended.session.info.queueStarted).toBeUndefined();
        await cleared.session.dispose();
        await ended.session.dispose();
    });
});
