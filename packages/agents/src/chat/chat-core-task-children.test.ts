import { afterEach, beforeEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOST_TASK_ORIGIN, type ChatSubagentItem, type Task } from '@adecore/agent-contracts';
import { AttachmentStore } from './attachment-store.ts';
import { ChatCore } from './chat-core.ts';
import { idleProviders } from './chat-session.fixture.test.ts';
import { ChatStore } from './chat-store.ts';

const providers = idleProviders({ backend: { running: false } });

function taskRow(childId = 'child'): ChatSubagentItem {
    return {
        id: 'task-one',
        kind: 'subagent',
        createdAt: 1,
        turnId: null,
        toolUseId: 'task-one',
        description: 'Read the files',
        subagentType: null,
        prompt: null,
        background: true,
        status: 'running',
        startedAt: 1,
        finishedAt: null,
        summary: null,
        result: null,
        usage: null,
        lastTool: null,
        itemsTruncated: false,
        origin: HOST_TASK_ORIGIN,
        childId
    };
}

function task(patch: Partial<Task> = {}): Task {
    return {
        id: 'one',
        projectId: 'project',
        parentId: 'parent',
        childId: 'child',
        title: 'Read the files',
        prompt: 'Read the files',
        status: 'open',
        result: null,
        createdAt: 1,
        settledAt: null,
        wake: 'none',
        ...patch
    };
}

let home: string;
let core: ChatCore;

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-task-children-'));
    core = new ChatCore({ providers, store: new ChatStore(home), attachments: new AttachmentStore(home) });
    await core.create({ chatId: 'parent', provider: 'claude', cwd: home });
    await core.create({ chatId: 'child', provider: 'claude', cwd: home });
    core.get('parent')!.upsertItems([taskRow()]);
});

afterEach(async () => {
    await core.shutdown();
    await rm(home, { recursive: true, force: true });
});

test('a host task reads the child thread and keeps pending requests outside its page', async () => {
    core.get('child')!.upsertItems([
        {
            id: 'approval',
            kind: 'approval',
            createdAt: 1,
            turnId: null,
            requestId: 'request',
            toolUseId: 'write',
            toolName: 'Write',
            input: {},
            description: 'Write a file',
            canAllowAlways: false,
            decision: 'pending'
        },
        { id: 'last', kind: 'note', createdAt: 2, turnId: null, level: 'info', text: 'The latest work' }
    ]);

    const page = await core.subagent('reader', { chatId: 'parent', toolUseId: 'task-one', limit: 1 });

    expect(page.items.map((item) => item.id)).toEqual(['last']);
    expect(page.pending?.map((item) => item.id)).toEqual(['approval']);
    expect(page.context?.chatId).toBe('child');
    expect((await core.subagentItems('parent', 'task-one')).map((item) => item.id)).toEqual(['approval', 'last']);
});

test('a watch follows the child and releases on unwatch and disconnect', async () => {
    const changed: string[] = [];
    core.subscribe('reader', (event) => {
        if (event.event === 'chat.subagentChanged') {
            changed.push(`${event.payload.chatId}/${event.payload.toolUseId}`);
        }
    });
    await core.subagent('reader', { chatId: 'parent', toolUseId: 'task-one', watch: true });
    core.get('child')!.addNote('info', 'First change');
    expect(changed).toContain('parent/task-one');

    await core.subagent('reader', { chatId: 'parent', toolUseId: 'task-one', watch: false });
    changed.length = 0;
    core.get('child')!.addNote('info', 'No longer watched');
    expect(changed).toEqual([]);

    await core.subagent('reader', { chatId: 'parent', toolUseId: 'task-one', watch: true });
    core.detachAll('reader');
    core.get('child')!.addNote('info', 'Disconnected');
    expect(changed).toEqual([]);
});

