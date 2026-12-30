import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { answerCaller, callerOf, requestFailed, unknownToken, type ToolServerOptions } from './handler.ts';

const PATH = '/mcp';

/* Far more than a call of a tool needs. */
const MAX_BODY_BYTES = 1024 * 1024;

export interface ToolListener {
    /** Where a CLI on this computer reaches the tools. */
    readonly url: string;

    /** Stops listening and ends every open connection. */
    close(): Promise<void>;
}

/* Null for a body over the limit. */
async function bodyOf(request: IncomingMessage): Promise<Uint8Array<ArrayBuffer> | null> {
    const parts: Buffer[] = [];
    let size = 0;

    for await (const part of request as AsyncIterable<Buffer>) {
        size += part.byteLength;

        if (size > MAX_BODY_BYTES) {
            return null;
        }

        parts.push(part);
    }

    return new Uint8Array(Buffer.concat(parts));
}

async function answer<Caller extends NonNullable<unknown>>(options: ToolServerOptions<Caller>, request: IncomingMessage, port: number): Promise<Response> {
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    // `headers` keeps only the first of a repeated header, so a second host, origin or token would pass unseen there.
    const { host: [host, ...otherHosts] = [], origin: origins = [], authorization: authorizations = [] } = request.headersDistinct;
    const isOwnOrigin = origins.length === 0 || (origins.length === 1 && hosts.some((own) => origins[0] === `http://${own}`));

    // A page whose name was pointed at this computer reaches the port too, and only these two headers tell it apart.
    if (host === undefined || otherHosts.length > 0 || !hosts.includes(host) || !isOwnOrigin) {
        return new Response('Unknown host or origin', { status: 403 });
    }

    if (request.url?.split('?')[0] !== PATH) {
        return new Response('Unknown address', { status: 404 });
    }

    const caller = authorizations.length === 1 ? await callerOf(options, authorizations[0]) : null;

    if (caller === null) {
        return unknownToken();
    }

    const body = request.method === 'POST' ? await bodyOf(request) : undefined;

    if (body === null) {
        return new Response('Too large', { status: 413 });
    }

    const headers = new Headers(
        Object.entries(request.headers).flatMap(([name, value]): [string, string][] => (typeof value === 'string' ? [[name, value]] : []))
    );

    return answerCaller(options, caller, new Request(`http://${host}${PATH}`, { method: request.method, headers, body }));
}

async function send({ status, headers, body }: Response, response: ServerResponse): Promise<void> {
    response.writeHead(status, Object.fromEntries(headers));

    if (body === null) {
        response.end();

        return;
    }

    response.flushHeaders();
    // A consumer that compiles this source with the DOM types has another `ReadableStream` than Node's, for the same object.
    await pipeline(Readable.fromWeb(body as unknown as NodeReadableStream), response);
}

/**
 * Serves tools as `toolHandler` does, on a free port of `127.0.0.1`, for a host without an HTTP server of its own. A request
 * with a foreign `Host` or `Origin` is refused before its token is read.
 */
export async function listenForTools<Caller extends NonNullable<unknown>>(options: ToolServerOptions<Caller>): Promise<ToolListener> {
    const respond = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
        const answered = await answer(options, request, port).catch((e: unknown) => {
            // The client left before its request was in, so there is nobody to answer and nothing broke here.
            if (request.destroyed && !request.complete) {
                return null;
            }

            return requestFailed(e);
        });

        if (answered === null) {
            response.destroy();

            return;
        }

        await send(answered, response);
    };

    const server = createServer((request, response) => {
        // Only a client that left during the answer ends up here.
        respond(request, response).catch(() => response.destroy());
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });

    const { port } = server.address() as AddressInfo;

    return {
        url: `http://127.0.0.1:${port}${PATH}`,
        close: () =>
            new Promise((resolve) => {
                server.close(() => resolve());
                server.closeAllConnections();
            })
    };
}
