import { describe, expect, test } from 'bun:test';
import type { ChatEvent, ChatInfo, ChatItem, ChatOutputSchema, ChatTurnItem, Task } from '@adecore/agent-contracts';
import type { BackendEvent, BackendHost, BackendLaunch, TurnInput } from '../backends/backend.ts';
import { ClaudeBackend } from '../backends/claude-backend.ts';
import { ChatError } from '../chat-error.ts';
import { createGrokProvider } from '../providers/acp-vendors.ts';
import { ModelCatalog } from '../providers/catalog.ts';
import type { ChatProvider } from '../providers/provider.ts';
import { outputSchemaSupport } from '../providers/schema-support.ts';
import { giveTaskHandler } from '../tasks/give-task.ts';
import type { GiveTaskEntry } from '../tasks/task-work.ts';
import { fakeClaude } from '../testing/fake-claude.ts';
import { inProcess } from '../testing/fake-cli.ts';
import { fakeCodexWith, type FakeCodexOptions } from '../testing/fake-codex.ts';
import { claudeProvider, codexProvider } from '../testing/providers.ts';
import { chatWatch, codexSession, flush, info } from './chat-session.fixture.test.ts';
import { ChatSession } from './chat-session.ts';

const COUNT: ChatOutputSchema = { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'], additionalProperties: false };
const WORD: ChatOutputSchema = { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] };

interface Started {
    launch: BackendLaunch;
    host: BackendHost;
    sent: TurnInput[];
    gone: boolean;
}

/* Three models of a provider whose catalog says of the first that it answers in a schema and of the second that it does not. */
function modelCatalog(): ModelCatalog {
    return new ModelCatalog({
        defaultModel: 'yes',
        profiles: { plain: { options: [], contextWindowTokens: {} } },
        models: [
            { slug: 'yes', name: 'Yes', profile: 'plain', structuredOutput: true },
            { slug: 'no', name: 'No', profile: 'plain', structuredOutput: false },
            { slug: 'unsaid', name: 'Unsaid', profile: 'plain' }
        ]
    });
}

/* An agent that says only once it started whether it takes a schema. */
function lateProvider(announces: 'turn' | undefined): { provider: ChatProvider; announce: () => void } {
    const capabilities = { ...codexProvider.capabilities };
    delete capabilities.structuredOutput;
    let known = false;

    return {
        provider: { ...codexProvider, name: 'Late', capabilities, structuredOutputKnown: () => known },
        announce: () => {
            known = true;

            if (announces !== undefined) {
                capabilities.structuredOutput = announces;
            }
        }
    };
}

/* A chat whose every process the test speaks for. */
function chat(
    provider: ChatProvider = claudeProvider,
    patch: Partial<ChatInfo> = {},
    items: ChatItem[] = [],
    emit: (event: ChatEvent) => void = () => undefined,
    start: () => Promise<void> | void = () => undefined,
    beforeSend: () => void = () => undefined
) {
    const started: Started[] = [];

    const session = new ChatSession({
        info: info({ provider: provider.kind, selection: provider.catalog.normalize(undefined), ...patch }),
        items,
        env: () => ({}),
        emit,
        persist: () => undefined,
        persistSoon: () => undefined,
        limitResume: { allowed: () => true, now: () => 1000, owe: async () => undefined, lapse: async () => undefined, owed: () => false },
        provider: {
            ...provider,
            createBackend: (launch, host) => {
                const process: Started = { launch, host, sent: [], gone: false };
                started.push(process);

                return {
                    get running() {
                        return !process.gone;
                    },
                    pid: null,
                    start: async () => start(),
                    sendTurn: (input) => {
                        beforeSend();
                        process.sent.push(input);
                    },
                    steerTurn: async () => true,
                    compact: () => undefined,
                    interrupt: () => host.onEvent({ type: 'turn.done', state: 'aborted', costUsd: 0 }),
                    respondApproval: () => false,
                    respondQuestion: () => false,
                    stop: () => undefined,
                    dispose: async () => {
                        process.gone = true;
                    }
                };
            }
        }
    });

    const event = (told: BackendEvent): void => started.at(-1)!.host.onEvent(told);
    const done = (answer?: unknown): void =>
        event({ type: 'turn.done', state: 'done', costUsd: 0, ...(answer === undefined ? {} : { answer: { value: answer } }) });
    const turns = (): ChatTurnItem[] => turnsOf(session);

    return { session, started, event, done, turns };
}

