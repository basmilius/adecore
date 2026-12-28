import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttachmentStore } from './attachment-store.ts';
import { ChatCore } from './chat-core.ts';
import { idleProviders, info } from './chat-session.fixture.test.ts';
import { ChatStore } from './chat-store.ts';

const providers = idleProviders();

let home: string;
let store: ChatStore;
let core: ChatCore;

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'adecore-core-session-id-'));
    const attachments = new AttachmentStore(home);
    store = new ChatStore(home, { attachments });
    core = new ChatCore({ attachments, store, providers });
});

afterEach(async () => {
    await core.shutdown();
    await rm(home, { recursive: true, force: true });
});

test('tells the agent session of a stored chat without reading its thread, and of one in memory from memory', async () => {
    await store.write('stored', info({ chatId: 'stored', cwd: home, agentSessionId: 'session-1' }), []);
    await store.write('open', info({ chatId: 'open', cwd: home, agentSessionId: 'session-2' }), []);
    await core.create({ chatId: 'open' });
    const read = spyOn(store, 'read');

    expect(await core.agentSessionIdOf('stored')).toBe('session-1');
    expect(await core.agentSessionIdOf('open')).toBe('session-2');
    expect(read).not.toHaveBeenCalled();

    read.mockRestore();
});

test('reads the whole record when its head does not say', async () => {
    await mkdir(store.dir, { recursive: true });
    await writeFile(join(store.dir, 'odd.json'), JSON.stringify({ items: [], info: info({ chatId: 'odd', cwd: home, agentSessionId: 'session-3' }) }));
    const read = spyOn(store, 'read');

    expect(await core.agentSessionIdOf('odd')).toBe('session-3');
    expect(read).toHaveBeenCalledWith('odd');
    expect(await core.agentSessionIdOf('missing')).toBeNull();

    read.mockRestore();
});
