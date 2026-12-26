import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { ChatAssistantItem, ChatEvent, ChatInfo } from '@adecore/agent-contracts';
import { compileUiBlock, resolveUiChoice, uiQueryArguments } from '@adecore/intelligent-ui';
import { z } from 'zod';
import { claudeProvider } from '../testing/providers.ts';
import { ChatSession } from './chat-session.ts';
import { ChatUiQueries, ChatUiRefusal, type ChatUiHost } from './ui-queries.ts';

// A stopped clock, so a slow runner cannot spend the time budget of a UI block before it is built.
beforeEach(() => setSystemTime(Date.now()));
afterEach(() => setSystemTime());

function rig() {
    let permitted = true;
    let reads = 0;
    let captures = 0;
    let value: unknown = { count: 7 };

    const host: ChatUiHost = {
        capture: async () => {
            captures++;

            return { readable: permitted };
        },
        sources: {
            status: {
                args: z.object({ repo: z.string(), limit: z.number().default(3) }).strict(),
                result: z.object({ count: z.number() }).strict(),
                authorize: async (_info, access) => {
                    if (!permitted || !(access as { readable?: boolean } | null)?.readable) {
                        throw new Error('No access');
                    }
                },
                read: async () => {
                    reads++;

                    return value;
                }
            }
        }
    };

    const block = {
        ...compileUiBlock(
            '$data = @Query("status", {repo: "."})\n<Stats><Stat label="Count" value={$data.count}/></Stats>\n<Choices><Choice context={"Count " + $data.count}>Choose</Choice></Choices>',
            { id: 'block', final: true, querySchemas: { status: host.sources.status.args } }
        ),
        revision: 'rev'
    };

    const item: ChatAssistantItem = {
        id: 'reply',
        kind: 'assistant',
        text: '@Query',
        createdAt: 1,
        turnId: 'turn',
        streaming: false,
        ui: [block],
        uiQueries: { authorChatId: 'chat', blocks: {} }
    };

    const info: ChatInfo = {
        chatId: 'chat',
        provider: 'claude',
        cwd: '/tmp',
        agentSessionId: null,
        model: null,
        selection: claudeProvider.catalog.normalize(undefined),
        runtimeMode: 'supervised',
        status: 'idle',
        running: false,
        activeTurnId: null,
        slashCommands: [],
        usage: { contextTokens: 0, contextWindow: 200000, costUsd: 0, turns: 0 },
        createdAt: 1
    };

    const events: ChatEvent[] = [];
    const frozen = Promise.withResolvers<void>();

    const session = new ChatSession({
        info,
        items: [item],
        uiAccess: { reply: { readable: true } },
        provider: claudeProvider,
        env: () => ({}),
        emit: (event) => {
            events.push(event);

            if (event.type === 'delta' && event.uiQueries && Object.keys(event.uiQueries.blocks).length > 0) {
                frozen.resolve();
            }
        },
        persist: () => {},
        persistSoon: () => {}
    });

    const queries = new ChatUiQueries(host);
    const payload = { chatId: 'chat', itemId: 'reply', blockId: 'block', revision: 'rev', query: '$data' };

    return {
        host,
        queries,
        session,
        payload,
        block,
        item,
        events,
        frozen: frozen.promise,
        counts: () => ({ reads, captures }),
        revoke: () => {
            permitted = false;
        },
        setValue: (next: unknown) => {
            value = next;
        }
    };
}