function turnsOf(session: ChatSession): ChatTurnItem[] {
    return session.thread.list().filter((item): item is ChatTurnItem => item.kind === 'turn');
}

/* Settles once the chat has no open turn, looked at after every change it tells of, so a slow machine only takes longer. */
async function settled(session: ChatSession, watch: ReturnType<typeof chatWatch>): Promise<ChatTurnItem> {
    await watch.until(() => session.info.activeTurnId === null);

    return turnsOf(session).at(-1)!;
}

describe('what comes of a schema', () => {
    test('a valid answer, an invalid one and none at all all end the turn as done', async () => {
        const run = chat();

        for (const answer of [{ count: 3 }, { count: 'three' }, undefined]) {
            run.session.send('count', { outputSchema: COUNT });
            await flush();
            run.done(answer);
        }

        expect(run.turns().map((turn) => [turn.state, turn.structuredOutput])).toEqual([
            ['done', { state: 'valid', value: { count: 3 } }],
            ['done', { state: 'invalid', errors: ['/count: must be integer'], value: { count: 'three' } }],
            ['done', { state: 'missing' }]
        ]);
        expect(run.session.info.queuePaused ?? false).toBe(false);
    });

    test('a turn that failed or was stopped has no answer, and neither has one that was asked for none', async () => {
        const run = chat();
        run.session.send('count', { outputSchema: COUNT });
        await flush();
        run.event({ type: 'turn.done', state: 'error', costUsd: 0, error: 'overloaded' });
        run.session.send('count', { outputSchema: COUNT });
        await flush();
        run.session.cancel();
        run.session.send('hello');
        await flush();
        run.done();

        expect(run.turns().map((turn) => [turn.state, turn.structuredOutput])).toEqual([
            ['error', undefined],
            ['aborted', undefined],
            ['done', undefined]
        ]);
    });
});

describe('a limit that lifted', () => {
    const LIMITED: BackendEvent = { type: 'turn.done', state: 'error', costUsd: 0, error: 'limit', limit: { kind: 'usage', resetsAt: 5000 } };

    test('takes the turn up again in its schema', async () => {
        const run = chat(codexProvider);
        run.session.send('count', { outputSchema: COUNT });
        await flush();
        run.event(LIMITED);

        expect(run.session.takeUpAfterLimit(run.turns()[0]!.id)).toBe('opened');
        await flush();
        run.done({ count: 3 });

        expect(run.started[0]!.sent.map((input) => input.outputSchema)).toEqual([COUNT, COUNT]);
        expect(run.turns().map((turn) => [turn.state, turn.structuredOutput])).toEqual([
            ['error', undefined],
            ['done', { state: 'valid', value: { count: 3 } }]
        ]);
    });

    test('takes up a compaction without one, and the work before it still owes its answer', async () => {
        const run = chat(codexProvider);
        run.session.send('hand it out', { outputSchema: COUNT });
        await flush();
        run.done();
        run.session.compact();
        await flush();
        run.event(LIMITED);

        expect(run.session.takeUpAfterLimit(run.turns()[1]!.id)).toBe('opened');
        await flush();
        run.done();
        run.session.wake({ text: 'the task is done', label: 'Task', taskIds: ['task-1'], work: 'continued' });
        await flush();
        run.done({ count: 4 });

        expect(run.turns().map((turn) => [turn.outputSchema, turn.structuredOutput])).toEqual([
            [COUNT, { state: 'missing' }],
            [undefined, undefined],
            [undefined, undefined],
            [COUNT, { state: 'valid', value: { count: 4 } }]
        ]);
    });
});

