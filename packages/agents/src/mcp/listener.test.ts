import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { request as httpRequest } from 'node:http';
import { connect } from 'node:net';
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

/* Over a bare socket, since an HTTP client merges or refuses a repeated header. Answers the status line. */
function sendRaw(headers: readonly string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = connect(Number(new URL(listener.url).port), '127.0.0.1');
        const lines = ['POST /mcp HTTP/1.1', ...headers, 'Accept: application/json, text/event-stream', 'Content-Type: application/json'];

        socket.on('error', reject);
        socket.once('data', (part: Buffer) => {
            resolve(part.toString().split('\r\n')[0]!);
            socket.destroy();
        });
        socket.write([...lines, `Content-Length: ${LIST.length}`, '', LIST].join('\r\n'));
    });
}

beforeEach(async () => {
    asked = [];
    listener = await listenForTools({
        name: 'notes',
        version: '1',
        callerFor: (token) => {
            asked.push(token);

            return token === 'token' || token === 'other-token' ? 'lead' : null;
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

    // Node keeps the first of a repeated header, so the rest would pass unseen.
    describe('a repeated header', () => {
        const token = 'Authorization: Bearer token';

        test('sent once, each is served', async () => {
            const { host, origin } = new URL(listener.url);

            expect(await sendRaw([`Host: ${host}`, `Origin: ${origin}`, token])).toContain(' 200 ');
        });

        test.each([[token], ['authorization: Bearer other-token'], ['Authorization: Bearer stranger']])(
            'a second token (%p) gets 401 before any is looked up',
            async (second) => {
                expect(await sendRaw([`Host: ${new URL(listener.url).host}`, token, second])).toContain(' 401 ');
                expect(asked).toEqual([]);
            }
        );

        test.each([
            ['Host', 'evil.example'],
            ['Host', null],
            ['Origin', 'https://evil.example'],
            ['Origin', null]
        ])('a second %s (%p, or the same again) is refused before the token is read', async (name, second) => {
            const { host, origin } = new URL(listener.url);
            const own = name === 'Host' ? host : origin;

            expect(await sendRaw([`Host: ${host}`, `Origin: ${origin}`, `${name}: ${second ?? own}`, token])).toContain(' 403 ');
            expect(asked).toEqual([]);
        });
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