describe('stored UI queries', () => {
    test('reads only the registered stored query and shares its cached read', async () => {
        const r = rig();
        const first = await r.queries.query(r.session, r.payload);
        expect(first.state).toBe('fresh');
        expect(first.value).toEqual({ count: 7 });
        expect(await r.queries.query(r.session, r.payload)).toEqual(first);
        expect(r.counts().reads).toBe(1);
    });

    test('checks revoked access before returning a cached value', async () => {
        const r = rig();
        await r.queries.query(r.session, r.payload);
        r.revoke();
        const reading = await r.queries.query(r.session, r.payload);
        expect(reading.state).toBe('refused');
        expect(reading.value).toBeUndefined();
        expect(r.counts().reads).toBe(1);
    });

    test('refuses a stale block and an invented query', async () => {
        const r = rig();
        expect((await r.queries.query(r.session, { ...r.payload, revision: 'other' })).state).toBe('refused');
        expect((await r.queries.query(r.session, { ...r.payload, query: '$other' })).state).toBe('refused');
        expect(r.counts().reads).toBe(0);
    });

    test('a refusal of the host carries its own code and reason', async () => {
        const r = rig();
        const source = r.host.sources.status!;

        source.authorize = async () => {
            throw new ChatUiRefusal('project-closed', 'The project is closed.');
        };

        expect(await r.queries.query(r.session, r.payload)).toMatchObject({ state: 'refused', code: 'project-closed', reason: 'The project is closed.' });
        source.authorize = async () => {};

        source.read = async () => {
            throw new ChatUiRefusal('rate-limited', 'The service asked to wait.');
        };

        expect(await r.queries.query(r.session, r.payload)).toMatchObject({ state: 'failed', code: 'rate-limited', reason: 'The service asked to wait.' });
    });

    test('a denied capture survives restart without capturing wider rights', async () => {
        const r = rig();
        r.session.setUiAccess('reply', null);
        expect(await r.queries.query(r.session, r.payload)).toMatchObject({ state: 'refused', code: 'access-unavailable' });
        expect(r.counts().captures).toBe(0);
    });

    test('a fork captures the current chat’s rights', async () => {
        const r = rig();
        r.session.thread.upsert({ ...r.item, uiQueries: { authorChatId: 'original', blocks: {} } });
        r.revoke();
        expect((await r.queries.query(r.session, r.payload)).state).toBe('refused');
        expect(r.counts().captures).toBe(1);
    });

    test('validates the host result before it reaches the UI', async () => {
        const r = rig();
        r.setValue({ count: 'bad' });
        const reading = await r.queries.query(r.session, r.payload);
        expect(reading.state).toBe('failed');
        expect(reading.value).toBeUndefined();
    });

    test('a choice receives only the issued query value', async () => {
        const r = rig();
        const reading = await r.queries.query(r.session, r.payload);
        const choice = r.block.nodes[1]!.children[0]!;
        const payload = { ...r.payload, choiceId: choice.id, reads: { $data: reading.readId! } };
        const values = await r.queries.choiceValues(r.session, payload);
        expect(resolveUiChoice(r.block, choice.id, {}, values).context).toBe('Count 7');
        await expect(r.queries.choiceValues(r.session, { ...payload, reads: { $data: 'invented' } })).rejects.toThrow('Refresh');
        r.revoke();
        await expect(r.queries.choiceValues(r.session, payload)).rejects.toThrow('No access');
    });

    test('freezes the first values and fallback in metadata, without logging a second tree', async () => {
        const r = rig();
        r.queries.observe(r.session, r.item, true);
        await r.frozen;
        const item = r.session.thread.get('reply') as ChatAssistantItem;
        expect(item.uiQueries!.blocks.block!.readings.$data!.value).toEqual({ count: 7 });
        expect(item.uiQueries!.blocks.block!.fallback).toContain('Count: 7');
        expect(item.uiQueries!.blocks.block!.fallback).toContain('$data: status');
        expect(r.events.every((event) => event.type === 'delta' && event.uiQueries && !event.ui)).toBe(true);
    });
});

test('a block its readings take past the budget is frozen without links, and so is every block after it', async () => {
    const r = rig();
    const rows = {
        args: z.object({}).strict(),
        result: z.array(z.number()),
        authorize: async () => {},
        read: async () => Array.from({ length: 90 }, (_, i) => i)
    };

    const queries = new ChatUiQueries({
        capture: async () => ({}),
        sources: { rows },
        link: async (_info, _access, target) => ({ state: 'chip', target })
    });

    const compiled = (id: string, source: string) => ({
        ...compileUiBlock(source, { id, final: true, querySchemas: { rows: rows.args } }),
        revision: 'rev'
    });

    const nested = '$rows = @Query("rows", {})\n<Each items={$rows} as="row"><Each items={$rows} as="cell"><Text>{cell}</Text></Each></Each>';
    const file = compiled('file', '<File path="readme.md"/>');
    const item: ChatAssistantItem = { ...r.item, ui: [compiled('nested', nested), file] };
    r.session.thread.upsert(item);
    queries.observe(r.session, item, true);
    await queries.whenFrozen(r.session, 'reply');

    const { blocks } = (r.session.thread.get('reply') as ChatAssistantItem).uiQueries!;
    expect(blocks.nested).toMatchObject({ readings: { $rows: { state: 'fresh' } }, links: {} });
    expect(blocks.file).toMatchObject({ links: { [file.nodes[0]!.id]: { state: 'chip' } } });
});