describe('a turn the agent opened, which the next message closes', () => {
    for (const [provider, next] of [
        [claudeProvider, COUNT],
        [codexProvider, undefined]
    ] as const) {
        test(`is missing its answer on ${provider.name} from the moment it is done`, async () => {
            const told: ChatTurnItem[] = [];
            const run = chat(provider, {}, [], (event) => {
                if (event.type === 'item' && event.item.kind === 'turn') {
                    told.push(event.item);
                }
            });
            run.session.send('count', { outputSchema: COUNT });
            await flush();
            run.done({ count: 1 });
            const woken = run.session.wake({ text: 'the task is done', label: 'Task', taskIds: ['task-1'], work: 'continued' })!;
            await flush();
            run.session.send('and now?', { outputSchema: next });
            await flush();

            expect(run.turns().find((turn) => turn.id === woken)).toMatchObject({ state: 'done', structuredOutput: { state: 'missing' } });
            expect(told.filter((turn) => turn.state === 'done' && turn.outputSchema !== undefined && turn.structuredOutput === undefined)).toEqual([]);
            expect(run.turns().at(-1)).toMatchObject({ state: 'running' });
        });
    }
});

describe('a schema that is refused', () => {
    test('on a CLI that takes none, before anything starts', () => {
        const { structuredOutput: _none, ...capabilities } = codexProvider.capabilities;
        const run = chat({ ...codexProvider, capabilities });

        expect(() => run.session.send('count', { outputSchema: COUNT })).toThrow(expect.objectContaining({ code: 'output-schema-unsupported' }));
        expect(run.started).toHaveLength(0);
        expect(run.session.thread.list()).toHaveLength(0);
    });

    test('when no answer can be held to it', async () => {
        const run = chat();
        const outputSchema = { type: 'object', properties: { at: { pattern: '^(a+)+$' } } };

        await expect(run.session.sendInput('count', { outputSchema })).rejects.toMatchObject({ code: 'output-schema-invalid' });
        expect(run.started).toHaveLength(0);
    });
});

describe('a schema on a model that takes none', () => {
    const notes = (session: ChatSession): string[] =>
        session.thread.list().flatMap((item) => (item.kind === 'note' && item.level === 'error' ? [item.text] : []));

    test('is refused by the name of the model, before anything starts', () => {
        const run = chat({ ...codexProvider, catalog: modelCatalog() }, { selection: { model: 'no', options: {} } });

        expect(() => run.session.send('count', { outputSchema: COUNT })).toThrow(
            expect.objectContaining({ code: 'output-schema-unsupported', message: 'No cannot answer in a JSON Schema' })
        );
        expect(run.started).toHaveLength(0);
        expect(run.session.thread.list()).toHaveLength(0);
    });

    test('a model the catalog says nothing of, or no longer has, is taken unless the provider answers by model', async () => {
        for (const byModel of [false, true]) {
            const catalog = modelCatalog();
            const provider: ChatProvider = { ...codexProvider, catalog, ...(byModel ? { structuredOutputByModel: true } : {}) };
            const accepted: boolean[] = [];

            // `normalize` keeps an unknown model from being picked, but a list the agent reports can drop the one a chat is on.
            const dropped = chat(provider, { selection: { model: 'yes', options: {} } });
            const unsaid = chat(provider, { selection: { model: 'unsaid', options: {} } });
            const marked = chat({ ...provider, catalog: modelCatalog() }, { selection: { model: 'yes', options: {} } });
            catalog.adopt([{ slug: 'unsaid', name: 'Unsaid' }], 'unsaid');

            for (const run of [marked, unsaid, dropped]) {
                try {
                    run.session.send('count', { outputSchema: COUNT });
                    accepted.push(true);
                } catch {
                    accepted.push(false);
                }
            }

            await flush();
            expect(accepted).toEqual([true, !byModel, !byModel]);
        }
    });

    test('ends the turn of a queued message when the model changed while it waited, and its prompt goes nowhere', async () => {
        const run = chat({ ...codexProvider, catalog: modelCatalog() });
        run.session.send('work');
        await flush();
        const { turnId } = run.session.send('count', { outputSchema: COUNT });
        run.session.send('later');
        run.session.configure({ selection: { model: 'no', options: {} } });
        run.done();
        await flush();

        expect(run.turns().find((turn) => turn.id === turnId)).toMatchObject({ state: 'error', errorCode: 'output-schema-unsupported' });
        expect(run.turns().find((turn) => turn.id === turnId)?.structuredOutput).toBeUndefined();
        expect(notes(run.session)).toEqual(['No cannot answer in a JSON Schema']);
        expect(run.started).toHaveLength(1);
        expect(run.started[0]!.sent.map((input) => input.text)).toEqual(['work']);
        expect(run.session.info).toMatchObject({ activeTurnId: null, queuePaused: true, queue: [{ text: 'later' }] });
    });

    test('runs a queued message when the model changed back in time', async () => {
        const run = chat({ ...codexProvider, catalog: modelCatalog() });
        run.session.send('work');
        await flush();
        run.session.send('count', { outputSchema: COUNT });
        run.session.configure({ selection: { model: 'no', options: {} } });
        run.session.configure({ selection: { model: 'yes', options: {} } });
        run.done();
        await flush();
        run.done({ count: 1 });

        expect(run.turns().at(-1)).toMatchObject({ state: 'done', structuredOutput: { state: 'valid' } });
    });

    test('fails a wake that owes an answer in one, rather than run it without', async () => {
        const run = chat({ ...codexProvider, catalog: modelCatalog() });
        run.session.send('count', { outputSchema: COUNT });
        await flush();
        run.done();
        run.session.configure({ selection: { model: 'no', options: {} } });
        const woken = run.session.wake({ text: 'the task is done', label: 'Task', taskIds: ['task-1'], work: 'continued' })!;
        await flush();

        expect(run.turns().find((turn) => turn.id === woken)).toMatchObject({ state: 'error', errorCode: 'output-schema-unsupported' });
        expect(run.started.flatMap(({ sent }) => sent)).toHaveLength(1);
    });

    test('fails a turn a restart takes up again, before a process starts', async () => {
        const turn: ChatTurnItem = {
            id: 'turn-1',
            kind: 'turn',
            createdAt: 1,
            turnId: 'turn-1',
            state: 'running',
            outputSchema: COUNT,
            endedAt: null,
            costUsd: 0
        };
        const provider = { ...codexProvider, catalog: modelCatalog() };
        const run = chat(provider, { activeTurnId: 'turn-1', agentSessionId: 'conversation', selection: { model: 'no', options: {} } }, [turn]);
        await run.session.resume('turn-1', 2, { prompt: 'go on', note: 'restarted', preamble: null });

        expect(run.turns()[0]).toMatchObject({ state: 'error', errorCode: 'output-schema-unsupported' });
        expect(run.turns()[0]!.resumePending).toBeUndefined();
        expect(run.started).toHaveLength(0);
        expect(run.session.info.activeTurnId).toBeNull();
    });
});