test('the host stops a running child and settled work is left alone', async () => {
    const stopped: string[][] = [];
    const stopNode = async (id: string, reason: string) => {
        stopped.push([id, reason]);
    };

    await core.stopSubagent('parent', 'task-one', stopNode);
    expect(stopped).toEqual([['child', 'a person stopped it']]);

    core.get('parent')!.upsertItems([{ ...taskRow(), status: 'done' }]);
    await core.stopSubagent('parent', 'task-one', stopNode);
    expect(stopped).toHaveLength(1);
});

describe('with the tasks of the host', () => {
    let tasks: Task[];
    let stopped: string[];

    const stopNode = async (id: string) => {
        stopped.push(id);
    };

    beforeEach(async () => {
        tasks = [task()];
        stopped = [];
        await core.shutdown();
        core = new ChatCore({
            providers,
            attachments: new AttachmentStore(home),
            hooks: {
                taskRows: (chatId) => tasks.filter((entry) => entry.parentId === chatId),
                taskOf: (taskId) => tasks.find((entry) => entry.id === taskId)
            }
        });
        await core.create({ chatId: 'parent', provider: 'claude', cwd: home });
        await core.create({ chatId: 'fork', provider: 'claude', cwd: home });
        core.get('fork')!.upsertItems([taskRow()]);
    });

    test('a fork cannot stop the task its original gave', async () => {
        await expect(core.stopSubagent('fork', 'task-one', stopNode)).rejects.toMatchObject({ code: 'task-of-other-chat' });
        expect(stopped).toEqual([]);

        await core.stopSubagent('parent', 'task-one', stopNode);
        expect(stopped).toEqual(['child']);
    });

    test('a conversation opened from a fork goes along to the agent that has the task now', async () => {
        await core.create({ chatId: 'child', provider: 'claude', cwd: home });
        await core.create({ chatId: 'next', provider: 'claude', cwd: home });
        const changed: string[] = [];
        core.subscribe('reader', (event) => {
            if (event.event === 'chat.subagentChanged') {
                changed.push(`${event.payload.chatId}/${event.payload.toolUseId}`);
            }
        });
        await core.subagent('reader', { chatId: 'fork', toolUseId: 'task-one', watch: true });

        tasks = [task({ childId: 'next' })];
        core.syncTaskRow(tasks[0]!);
        expect(changed).toEqual(['fork/task-one']);

        core.get('next')!.addNote('info', 'The agent now');
        expect(changed).toHaveLength(2);
        expect((await core.subagent('reader', { chatId: 'fork', toolUseId: 'task-one' })).context?.chatId).toBe('next');
    });

    test('a stop of a task the host does not know says so', async () => {
        tasks = [];
        await expect(core.stopSubagent('fork', 'task-one', stopNode)).rejects.toMatchObject({ code: 'task-not-found' });
        expect(stopped).toEqual([]);
    });

    describe('while the task goes to another agent', () => {
        let told: string[];
        let loads: Map<string, Promise<void>>;

        const read = (clientId: string, watch?: boolean) => core.subagent(clientId, { chatId: 'fork', toolUseId: 'task-one', watch });

        const handOver = (): void => {
            tasks = [task({ childId: 'next' })];
        };

        /* Holds back every load of `chatId` until the returned function runs. */
        const holdLoad = (chatId: string, fails = false): (() => void) => {
            const { promise, resolve, reject } = Promise.withResolvers<void>();
            loads.set(chatId, promise);

            return () => (fails ? reject(new Error('unreadable')) : resolve());
        };

        beforeEach(async () => {
            told = [];
            await core.create({ chatId: 'child', provider: 'claude', cwd: home });
            await core.create({ chatId: 'next', provider: 'claude', cwd: home });
            core.get('next')!.addNote('info', 'The agent now');
            loads = new Map();
            const hasStored = core.hasStored.bind(core);

            spyOn(core, 'hasStored').mockImplementation(async (id) => {
                await loads.get(id);

                return hasStored(id);
            });

            for (const clientId of ['first', 'second']) {
                core.subscribe(clientId, (event) => {
                    if (event.event === 'chat.subagentChanged') {
                        told.push(clientId);
                    }
                });
            }
        });

        test('a client that opens the conversation first has the others read again', async () => {
            await read('first', true);
            handOver();
            await read('second', true);
            expect(told).toEqual(['first']);

            core.syncTaskRow(tasks[0]!);
            core.get('next')!.addNote('info', 'More');
            expect(told).toEqual(['first', 'first', 'second']);
        });

        test('a close that still reads leaves a later opening alone', async () => {
            await read('first', true);
            const load = holdLoad('child');
            const closing = read('first', false);
            handOver();
            await read('first', true);
            load();
            await closing;
            told.length = 0;

            core.get('next')!.addNote('info', 'More');
            expect(told).toEqual(['first']);
        });

        test('an opening that still loads ends with a close, a disconnect or the chat itself', async () => {
            for (const end of [() => read('first', false), () => core.detachAll('first'), () => core.kill('fork')]) {
                const load = holdLoad('child');
                const opening = read('first', true);
                const ended = end();
                load();
                await Promise.all([opening, ended]);

                core.get('child')!.addNote('info', 'More');
                expect(told).toEqual([]);
            }
        });

        test('a read of the whole conversation gives the one of the new agent', async () => {
            const load = holdLoad('child');
            const items = core.subagentItems('fork', 'task-one');
            handOver();
            load();

            expect(await items).toMatchObject([{ text: 'The agent now' }]);
        });

        test('a previous agent without a chat, or with one that fails to load, does not stand in the way', async () => {
            for (const [childId, fails] of [
                ['terminal', false],
                ['child', true]
            ] as const) {
                tasks = [task({ childId })];
                const load = holdLoad(childId, fails);
                const page = read('first');
                const items = core.subagentItems('fork', 'task-one');
                handOver();
                load();

                expect((await page).context?.chatId).toBe('next');
                expect(await items).toMatchObject([{ text: 'The agent now' }]);
            }
        });
    });

    describe('when the chat a client follows a task from leaves', () => {
        let told: string[];
        let onTold: (clientId: string) => void;
        let store: ChatStore;
        let onOpened: (chatId: string) => Promise<void>;
        let onReferences: () => void;

        const follow = (clientId = 'reader', watch = true) => core.subagent(clientId, { chatId: 'fork', toolUseId: 'task-one', watch });

        const handOver = (): void => {
            tasks = [task({ childId: 'next' })];
            core.syncTaskRow(tasks[0]!);
        };

        const say = (chatId: string): void => {
            core.get(chatId)!.addNote('info', 'More');
        };

        /* Starts to follow, and answers with what lets the conversation load. */
        const openHeld = () => {
            const { promise, resolve } = Promise.withResolvers<void>();
            const hasStored = core.hasStored.bind(core);

            const held = spyOn(core, 'hasStored').mockImplementation(async (id) => {
                await promise;

                return hasStored(id);
            });

            const opening = follow();

            return async () => {
                resolve();
                await opening;
                held.mockRestore();
            };
        };

        beforeEach(async () => {
            await core.shutdown();
            store = new ChatStore(home);
            onOpened = async () => undefined;
            onReferences = () => undefined;
            core = new ChatCore({
                providers,
                store,
                attachments: new AttachmentStore(home),
                unloadAfterMs: 1000,
                hooks: {
                    opened: (session) => onOpened(session.id),
                    referencesFor: () => {
                        onReferences();

                        return undefined;
                    },
                    taskRows: (chatId) => tasks.filter((entry) => entry.parentId === chatId),
                    taskOf: (taskId) => tasks.find((entry) => entry.id === taskId)
                }
            });

            for (const chatId of ['fork', 'child', 'next']) {
                await core.create({ chatId, provider: 'claude', cwd: home });
            }

            core.get('fork')!.upsertItems([taskRow()]);
            told = [];
            onTold = () => undefined;

            for (const clientId of ['reader', 'other']) {
                core.subscribe(clientId, (event) => {
                    if (event.event === 'chat.subagentChanged') {
                        told.push(clientId);
                        onTold(clientId);
                    }
                });
            }
        });

        test('a detach and the unload after it leave the client following', async () => {
            await core.attach('fork', 'reader');
            await follow();
            core.detach('fork', 'reader');
            expect(await core.unloadIdle('fork')).toBe(false);
            expect(await core.deleteRecord('fork')).toBe(false);

            handOver();
            expect(told).toEqual(['reader']);

            say('child');
            expect(told).toHaveLength(1);

            say('next');
            expect(told).toHaveLength(2);
        });

        test('an opening that still loads keeps the chat as well', async () => {
            const load = openHeld();
            expect(await core.unloadIdle('fork')).toBe(false);

            await load();
            handOver();
            expect(told).toEqual(['reader']);
        });

        test('the chat unloads by itself once the last client lets go, and its record can go', async () => {
            for (const end of [() => follow('reader', false), async () => core.detachAll('reader')]) {
                await core.create({ chatId: 'fork', provider: 'claude', cwd: home });
                await follow();
                await follow('other');
                jest.useFakeTimers();

                try {
                    core.detach('fork', 'reader');
                    jest.advanceTimersByTime(1000);
                    core.detachAll('other');
                    jest.advanceTimersByTime(1000);
                    expect(jest.getTimerCount()).toBe(0);

                    await end();
                    expect(jest.getTimerCount()).toBeGreaterThan(0);
                } finally {
                    jest.useRealTimers();
                }

                expect(await core.unloadIdle('fork')).toBe(true);
            }

            expect(await core.deleteRecord('fork')).toBe(true);
            handOver();
            say('child');
            say('next');
            expect(told).toEqual([]);
        });

        for (const [name, leave] of [
            ['a clear', () => core.clear('fork')],
            ['a close', () => core.kill('fork')],
            ['a shutdown', () => core.shutdown()]
        ] as const) {
            test(`${name} lets go of the client`, async () => {
                await follow();
                const child = core.get('child')!;
                await leave();
                handOver();
                child.addNote('info', 'More');
                expect(told).toEqual([]);
            });

            test(`${name} ends an opening that still loads`, async () => {
                const child = core.get('child')!;
                const load = openHeld();
                await leave();
                handOver();
                await load();
                child.addNote('info', 'More');
                core.get('next')!.addNote('info', 'More');
                expect(told).toEqual([]);
            });
        }

        describe('at a shutdown with the new agent only on disk', () => {
            let steps: string[];

            const shutDown = () => core.shutdown().then(() => steps.push('down'));

            beforeEach(async () => {
                steps = [];
                expect(await core.unloadIdle('next')).toBe(true);
                onOpened = async (chatId) => void steps.push(`opened ${chatId}`);
            });

            test('an opening that goes on to that agent loads nothing', async () => {
                const load = openHeld();
                handOver();
                core.detachAll('reader');
                const down = shutDown();
                await expect(load()).rejects.toMatchObject({ code: 'host-closing' });
                await down;

                expect(core.get('next')).toBeUndefined();
                expect(steps).toEqual(['down']);
            });

            test('a load that still reads the record is waited for and opens nothing', async () => {
                const reading = Promise.withResolvers<void>();
                const held = Promise.withResolvers<void>();
                const readRecord = store.read.bind(store);

                spyOn(store, 'read').mockImplementation(async (chatId) => {
                    reading.resolve();
                    await held.promise;
                    steps.push('read');

                    return readRecord(chatId);
                });

                handOver();
                const opening = follow().catch((e: unknown) => e);
                await reading.promise;
                const down = shutDown();
                // Long enough for the other chats to be written and ended.
                await Promise.all(['fork', 'child'].map((chatId) => core.persisted(chatId)));
                held.resolve();
                await down;

                expect(await opening).toMatchObject({ code: 'host-closing' });
                expect(core.get('next')).toBeUndefined();
                expect(steps).toEqual(['read', 'down']);
            });

            test('a host that shuts down while it opens a chat is not waited for, and the chat is not unloaded later', async () => {
                jest.useFakeTimers();

                try {
                    onOpened = async (chatId) => {
                        await shutDown();
                        steps.push(`opened ${chatId}`);
                    };

                    await core.create({ chatId: 'next' });
                    expect(jest.getTimerCount()).toBe(0);
                } finally {
                    jest.useRealTimers();
                }

                expect(steps).toEqual(['down', 'opened next']);
            });

            test('a shutdown from the last callback before a chat is there refuses that chat', async () => {
                let down: Promise<unknown> = Promise.resolve();

                onReferences = () => {
                    down = shutDown();
                };

                await expect(core.create({ chatId: 'next' })).rejects.toMatchObject({ code: 'host-closing' });
                await down;
                expect(core.get('next')).toBeUndefined();
                expect(steps).toEqual(['down']);
            });
        });

        test('a client that lets go when it hears of the new agent leaves the one that opened it following', async () => {
            await follow();
            tasks = [task({ childId: 'next' })];
            onTold = (clientId) => {
                if (clientId === 'reader') {
                    void follow('reader', false);
                }
            };
            await follow('other');
            expect(told).toEqual(['reader']);

            say('next');
            expect(told).toEqual(['reader', 'other']);
        });
    });

    test('a stop reaches the agent that has the task now, and nobody once it settled', async () => {
        tasks = [task({ childId: 'next' })];
        await core.stopSubagent('parent', 'task-one', stopNode);
        expect(stopped).toEqual(['next']);

        tasks = [task({ childId: 'next', status: 'done' })];
        await core.stopSubagent('parent', 'task-one', stopNode);
        expect(stopped).toEqual(['next']);
    });
});