test('a frozen read id survives cache loss and schema defaults after restart', async () => {
    const r = rig();
    r.queries.observe(r.session, r.item, true);
    await r.frozen;
    const item = r.session.thread.get('reply') as ChatAssistantItem;
    const reading = item.uiQueries!.blocks.block!.readings.$data!;
    r.queries.forget('chat');
    const values = await r.queries.choiceValues(r.session, { ...r.payload, choiceId: r.block.nodes[1]!.children[0]!.id, reads: { $data: reading.readId! } });
    expect(values).toEqual({ $data: { count: 7 } });
    const count = r.events.length;
    r.queries.observe(r.session, item, true);
    // The in-memory observer must get a chance to run before checking that it emits nothing.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(r.events).toHaveLength(count);
});

test('opening a stored link resolves its node again and refuses stale or invented nodes', async () => {
    const r = rig();
    let allowed = true;

    const queries = new ChatUiQueries({
        capture: async () => ({ readable: true }),
        sources: {},
        link: async (_info, _access, target) => {
            if (!allowed) {
                throw new Error('Removed');
            }

            return { state: 'chip', target };
        }
    });

    const block = { ...compileUiBlock('<File path="readme.md"/>', { id: 'block', final: true }), revision: 'rev' };
    r.session.thread.upsert({ ...r.item, ui: [block] });
    const payload = { ...r.payload, nodeId: block.nodes[0]!.id };
    expect(await queries.link(r.session, payload)).toMatchObject({ state: 'chip', target: { type: 'File', path: 'readme.md' } });
    allowed = false;
    expect(await queries.link(r.session, payload)).toMatchObject({ state: 'plain', reason: 'This query could not be read.' });
    expect((await queries.link(r.session, { ...payload, nodeId: 'other' })).state).toBe('plain');
    expect((await queries.link(r.session, { ...payload, revision: 'old' })).state).toBe('plain');
});

test('an open Diff is read for the node the stored block draws, with the request that node wrote', async () => {
    const r = rig();
    const requests: unknown[] = [];
    let answer: { patch: string; truncated?: boolean } | Error = { patch: '@@ -1 +1 @@\n-old\n+new\n' };

    const queries = new ChatUiQueries({
        capture: async () => ({ readable: true }),
        sources: {},
        diff: async (_info, _access, request) => {
            requests.push(request);

            if (answer instanceof Error) {
                throw answer;
            }

            return answer;
        }
    });

    const source = '<Diff path="src/a.ts" open from="main" to="feature" whitespace="hide"/><Diff path="src/closed.ts"/><File path="readme.md"/>';
    const block = { ...compileUiBlock(source, { id: 'block', final: true }), revision: 'rev' };
    r.session.thread.upsert({ ...r.item, ui: [block] });
    const [open, closed, file] = block.nodes.map((node) => ({ ...r.payload, nodeId: node.id }));
    expect(await queries.diff(r.session, open!)).toEqual({ state: 'patch', patch: '@@ -1 +1 @@\n-old\n+new\n' });
    expect(requests).toEqual([{ path: 'src/a.ts', from: 'main', to: 'feature', whitespace: 'hide' }]);
    expect(await queries.diff(r.session, closed!)).toMatchObject({ state: 'refused', code: 'link-unsupported' });
    expect(await queries.diff(r.session, file!)).toMatchObject({ state: 'refused', code: 'link-unsupported' });
    expect(await queries.diff(r.session, { ...open!, revision: 'old' })).toMatchObject({ state: 'refused', code: 'block-stale' });
    expect(requests).toHaveLength(1);
    answer = new ChatUiRefusal('outside-project', 'Outside the project.');
    expect(await queries.diff(r.session, open!)).toEqual({ state: 'refused', code: 'outside-project', reason: 'Outside the project.' });
    // A patch past the limit is cut on a line and says so.
    answer = { patch: `${'+line\n'.repeat(50_000)}+tail` };
    const long = await queries.diff(r.session, open!);
    expect(long.truncated).toBe(true);
    expect(long.patch!.length).toBeLessThanOrEqual(256 * 1024);
    expect(long.patch!.endsWith('+line\n')).toBe(true);

    const none = new ChatUiQueries({ capture: async () => ({ readable: true }), sources: {} });
    expect(await none.diff(r.session, open!)).toMatchObject({ state: 'refused', code: 'diffs-unsupported' });
});