test('a host can ask beforehand whether a model takes a schema', () => {
    const catalog = modelCatalog();
    const { provider: late, announce } = lateProvider('turn');
    const { structuredOutput: _none, ...capabilities } = codexProvider.capabilities;
    const ask = (provider: ChatProvider, started = false) =>
        ['yes', 'unsaid', 'no'].map((model) => outputSchemaSupport({ ...provider, catalog }, model, started));

    expect(ask(codexProvider)).toEqual(['supported', 'supported', 'unsupported-model']);
    expect(ask({ ...codexProvider, structuredOutputByModel: true })).toEqual(['supported', 'unsupported-model', 'unsupported-model']);
    expect(ask({ ...codexProvider, capabilities })).toEqual(['unsupported-provider', 'unsupported-provider', 'unsupported-model']);
    expect(ask(createGrokProvider({}))).toEqual(['unknown', 'unknown', 'unsupported-model']);
    expect(ask(late)).toEqual(['unknown', 'unknown', 'unsupported-model']);
    expect(ask(late, true)).toEqual(['unsupported-provider', 'unsupported-provider', 'unsupported-model']);
    announce();
    expect(ask(late)).toEqual(['supported', 'supported', 'unsupported-model']);
});

describe('an agent that says only at its start whether it takes a schema', () => {
    test('is never sent the prompt when it takes none, and refuses the next one at once', async () => {
        const { provider, announce } = lateProvider(undefined);
        const run = chat(provider, {}, [], undefined, announce);
        run.session.send('count', { outputSchema: COUNT });
        await flush();

        expect(run.turns()[0]).toMatchObject({ state: 'error', errorCode: 'output-schema-unsupported' });
        expect(run.started.map(({ sent }) => sent)).toEqual([[]]);
        expect(() => run.session.send('count', { outputSchema: COUNT })).toThrow(expect.objectContaining({ code: 'output-schema-unsupported' }));

        run.session.send('hello');
        await flush();
        run.done();

        expect(run.started.map(({ sent }) => sent.map((input) => input.text))).toEqual([['hello']]);
        expect(run.turns().at(-1)).toMatchObject({ state: 'done' });
        expect(run.turns().at(-1)!.errorCode).toBeUndefined();
    });

    test('is asked only once its start is over, on the model it was started on', async () => {
        const { provider, announce } = lateProvider('turn');
        const starting = Promise.withResolvers<void>();
        const run = chat({ ...provider, catalog: modelCatalog(), structuredOutputByModel: true }, {}, [], undefined, () => starting.promise);
        run.session.send('count', { outputSchema: COUNT });
        await flush();
        expect(run.turns()[0]!.state).toBe('running');
        expect(run.started[0]!.sent).toHaveLength(0);

        announce();
        await flush();
        expect(run.started[0]!.sent).toHaveLength(0);

        starting.resolve();
        await flush();
        expect(run.started[0]!.sent.map((input) => input.outputSchema)).toEqual([COUNT]);
    });
});

