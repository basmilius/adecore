import { expect, setSystemTime, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChatItem, ChatVisual } from '@adecore/agent-contracts';
import type { BackendHost } from '../backends/backend.ts';
import { ProviderRegistry } from '../providers/registry.ts';
import { claudeProvider } from '../testing/providers.ts';
import { AttachmentStore } from './attachment-store.ts';
import { BookmarkStore } from './bookmark-store.ts';
import { ChatCore } from './chat-core.ts';
import { ChatStore } from './chat-store.ts';
import { ChatThread } from './thread.ts';
import { VisualStore } from './visual-store.ts';

/* The host a chat handed the backend it started last. */
let host: BackendHost | null = null;

const providers = new ProviderRegistry({
    detect: async () => ({ installed: true, version: 'test' }),
    providers: [
        {
            ...claudeProvider,
            createBackend: (_launch, backendHost) => {
                host = backendHost;

                return {
                    running: true,
                    pid: 1,
                    start: async () => undefined,
                    sendTurn: () => undefined,
                    compact: () => undefined,
                    interrupt: () => undefined,
                    respondApproval: () => false,
                    respondQuestion: () => false,
                    stop: () => undefined,
                    dispose: async () => undefined
                };
            }
        }
    ]
});

/* Visuals that answer only when the test says so, so a bookmark can change while they are on their way. */
class SlowVisuals extends VisualStore {
    private readonly released = Promise.withResolvers<void>();
    private readonly asked = Promise.withResolvers<void>();

    /* Resolves once an attach is waiting on the visuals. */
    reading(): Promise<void> {
        return this.asked.promise;
    }

    release(): void {
        this.released.resolve();
    }

    override async list(chatId: string): Promise<ChatVisual[]> {
        this.asked.resolve();
        await this.released.promise;

        return super.list(chatId);
    }
}

test('a client attaches to a chat on disk that nobody loaded since the host started', async () => {
    const home = await mkdtemp(join(tmpdir(), 'adecore-attach-'));
    const attachments = new AttachmentStore(home);
    const before = new ChatCore({ attachments, store: new ChatStore(home, { attachments }), providers });
    const after = new ChatCore({ attachments, store: new ChatStore(home, { attachments }), providers });

    try {
        await before.create({ chatId: 'chat', cwd: home });
        await before.addNote('chat', 'info', 'Written before the restart');
        await before.persisted('chat');
        await before.shutdown();
        const attached = await after.attachWithBookmarks('chat', 'client');
        expect(attached.items.map((item) => (item.kind === 'note' ? item.text : item.kind))).toEqual(['Written before the restart']);
        await expect(after.attachWithBookmarks('never', 'client')).rejects.toThrow('No chat never');
    } finally {
        await after.shutdown();
        await rm(home, { recursive: true, force: true });
    }
});

test('a bookmark made while the visuals are read reaches the client that attaches', async () => {
    const home = await mkdtemp(join(tmpdir(), 'adecore-attach-'));
    const attachments = new AttachmentStore(home);
    const bookmarks = new BookmarkStore(home);
    const visuals = new SlowVisuals(home, attachments);
    const manager = new ChatCore({ attachments, store: new ChatStore(home, { attachments }), providers, bookmarks, visuals });
    const told: string[][] = [];

    try {
        await manager.create({ chatId: 'chat', cwd: home });

        manager.subscribe('client', (event) => {
            if (event.event === 'chat.bookmarks') {
                told.push(event.payload.bookmarks.map((bookmark) => bookmark.itemId));
            }
        });

        const attaching = manager.attachWithBookmarks('chat', 'client');
        await visuals.reading();
        await bookmarks.add('chat', { itemId: 'late', excerpt: 'Late' }, 1);
        visuals.release();
        const attached = await attaching;
        const seen = told.at(-1) ?? attached.bookmarks?.map((bookmark) => bookmark.itemId);
        expect(seen).toEqual(['late']);
    } finally {
        await manager.shutdown();
        await rm(home, { recursive: true, force: true });
    }
});

test('a page carries the workflows from before it that still run, and a replay or a whole thread none', async () => {
    const home = await mkdtemp(join(tmpdir(), 'adecore-attach-'));
    const attachments = new AttachmentStore(home);
    const manager = new ChatCore({ attachments, store: new ChatStore(home, { attachments }), providers });

    try {
        await manager.create({ chatId: 'chat', cwd: home });

        manager.get('chat')!.thread.upsert({
            id: 'wf',
            kind: 'tool',
            createdAt: 0,
            turnId: null,
            toolUseId: 'wf',
            name: 'Workflow',
            input: {},
            output: null,
            state: 'running',
            parentToolUseId: null,
            workflow: { name: 'review', taskId: 'w1', phases: [], agents: [] }
        });

        await manager.addNote('chat', 'info', 'One');
        await manager.addNote('chat', 'info', 'Two');
        const paged = manager.attach('chat', 'paged', 1);
        expect(paged.items.map((item) => item.id)).not.toContain('wf');
        expect(paged.workflows?.map((item) => item.id)).toEqual(['wf']);
        expect(manager.attach('chat', 'whole').workflows).toBeUndefined();
        expect(manager.attach('chat', 'resumed', undefined, paged.seq).workflows).toBeUndefined();
    } finally {
        await manager.shutdown();
        await rm(home, { recursive: true, force: true });
    }
});