describe('a task that goes to another agent', () => {
    let changed: string[];

    beforeEach(async () => {
        changed = [];
        await core.create({ chatId: 'next', provider: 'claude', cwd: home });
        core.subscribe('reader', (event) => {
            if (event.event === 'chat.subagentChanged') {
                changed.push(`${event.payload.chatId}/${event.payload.toolUseId}`);
            }
        });
    });

    test('takes the clients that follow it along', async () => {
        await core.subagent('reader', { chatId: 'parent', toolUseId: 'task-one', watch: true });
        core.syncTaskRow(task({ childId: 'next' }));
        expect(changed).toEqual(['parent/task-one']);

        core.get('child')!.addNote('info', 'The agent before');
        expect(changed).toHaveLength(1);

        core.get('next')!.addNote('info', 'The agent now');
        expect(changed).toHaveLength(2);
        expect((await core.subagent('reader', { chatId: 'parent', toolUseId: 'task-one' })).context?.chatId).toBe('next');
    });

    test('while its conversation loads opens on the new agent', async () => {
        const opening = core.subagent('reader', { chatId: 'parent', toolUseId: 'task-one', watch: true });
        core.syncTaskRow(task({ childId: 'next' }));

        expect((await opening).context?.chatId).toBe('next');
        core.get('next')!.addNote('info', 'The agent now');
        expect(changed).toEqual(['parent/task-one']);
    });
});

test('a task whose child has no chat remains a host operation', async () => {
    core.get('parent')!.upsertItems([taskRow('terminal')]);

    await expect(core.subagent('reader', { chatId: 'parent', toolUseId: 'task-one' })).rejects.toMatchObject({ code: 'chat-unsupported' });
});

test('a stored child is loaded when only the parent is open after a restart', async () => {
    core.get('child')!.addNote('info', 'Stored work');
    await core.shutdown();
    core = new ChatCore({ providers, store: new ChatStore(home), attachments: new AttachmentStore(home) });
    await core.create({ chatId: 'parent' });
    expect(core.get('child')).toBeUndefined();

    const page = await core.subagent('reader', { chatId: 'parent', toolUseId: 'task-one' });
    expect(page.items).toMatchObject([{ kind: 'note', text: 'Stored work' }]);
});