test('a backend that finds out only at the send that it cannot ask for a schema ends the turn, a resumed one too', async () => {
    const turn: ChatTurnItem = {
        id: 'turn-1',
        kind: 'turn',
        createdAt: 1,
        turnId: 'turn-1',
        state: 'running',
        outputSchema: COUNT,
        endedAt: null,
        costUsd: 0
    };
    const refuse = (): void => {
        throw new ChatError('output-schema-unsupported', 'It cannot answer in a JSON Schema');
    };
    const sent = chat(codexProvider, {}, [], undefined, undefined, refuse);
    sent.session.send('count', { outputSchema: COUNT });
    await flush();
    const resumed = chat(codexProvider, { activeTurnId: 'turn-1', agentSessionId: 'conversation' }, [turn], undefined, undefined, refuse);
    await resumed.session.resume('turn-1', 2, { prompt: 'go on', note: 'restarted', preamble: null });

    for (const run of [sent, resumed]) {
        expect(run.turns()).toMatchObject([{ state: 'error', errorCode: 'output-schema-unsupported' }]);
        expect(run.turns()[0]!.resumePending).toBeUndefined();
        expect(run.session.info.activeTurnId).toBeNull();
    }
});

test('a schema the agent or its API turned down has a code of its own, which a turn without a schema never gets', async () => {
    const run = chat();
    const refused: BackendEvent = { type: 'turn.done', state: 'error', costUsd: 0, error: 'Invalid schema for response_format', schemaRefused: true };
    run.session.send('count', { outputSchema: COUNT });
    await flush();
    run.event(refused);
    run.session.send('hello');
    await flush();
    run.event(refused);

    expect(run.turns().map((turn) => [turn.state, turn.errorCode, turn.structuredOutput])).toEqual([
        ['error', 'output-schema-refused', undefined],
        ['error', undefined, undefined]
    ]);
    expect(run.session.thread.list().find((item) => item.kind === 'note')).toMatchObject({ level: 'error', text: 'Invalid schema for response_format' });
});

test('a CLI that ends over the schema it was started with gives its turn the same code', async () => {
    const run = chat();
    run.session.send('count', { outputSchema: COUNT });
    await flush();
    run.event({ type: 'exit', exitCode: 1, stderr: 'not a valid JSON Schema', schemaRefused: true });

    expect(run.turns()).toMatchObject([{ state: 'error', errorCode: 'output-schema-refused' }]);
});