test('steps of a workflow that stay off the wire leave no gap for a client that resumes, nor a chat that looks silent', async () => {
    const start = Date.now();
    setSystemTime(start);
    const home = await mkdtemp(join(tmpdir(), 'adecore-attach-'));
    const attachments = new AttachmentStore(home);
    const manager = new ChatCore({ attachments, store: new ChatStore(home, { attachments }), providers });
    const seqs: number[] = [];

    manager.subscribe('client', (event) => {
        if (event.event === 'chat.event' && event.payload.seq !== undefined) {
            seqs.push(event.payload.seq);
        }
    });

    try {
        await manager.create({ chatId: 'chat', cwd: home });
        await manager.send('chat', 'Launch');
        const before = manager.attach('chat', 'client');
        const resumed = new ChatThread(before.info, structuredClone(before.items));
        const agent = { index: 1, label: 'read', phaseIndex: 1, agentId: 'a1', startedAt: 1, durationMs: null, lastTool: null };
        host!.onEvent({ type: 'tool.started', ref: 'wf', name: 'Workflow', input: {}, parentRef: null });
        host!.onEvent({ type: 'tool.done', ref: 'wf', state: 'done', output: 'Workflow launched in background. Task ID: w1' });

        for (let i = 1; i <= 30; i++) {
            const now = start + i * 10_000;
            setSystemTime(now);

            if (i % 15 === 0) {
                const agents = [{ ...agent, status: 'running' as const, lastTool: `Tool ${i}` }];
                host!.onEvent({ type: 'workflow.progress', ref: 'wf', workflow: { name: 'Build', phases: [], agents } });
            }

            host!.onEvent({ type: 'tool.progress', ref: 'wf', startedAt: null, description: `Step ${i}` });
            expect(now - manager.processTargets()[0]!.updatedAt).toBeLessThan(60_000);
        }

        for (const event of manager.attach('chat', 'resumed', undefined, before.seq).events!) {
            resumed.apply(event);
        }

        const agentsIn = (items: readonly ChatItem[]) => items.flatMap((item) => (item.kind === 'tool' ? [item.workflow?.agents] : []));
        const whole = agentsIn(manager.attach('chat', 'whole').items);
        expect(whole).toMatchObject([[{ lastTool: 'Tool 30' }]]);
        expect(agentsIn(resumed.list())).toEqual(whole);
        expect(seqs).toEqual(seqs.map((_, i) => before.seq! + 1 + i));
        expect(seqs.length).toBeLessThan(15);
    } finally {
        await manager.shutdown();
        setSystemTime();
        await rm(home, { recursive: true, force: true });
    }
});

test('a client that missed more than a link carries gets the newest page and goes on from there', async () => {
    const home = await mkdtemp(join(tmpdir(), 'adecore-attach-'));
    const attachments = new AttachmentStore(home);
    const manager = new ChatCore({ attachments, store: new ChatStore(home, { attachments }), providers });
    const seqs: Array<number | undefined> = [];

    manager.subscribe('paged', (event) => {
        if (event.event === 'chat.event') {
            seqs.push(event.payload.seq);
        }
    });

    const report = (step: number): void => {
        const agent = { index: 1, label: 'read', phaseIndex: 1, agentId: 'a1', status: 'running' as const, startedAt: 1, durationMs: null };
        const agents = [{ ...agent, lastTool: `Tool ${step}`, promptPreview: 'x'.repeat(180 * 1024) }];
        host!.onEvent({ type: 'workflow.progress', ref: 'wf', workflow: { name: 'Build', phases: [], agents } });
    };

    try {
        await manager.create({ chatId: 'chat', cwd: home });
        await manager.send('chat', 'Launch');
        host!.onEvent({ type: 'tool.started', ref: 'wf', name: 'Workflow', input: {}, parentRef: null });

        host!.onEvent({
            type: 'approval.requested',
            requestId: 'card',
            ref: null,
            toolName: 'Bash',
            input: { command: 'ls' },
            description: null,
            canAllowAlways: false
        });

        report(0);
        await manager.addNote('chat', 'info', 'Newest');
        await manager.persisted('chat');
        const since = manager.attach('chat', 'paged', 1).seq!;
        manager.detach('chat', 'paged');
        seqs.length = 0;

        for (let step = 1; step <= 5; step++) {
            report(step);
        }

        expect(manager.attach('chat', 'near', 1, since).events).toHaveLength(5);
        report(6);
        const page = manager.attach('chat', 'paged', 1, since);
        expect(page.events).toBeUndefined();
        expect(page.items).toMatchObject([{ kind: 'note', text: 'Newest' }]);
        expect(page.pending).toMatchObject([{ kind: 'approval', requestId: 'card', decision: 'pending' }]);
        expect(page.workflows).toMatchObject([{ state: 'running', workflow: { agents: [{ lastTool: 'Tool 6' }] } }]);
        expect(manager.attach('chat', 'whole', undefined, since).events).toHaveLength(6);

        report(7);
        expect(page.seq).toBe(since + 6);
        expect(seqs).toEqual([since + 7]);
        expect(manager.attach('chat', 'paged', 1, page.seq).events).toHaveLength(1);
    } finally {
        await manager.shutdown();
        await rm(home, { recursive: true, force: true });
    }
});
