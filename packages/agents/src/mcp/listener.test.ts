import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { request as httpRequest } from 'node:http';
import { listenForTools, type ToolListener } from './listener.ts';

const LIST = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });

interface Sent {
    path?: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
}

let listener: ToolListener;
let asked: string[];

/* Over `node:http`, since `fetch` may not be told which `Host` to send. */
function send({ path = '/mcp', method = 'POST', headers = {}, body = LIST }: Sent = {}): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
        const request = httpRequest(
            {
                host: '127.0.0.1',
                port: new URL(listener.url).port,
                path,
                method,
                headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', authorization: 'Bearer token', ...headers }
            },
            (response) => {
                let text = '';

                response.on('data', (part: Buffer) => {
                    text += part.toString();
                });
                response.on('end', () => resolve({ status: response.statusCode ?? 0, text }));
            }
        );

        request.on('error', reject);
        request.end(method === 'POST' ? body : undefined);
    });
}

beforeEach(async () => {
    asked = [];
    listener = await listenForTools({
        name: 'notes',
        version: '1',
        callerFor: (token) => {
            asked.push(token);

            return token === 'token' ? 'lead' : null;
        },
        toolsFor: () => [{ name: 'note_read', description: 'Reads a note.', inputSchema: { type: 'object', properties: {} }, run: async () => [] }]
    });
});

afterEach(async () => {
    await listener.close();
});

describe('the listener', () => {
    test('serves the tools on 127.0.0.1 to a caller with a token', async () => {
        const { status, text } = await send();

        expect(listener.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
        expect(status).toBe(200);
        expect(JSON.parse(text)).toMatchObject({ result: { tools: [{ name: 'note_read' }] } });
    });

    test('a request that names this computer as localhost or comes from itself is served', async () => {
        const { host, origin, port } = new URL(listener.url);

        expect((await send({ headers: { host: `localhost:${port}` } })).status).toBe(200);
        expect((await send({ headers: { host, origin } })).status).toBe(200);
    });

    test.each([
        [{ host: 'evil.example' }],
        [{ host: '127.0.0.1:1' }],
        [{ host: '127.0.0.1' }],
        [{ origin: 'https://evil.example' }],
        [{ origin: 'http://localhost:1' }],
        [{ origin: 'null' }]
    ])('%p is refused before its token is read', async (headers) => {
        expect(await send({ headers })).toEqual({ status: 403, text: 'Unknown host or origin' });
        expect(asked).toEqual([]);
    });

    test('an unknown token gets nothing, whatever it sends', async () => {
        expect(await send({ headers: { authorization: 'Bearer stranger' } })).toEqual({ status: 401, text: 'Unknown token' });
        expect(await send({ headers: { authorization: '' } })).toEqual({ status: 401, text: 'Unknown token' });
        expect(await send({ headers: { authorization: 'Bearer stranger' }, method: 'GET' })).toEqual({ status: 401, text: 'Unknown token' });
    });

    test('another address and a body over the limit are refused', async () => {
        expect((await send({ path: '/' })).status).toBe(404);
        expect((await send({ path: '/mcp/other' })).status).toBe(404);
        expect(await send({ body: ' '.repeat(1024 * 1024 + 1) })).toEqual({ status: 413, text: 'Too large' });
    });

    test('nothing listens once it closed', async () => {
        await listener.close();

        await expect(send()).rejects.toThrow();
    });
});