describe('a CLI that takes a schema at its start', () => {
    test('keeps its process for the same schema, and goes on in a new one for another or none', async () => {
        const run = chat();

        for (const outputSchema of [COUNT, { ...COUNT }, WORD, undefined, undefined]) {
            run.session.send('go', { outputSchema });
            await flush();
            run.event({ type: 'session', agentSessionId: 'conversation', model: null });
            run.done();
        }

        expect(run.started.map(({ launch, sent }) => [launch.outputSchema, launch.resume, sent.length])).toEqual([
            [COUNT, null, 2],
            [WORD, 'conversation', 1],
            [undefined, 'conversation', 2]
        ]);
    });

    test('holds a message with another schema until its background work ended, and says so', async () => {
        const run = chat();
        run.session.send('research');
        await flush();
        run.event({ type: 'task.started', ref: 'agent', taskId: 'agent', description: 'Research', subagentType: null, prompt: null, background: true });
        run.done();

        const asked = run.session.send('count', { outputSchema: COUNT });
        expect(asked.queued).toBe(true);
        expect(run.started).toHaveLength(1);
        expect(run.session.info.queueHeld).toBeDefined();
        expect(run.session.thread.list().findLast((item) => item.kind === 'note')).toMatchObject({
            text: expect.stringContaining('the answer format changed')
        });

        // The CLI reports on the work in a turn of its own, after which the message goes out.
        run.event({ type: 'task.done', ref: 'agent', summary: 'done', ok: true });
        run.event({ type: 'text.done', ref: 'report', text: 'The research is done.' });
        run.done();
        await flush();
        await flush();

        expect(run.started.map(({ launch }) => launch.outputSchema)).toEqual([undefined, COUNT]);
        expect(run.session.info.activeTurnId).toBe(asked.turnId);
    });

    test('a turn it opens by itself answers in the schema of its process', async () => {
        const run = chat();
        run.session.send('count', { outputSchema: COUNT });
        await flush();
        run.done();
        run.event({ type: 'text.done', ref: 'later', text: 'It is four.' });
        run.done({ count: 4 });

        expect(run.turns().map((turn) => [turn.origin, turn.structuredOutput?.state])).toEqual([
            ['user', 'missing'],
            ['agent', 'valid']
        ]);
    });
});

describe('a message with a schema', () => {
    test('waits for a turn of its own when it was sent as a steer, and keeps the schema in the queue', async () => {
        const run = chat(codexProvider);
        run.session.send('work');
        await flush();
        const sent = await run.session.sendInput('count', { delivery: 'steer', outputSchema: COUNT });

        expect(sent.queued).toBe(true);
        expect(run.session.info.queue?.[0]?.outputSchema).toEqual(COUNT);
        run.session.editQueued(run.session.info.queue![0]!.id, 'count again');
        run.done();
        await flush();

        expect(run.started).toHaveLength(1);
        expect(run.started[0]!.sent[1]).toMatchObject({ text: 'count again', outputSchema: COUNT });
    });

    test('takes the schema a queued message is edited with, in place of the one it had or of none', async () => {
        const run = chat(codexProvider);
        run.session.send('work');
        await flush();
        run.session.send('plain');
        run.session.send('count', { outputSchema: COUNT });
        const [plain, count] = run.session.info.queue!;
        run.session.editQueued(plain!.id, 'a word', { outputSchema: WORD });
        run.session.editQueued(count!.id, 'a word too', { outputSchema: WORD });

        expect(run.session.info.queue!.map((message) => message.outputSchema)).toEqual([WORD, WORD]);
    });

    test('lets a plain message steer into its turn', async () => {
        const run = chat();
        run.session.send('count', { outputSchema: COUNT });
        await flush();

        expect(await run.session.sendInput('only the red ones', { delivery: 'steer' })).toMatchObject({ queued: false });
        expect(run.started).toHaveLength(1);
    });

    for (const provider of [claudeProvider, codexProvider]) {
        test(`hands it to the turn that takes up its work on ${provider.name}, and a summary for a fork gets none`, async () => {
            const run = chat(provider);
            run.session.send('count', { outputSchema: COUNT });
            await flush();
            run.done();
            run.session.wake({ text: 'the task is done', label: 'Task', taskIds: ['task-1'], work: 'continued' });
            await flush();
            run.done({ count: 5 });
            run.session.wake({ text: 'summarize', label: 'Summary', taskIds: [], work: 'aside', summaryFor: 'fork' });
            await flush();
            run.done();

            expect(run.turns().map((turn) => turn.structuredOutput?.state)).toEqual(['missing', 'valid', undefined]);
            expect(run.started.flatMap(({ sent }) => sent.map((input) => input.outputSchema))).toEqual([COUNT, COUNT, undefined]);
        });

        test(`still owes it after a summary and a compaction on ${provider.name}`, async () => {
            const run = chat(provider);
            run.session.send('count', { outputSchema: COUNT });
            await flush();
            run.done();
            run.session.wake({ text: 'summarize', label: 'Summary', taskIds: [], summaryFor: 'fork', work: 'aside' });
            await flush();
            run.done();
            run.session.compact();
            await flush();
            run.done();
            // The host restarted in between, so what is owed comes from what the chat was stored with.
            const later = chat(provider, run.session.info, run.session.thread.list());
            later.session.wake({ text: 'the task is done', label: 'Task', taskIds: ['task-1'], work: 'continued' });
            await flush();
            later.done({ count: 5 });

            expect(later.turns().map((turn) => turn.structuredOutput?.state)).toEqual(['missing', undefined, undefined, 'valid']);
        });

        test(`gives none to a task from another agent on ${provider.name}, nor to what that task hands out`, async () => {
            const run = chat(provider);
            run.session.send('count', { outputSchema: COUNT });
            await flush();
            run.done({ count: 5 });
            const task = { id: 'task-1', childId: 'chat', parentId: 'parent', title: 'Review', prompt: 'review it', status: 'open' } as Task;
            const give = giveTaskHandler({
                tasks: { get: () => task },
                chat: async () => ({ items: () => run.session.thread.list(), wake: (wake) => run.session.wake(wake) !== null }),
                titleFor: () => 'Lead',
                placed: () => true
            });
            await give({ payload: { taskId: task.id } } as GiveTaskEntry);
            await flush();
            run.done();
            run.session.wake({ text: 'its own task is done', label: 'Task', taskIds: ['task-2'], work: 'continued' });
            await flush();
            run.done();

            expect(run.turns().map((turn) => [turn.outputSchema, turn.structuredOutput?.state])).toEqual([
                [COUNT, 'valid'],
                [undefined, undefined],
                [undefined, undefined]
            ]);
        });

        test(`keeps it when the host restarts in the middle of its turn on ${provider.name}`, async () => {
            const turn: ChatTurnItem = {
                id: 'turn-1',
                kind: 'turn',
                createdAt: 1,
                turnId: 'turn-1',
                state: 'running',
                outputSchema: COUNT,
                endedAt: null,
                costUsd: 0
            };
            const run = chat(provider, { activeTurnId: 'turn-1', agentSessionId: 'conversation' }, [turn]);
            await run.session.resume('turn-1', 2, { prompt: 'go on', note: 'restarted', preamble: null });
            run.done({ count: 6 });

            expect(run.started[0]!.sent[0]!.outputSchema).toEqual(COUNT);
            expect(run.started[0]!.launch.outputSchema).toEqual(provider === claudeProvider ? COUNT : undefined);
            expect(run.turns()[0]!.structuredOutput).toEqual({ state: 'valid', value: { count: 6 } });
        });
    }
});