describe('reading again', () => {
    afterEach(() => {
        setSystemTime();
    });

    test('a remount is answered with the newest reading, not the oldest', async () => {
        const r = rig();
        setSystemTime(new Date(0));
        await r.queries.query(r.session, r.payload);
        setSystemTime(new Date(11_000));
        r.setValue({ count: 8 });
        const newer = await r.queries.query(r.session, r.payload);
        expect(newer).toMatchObject({ state: 'fresh', value: { count: 8 } });
        setSystemTime(new Date(12_000));
        expect(await r.queries.query(r.session, r.payload)).toEqual(newer);
        expect(r.counts().reads).toBe(2);
    });

    test('a changed input reads at once, and the same input waits for the refresh interval', async () => {
        const r = rig();

        const block = {
            ...compileUiBlock('$rows = @Query("status", {repo: ".", limit: $limit})\n$limit = 3\n<Slider min={1} max={10} value={$limit}>Rows</Slider>', {
                id: 'block',
                final: true,
                querySchemas: { status: r.queries.schemas.status! }
            }),
            revision: 'rev'
        };

        r.session.thread.upsert({ ...r.item, ui: [block] });
        const payload = { ...r.payload, query: '$rows' };
        setSystemTime(new Date(0));
        expect((await r.queries.query(r.session, payload)).state).toBe('fresh');
        setSystemTime(new Date(400));
        expect((await r.queries.query(r.session, { ...payload, values: { $limit: 5 } })).state).toBe('fresh');
        setSystemTime(new Date(500));
        expect(await r.queries.query(r.session, { ...payload, values: { $limit: 6 } })).toMatchObject({ state: 'failed', code: 'refresh-limit' });
        expect(r.counts().reads).toBe(2);
    });
});

describe('a query that reads a text field', () => {
    afterEach(() => {
        setSystemTime();
    });

    test('reads again after the text changed, once the interval between two reads has passed, and refuses a text past its limit', async () => {
        const r = rig();

        const block = {
            ...compileUiBlock('$q = "a"\n$rows = @Query("status", {repo: $q})\n<TextField value={$q} maxLength={5}>Repository</TextField>', {
                id: 'block',
                final: true,
                querySchemas: { status: r.queries.schemas.status! }
            }),
            revision: 'rev'
        };

        expect(block.diagnostics).toEqual([]);
        r.session.thread.upsert({ ...r.item, ui: [block] });
        const payload = { ...r.payload, query: '$rows' };
        setSystemTime(new Date(0));
        expect((await r.queries.query(r.session, payload)).state).toBe('fresh');
        setSystemTime(new Date(100));
        expect(await r.queries.query(r.session, { ...payload, values: { $q: 'ab' } })).toMatchObject({ state: 'failed', code: 'refresh-limit' });
        setSystemTime(new Date(400));
        expect((await r.queries.query(r.session, { ...payload, values: { $q: 'abc' } })).state).toBe('fresh');
        expect(uiQueryArguments(block, '$rows', { $q: 'abc' })).toEqual({ repo: 'abc' });
        expect(r.counts().reads).toBe(2);
        setSystemTime(new Date(800));
        expect((await r.queries.query(r.session, { ...payload, values: { $q: 'abcdef' } })).state).toBe('refused');
        expect(r.counts().reads).toBe(2);
    });
});

