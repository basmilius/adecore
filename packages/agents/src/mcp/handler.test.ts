import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { z } from 'zod';
import { defineTool, ToolRefusal, type Tool, type ToolCallBase } from '../context/tool.ts';
import { toolHandler, type ToolServerOptions } from './handler.ts';
import { servedTool, type ServedTool } from './served-tool.ts';

interface Call extends ToolCallBase {
    owner: string;
}

interface Answer {
    text: string;
    picture?: string;
}

interface Reply {
    result?: { instructions?: string; isError?: boolean; content?: unknown[]; tools?: unknown[] };
    error?: { code: number; message: string };
}

class StoreError extends Error {}

const SECRET = '/home/person/secret.db is locked';

const noteRead = defineTool('note', {
    name: 'note_read',
    description: 'Reads a note.',
    input: z.object({ id: z.string({ error: 'note_read needs id' }).describe('The note') }),
    annotations: { readOnly: true },
    async run({ id }, { owner }: Call): Promise<Answer> {
        if (id === 'gone') {
            throw new ToolRefusal('not-found', 'No note is named gone', ['a\tFirst', 'b\tSecond']);
        }

        if (id === 'stale') {
            throw new StoreError('The note changed');
        }

        if (id === 'broken') {
            throw new Error(SECRET);
        }

        return { text: `${owner} reads ${id}`, ...(id === 'drawn' ? { picture: 'cGljdHVyZQ==' } : {}) };
    }
});

const noteDrop = defineTool('note', {
    name: 'note_drop',
    description: 'Drops a note.',
    input: z.object({}),
    annotations: { destructive: true },
    run: async (_input, { owner }: Call): Promise<Answer> => ({ text: `${owner} dropped it` })
});

function toolsOf(owner: string, tools: readonly Tool<Call, Answer>[]): ServedTool[] {
    return tools.map((tool) =>
        servedTool(tool, { owner }, ({ text, picture }) => [
            { type: 'text', text },
            ...(picture === undefined ? [] : [{ type: 'image' as const, data: picture, mimeType: 'image/png' }])
        ])
    );
}

const options: ToolServerOptions<string> = {
    name: 'notes',
    version: '3',
    instructions: 'Notes of this project.',
    callerFor: (token) =>
        new Map([
            ['lead-token', 'lead'],
            ['helper-token', 'helper']
        ]).get(token),
    toolsFor: async (caller) => toolsOf(caller, caller === 'lead' ? [noteRead, noteDrop] : [noteRead])
};