test('Claude Code gets the schema at its start and its answer reaches the turn', async () => {
    const watch = chatWatch();
    const cli = inProcess(fakeClaude);
    const session = new ChatSession({
        info: info(),
        provider: { ...claudeProvider, createBackend: (launch, host) => new ClaudeBackend({ ...launch, spawn: cli.spawn }, host) },
        env: () => ({}),
        emit: watch.look,
        persist: () => undefined,
        persistSoon: () => undefined
    });

    const outputSchema = { $schema: 'https://json-schema.org/draft/2020-12/schema', ...COUNT };
    session.send('answer: {"count":7}', { outputSchema });
    expect((await settled(session, watch)).structuredOutput).toEqual({ state: 'valid', value: { count: 7 } });

    session.send('refused answer: {"count":"seven"}', { outputSchema });
    expect((await settled(session, watch)).structuredOutput).toEqual({
        state: 'invalid',
        errors: ['Output does not match required schema: /count: must be integer'],
        value: { count: 'seven' }
    });

    session.send('hello', { outputSchema });
    expect((await settled(session, watch)).structuredOutput).toEqual({ state: 'missing' });

    expect(cli.started).toHaveLength(1);
    expect(cli.started[0]!.argv.filter((arg) => arg.includes('"count"')).map((arg) => JSON.parse(arg.replace(/^--json-schema=/, '')))).toEqual([COUNT]);
    await session.dispose();
});