test('a choice needs a fresh read of every query its block declares', async () => {
    const r = rig();
    const choice = r.block.nodes[1]!.children[0]!;
    const payload = { ...r.payload, choiceId: choice.id };
    await expect(r.queries.choiceValues(r.session, payload)).rejects.toThrow('Refresh');
    await expect(r.queries.choiceValues(r.session, { ...payload, reads: {} })).rejects.toThrow('Refresh');
    const reading = await r.queries.query(r.session, r.payload);
    r.session.setUiAccess('reply', null);
    await expect(r.queries.choiceValues(r.session, { ...payload, reads: { $data: reading.readId! } })).rejects.toThrow('original access');
});

test('a choice from options a query read is refreshed and sent against the reading it came from', async () => {
    const r = rig();

    const source = {
        args: z.object({}).strict(),
        result: z.array(z.object({ id: z.string(), name: z.string() }).strict()),
        authorize: async () => {},
        read: async () => [
            { id: 'a', name: 'A' },
            { id: 'b', name: 'B' }
        ]
    };

    const block = {
        ...compileUiBlock(
            '$picked = "a"\n$rows = @Query("rows", {})\n<Segmented value={$picked}><Each items={$rows} as="row"><Option value={row.id}>{row.name}</Option></Each></Segmented>\n<Choices><Choice context={"Picked " + $picked}>Choose</Choice></Choices>',
            { id: 'block', final: true, querySchemas: { rows: source.args } }
        ),
        revision: 'rev'
    };

    const session = new ChatSession({
        info: r.session.info,
        items: [{ ...r.item, ui: [block] }],
        uiAccess: { reply: { readable: true } },
        provider: claudeProvider,
        env: () => ({}),
        emit: () => {},
        persist: () => {},
        persistSoon: () => {}
    });

    const queries = new ChatUiQueries({ ...r.host, sources: { rows: source } });
    const payload = { ...r.payload, query: '$rows' };
    const reading = await queries.query(session, payload);
    expect(reading.state).toBe('fresh');

    const again = await queries.query(session, { ...payload, values: { $picked: 'b' } });
    expect(again).toMatchObject({ state: 'fresh', readId: reading.readId });
    expect(await queries.query(session, { ...payload, values: { $picked: 'z' } })).toMatchObject({ state: 'refused' });

    const choice = block.nodes[1]!.children[0]!;
    const choose = { ...r.payload, choiceId: choice.id, reads: { $rows: reading.readId! }, values: { $picked: 'b' } };

    expect(await queries.choiceValues(session, choose)).toEqual({
        $rows: [
            { id: 'a', name: 'A' },
            { id: 'b', name: 'B' }
        ]
    });
    await expect(queries.choiceValues(session, { ...choose, values: { $picked: 'z' } })).rejects.toThrow('allowed values');
});

describe('a reply frozen with its block', () => {
    function frozenRig() {
        const r = rig();
        const source = '<Map><Place lat={52} lon={5}>Known</Place></Map>';
        const block = { ...compileUiBlock(source, { id: 'places', final: true }), revision: 'rev' };
        const item: ChatAssistantItem = { ...r.item, text: '```ui\n' + source + '\n```', ui: [block], uiQueries: { authorChatId: 'chat', blocks: {} } };
        r.session.thread.upsert(item);
        const queries = new ChatUiQueries({ capture: async () => ({}), sources: {} });

        const stored = () => (r.session.thread.get('reply') as ChatAssistantItem).uiQueries!.blocks.places;

        const observe = async () => {
            queries.observe(r.session, item, true);
            await queries.whenFrozen(r.session, 'reply');
        };

        return { ...r, stored, observe };
    }

    test('a block that cannot be kept at all stays in the record with nothing in it, so a reader stops waiting', async () => {
        const r = frozenRig();
        const crowded = { revision: 'x', readings: {}, fallback: 'y'.repeat(140_000) };
        r.session.updateUiQueries('reply', { authorChatId: 'chat', blocks: { crowded } });
        await r.observe();
        expect(r.stored()).toEqual({ revision: 'rev', readings: {}, fallback: '' });
    });
});