function post(method: string, params: unknown, authorization: string | null = 'Bearer lead-token'): Request {
    return new Request('http://127.0.0.1/mcp', {
        method: 'POST',
        headers: {
            accept: 'application/json, text/event-stream',
            'content-type': 'application/json',
            ...(authorization === null ? {} : { authorization })
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    });
}

async function ask(method: string, params: unknown, changed: Partial<ToolServerOptions<string>> = {}, token = 'lead-token'): Promise<Reply> {
    return (await (await toolHandler({ ...options, ...changed })(post(method, params, `Bearer ${token}`))).json()) as Reply;
}

async function call(name: string, input: unknown, changed: Partial<ToolServerOptions<string>> = {}, token?: string): Promise<Reply['result']> {
    return (await ask('tools/call', { name, arguments: input }, changed, token)).result;
}

function refused(text: string) {
    return { isError: true, content: [{ type: 'text', text }] };
}

let logged: ReturnType<typeof spyOn<Console, 'error'>>;

beforeEach(() => {
    logged = spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    logged.mockRestore();
});

describe('the token', () => {
    test.each([[null], ['Bearer stranger'], ['Bearer '], ['Basic lead-token'], ['lead-token'], ['Bearer lead-token helper-token']])(
        '%p gets 401 and no tool list',
        async (authorization) => {
            const response = await toolHandler(options)(post('tools/list', {}, authorization));

            expect(response.status).toBe(401);
            expect(await response.text()).toBe('Unknown token');
        }
    );

    test('a lookup that breaks lets nobody in and tells nobody why', async () => {
        const response = await toolHandler({
            ...options,
            callerFor: () => {
                throw new Error(SECRET);
            }
        })(post('tools/list', {}));

        expect(response.status).toBe(500);
        expect(await response.text()).toBe('Request failed');
        expect(JSON.stringify(logged.mock.calls)).toContain(SECRET);
    });
});

describe('the server', () => {
    test('says its name, version and instructions', async () => {
        const params = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } };

        expect((await ask('initialize', params)).result).toMatchObject({ serverInfo: { name: 'notes', version: '3' }, instructions: 'Notes of this project.' });
    });

    test('lists the tools of the caller, as a client reads them', async () => {
        const read = {
            name: 'note_read',
            description: 'Reads a note.',
            inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The note' } }, required: ['id'] },
            annotations: { readOnlyHint: true, destructiveHint: false }
        };

        expect((await ask('tools/list', {}, {}, 'helper-token')).result?.tools).toEqual([read]);
        expect((await ask('tools/list', {})).result?.tools).toEqual([
            read,
            {
                name: 'note_drop',
                description: 'Drops a note.',
                inputSchema: { type: 'object', properties: {} },
                annotations: { readOnlyHint: false, destructiveHint: true }
            }
        ]);
    });

    test('lists a tool with a schema and hints of the host, and nothing else the host keeps on it', async () => {
        const inputSchema = { type: 'object' as const, properties: { project: { type: 'string' as const } }, required: ['project'] };
        const own = { name: 'own', description: 'Own.', inputSchema, _meta: { 'anthropic/alwaysLoad': true }, audience: 'home', run: async () => [] };

        expect((await ask('tools/list', {}, { toolsFor: () => [own] })).result?.tools).toEqual([
            { name: 'own', description: 'Own.', inputSchema, _meta: { 'anthropic/alwaysLoad': true } }
        ]);
    });

    test('a list that breaks does not say why', async () => {
        const reply = await ask('tools/list', {}, { toolsFor: () => Promise.reject(new Error(SECRET)) });

        expect(reply.error?.message).toBe('The tools could not be listed');
        expect(JSON.stringify(reply)).not.toContain(SECRET);
        expect(JSON.stringify(logged.mock.calls)).toContain(SECRET);
    });
});

describe('a call', () => {
    test('runs as the caller and answers its text and picture', async () => {
        expect(await call('note_read', { id: 'a' }, {}, 'helper-token')).toEqual({ content: [{ type: 'text', text: 'helper reads a' }] });
        expect(await call('note_read', { id: 'drawn' })).toEqual({
            content: [
                { type: 'text', text: 'lead reads drawn' },
                { type: 'image', data: 'cGljdHVyZQ==', mimeType: 'image/png' }
            ]
        });
    });

    test('a refusal has its code and sentence first and a line for each thing the call would accept', async () => {
        expect(await call('note_read', { id: 'gone' })).toEqual(refused('refused not-found: No note is named gone\na\tFirst\nb\tSecond'));
        expect(await call('note_read', {})).toEqual(refused('refused bad-arguments: note_read needs id\nfields\tid'));
        expect(logged).not.toHaveBeenCalled();
    });

    test('a tool the caller does not have is refused, in the words of the host when it has them', async () => {
        expect(await call('note_drop', {}, {}, 'helper-token')).toEqual(refused('refused unknown-tool: note_drop is no tool here\nnote_read'));
        expect(
            await call('note_drop', {}, { unknownTool: (name) => new ToolRefusal('unknown-tool', `${name} is not a tool this session has`) }, 'helper-token')
        ).toEqual(refused('refused unknown-tool: note_drop is not a tool this session has'));
    });

    test('an error of the host becomes the refusal it names', async () => {
        const refusalOf = (error: unknown) => (error instanceof StoreError ? new ToolRefusal('rev-conflict', error.message) : null);

        expect(await call('note_read', { id: 'stale' }, { refusalOf })).toEqual(refused('refused rev-conflict: The note changed'));
        expect(await call('note_read', { id: 'broken' }, { refusalOf })).toEqual(refused('refused failed: note_read failed unexpectedly'));
    });

    test('an unexpected error is logged and never reaches the caller', async () => {
        const failed = refused('refused failed: note_read failed unexpectedly');
        const broken = () => {
            throw new Error(SECRET);
        };

        expect(await call('note_read', { id: 'broken' })).toEqual(failed);
        expect(JSON.stringify(logged.mock.calls)).toContain(SECRET);
        expect(await call('note_read', { id: 'a' }, { toolsFor: broken })).toEqual(failed);
        expect(await call('note_read', { id: 'stale' }, { refusalOf: broken })).toEqual(failed);
    });
});