test('a schema Claude Code ends over is refused on the turn, and the next message goes on without it', async () => {
    const watch = chatWatch();
    const cli = inProcess(fakeClaude);
    const session = new ChatSession({
        info: info(),
        provider: { ...claudeProvider, createBackend: (launch, host) => new ClaudeBackend({ ...launch, spawn: cli.spawn }, host) },
        env: () => ({}),
        emit: watch.look,
        persist: () => undefined,
        persistSoon: () => undefined
    });

    // The CLI names every problem on one line, which is longer than what a note keeps of it.
    const properties = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`property-number-${i}`, { title: i }]));

    for (const outputSchema of [
        { ...COUNT, title: 5 },
        { type: 'object', properties }
    ]) {
        session.send('count', { outputSchema });
        expect(await settled(session, watch)).toMatchObject({ state: 'error', errorCode: 'output-schema-refused' });
    }

    session.send('hello');
    const next = await settled(session, watch);
    expect(next.state).toBe('done');
    expect(next.errorCode).toBeUndefined();
    await session.dispose();
});

test('Codex gets the schema with the turn and its final message is the answer', async () => {
    const requests: NonNullable<FakeCodexOptions['requests']> = [];
    const cli = inProcess(fakeCodexWith({ requests }));
    const watch = chatWatch();
    const session = codexSession(cli.spawn, null, {}, watch.look);

    session.send('answer: {"count":7}', { outputSchema: COUNT });
    expect((await settled(session, watch)).structuredOutput).toEqual({ state: 'valid', value: { count: 7 } });

    session.send('answer: Seven.', { outputSchema: COUNT });
    expect((await settled(session, watch)).structuredOutput).toMatchObject({ state: 'invalid', value: 'Seven.' });

    // Only what Codex said on the way, and nothing after it.
    session.send('answer:', { outputSchema: COUNT });
    expect((await settled(session, watch)).structuredOutput).toEqual({ state: 'missing' });

    session.send('hello');
    expect((await settled(session, watch)).structuredOutput).toBeUndefined();

    expect(cli.started).toHaveLength(1);
    expect(requests.filter(({ method }) => method === 'turn/start').map(({ params }) => params.outputSchema)).toEqual([COUNT, COUNT, COUNT, undefined]);
    await session.dispose();
});

test('a goal on Codex takes no schema, and is neither set nor resumed by a message with one', async () => {
    const requests: NonNullable<FakeCodexOptions['requests']> = [];
    const cli = inProcess(fakeCodexWith({ requests }));
    const watch = chatWatch();
    const session = codexSession(cli.spawn, null, {}, watch.look);
    session.send('hello');
    await settled(session, watch);
    const before = requests.length;

    for (const text of ['/goal steps:2', '/goal resume']) {
        session.send(text, { outputSchema: COUNT });
        expect(await settled(session, watch)).toMatchObject({ state: 'error', errorCode: 'output-schema-unsupported' });
    }

    expect(requests.slice(before)).toEqual([]);
    expect(session.info.goal).toBeUndefined();

    // Asking for the goal starts no goal turn, so it is answered as ever.
    session.send('/goal', { outputSchema: COUNT });
    expect(await settled(session, watch)).toMatchObject({ state: 'done', structuredOutput: { state: 'missing' } });
    await session.dispose();
});

test('a schema the API refuses fails the turn on Codex with a code of its own, and the process goes on', async () => {
    const cli = inProcess(fakeCodexWith({}));
    const watch = chatWatch();
    const session = codexSession(cli.spawn, null, {}, watch.look);

    // The API wants every property in `required`, which JSON Schema does not.
    session.send('answer: {}', { outputSchema: { ...COUNT, required: [] } });
    expect(await settled(session, watch)).toMatchObject({ state: 'error', errorCode: 'output-schema-refused' });
    // The error came before the failed turn as well, and the API's body around the message never reaches the thread.
    expect(session.thread.list().flatMap((item) => (item.kind === 'note' ? [item.text] : []))).toEqual([
        "Invalid schema for response_format 'codex_output_schema': 'required' has to list every key in properties."
    ]);
    expect(JSON.stringify(session.thread.list())).not.toContain('x-codex-turn-state');

    session.send('answer: {"count":7}', { outputSchema: COUNT });
    expect(await settled(session, watch)).toMatchObject({ state: 'done', structuredOutput: { state: 'valid' } });
    expect(cli.started).toHaveLength(1);
    await session.dispose();
});
