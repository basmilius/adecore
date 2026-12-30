import { ProtocolError, ProtocolErrorCode, Server, WebStandardStreamableHTTPServerTransport, type CallToolResult } from '@modelcontextprotocol/server';
import { ToolRefusal } from '../context/tool.ts';
import { errorText } from '../error-text.ts';
import { refusalResult, type ServedTool } from './served-tool.ts';

export interface ToolServerOptions<Caller extends NonNullable<unknown>> {
    /** The name and version a client reads of this server. */
    readonly name: string;
    readonly version: string;

    /** What a client tells its model about these tools as a whole. */
    readonly instructions?: string;

    /** Who holds this token. A token nobody holds gives nothing and is answered with 401. */
    callerFor(token: string): Caller | null | undefined | Promise<Caller | null | undefined>;

    /** The tools this caller has, asked again for every list and every call. */
    toolsFor(caller: Caller): readonly ServedTool[] | Promise<readonly ServedTool[]>;

    /** The refusal an error of the host's own stands for, or null for one that broke the tool. */
    refusalOf?(error: unknown): ToolRefusal | null;

    /** The refusal for a tool this caller does not have. Without it, the refusal names the tools it does have. */
    unknownTool?(name: string, tools: readonly ServedTool[]): ToolRefusal;
}

export type ToolHandler = (request: Request) => Promise<Response>;

/** The caller behind an `Authorization` header, or null without a token anyone holds. */
export async function callerOf<Caller extends NonNullable<unknown>>(
    options: ToolServerOptions<Caller>,
    authorization: string | null | undefined
): Promise<Caller | null> {
    const token = /^Bearer +(\S+)$/i.exec(authorization ?? '')?.[1];

    return token === undefined ? null : ((await options.callerFor(token)) ?? null);
}

export function unknownToken(): Response {
    return new Response('Unknown token', { status: 401 });
}

/** The answer to a request that broke. The log has the reason, the caller never does. */
export function requestFailed(error: unknown): Response {
    console.error('An MCP request failed:', errorText(error));

    return new Response('Request failed', { status: 500 });
}

async function listTools<Caller extends NonNullable<unknown>>(options: ToolServerOptions<Caller>, caller: Caller) {
    try {
        const tools = await options.toolsFor(caller);

        return {
            tools: tools.map(({ name, description, inputSchema, annotations, _meta }) => ({
                name,
                description,
                inputSchema,
                ...(annotations === undefined ? {} : { annotations }),
                ...(_meta === undefined ? {} : { _meta })
            }))
        };
    } catch (e) {
        console.error('Listing the MCP tools failed:', errorText(e));

        // The server sends the message of whatever is thrown here, so the error itself may not leave.
        throw new ProtocolError(ProtocolErrorCode.InternalError, 'The tools could not be listed');
    }
}

function unknownTool(name: string, tools: readonly ServedTool[]): ToolRefusal {
    return new ToolRefusal(
        'unknown-tool',
        `${name} is no tool here`,
        tools.map((tool) => tool.name)
    );
}

function refusalOf<Caller extends NonNullable<unknown>>(options: ToolServerOptions<Caller>, error: unknown): ToolRefusal | null {
    if (error instanceof ToolRefusal) {
        return error;
    }

    try {
        return options.refusalOf?.(error) ?? null;
    } catch (e) {
        console.error('Reading the error of an MCP tool failed:', errorText(e));

        return null;
    }
}

async function runTool<Caller extends NonNullable<unknown>>(
    options: ToolServerOptions<Caller>,
    caller: Caller,
    name: string,
    input: Readonly<Record<string, unknown>>
): Promise<CallToolResult> {
    const tools = await options.toolsFor(caller);
    const tool = tools.find((candidate) => candidate.name === name);

    if (tool === undefined) {
        throw options.unknownTool?.(name, tools) ?? unknownTool(name, tools);
    }

    return { content: await tool.run(input) };
}

async function callTool<Caller extends NonNullable<unknown>>(
    options: ToolServerOptions<Caller>,
    caller: Caller,
    name: string,
    input: Readonly<Record<string, unknown>>
): Promise<CallToolResult> {
    try {
        return await runTool(options, caller, name, input);
    } catch (e) {
        const refusal = refusalOf(options, e);

        if (refusal !== null) {
            return refusalResult(refusal.code, refusal.message, refusal.lines);
        }

        console.error(`MCP tool ${name} failed:`, errorText(e));

        return refusalResult('failed', `${name} failed unexpectedly`);
    }
}

/** Answers one request of a caller whose token was checked, with a server of its own: no request knows of another. */
export async function answerCaller<Caller extends NonNullable<unknown>>(
    options: ToolServerOptions<Caller>,
    caller: Caller,
    request: Request
): Promise<Response> {
    const { name, version, instructions } = options;
    const server = new Server({ name, version }, { capabilities: { tools: {} }, ...(instructions === undefined ? {} : { instructions }) });
    server.setRequestHandler('tools/list', () => listTools(options, caller));
    server.setRequestHandler('tools/call', ({ params }) => callTool(options, caller, params.name, params.arguments ?? {}));

    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);

    return transport.handleRequest(request);
}

/**
 * Serves tools over MCP (Streamable HTTP without sessions) to a host with an HTTP server of its own. The bearer token
 * of every request says who is calling. The host checks the address, `Host` and `Origin` before it hands a request over.
 */
export function toolHandler<Caller extends NonNullable<unknown>>(options: ToolServerOptions<Caller>): ToolHandler {
    return async (request) => {
        try {
            const caller = await callerOf(options, request.headers.get('authorization'));

            return caller === null ? unknownToken() : await answerCaller(options, caller, request);
        } catch (e) {
            return requestFailed(e);
        }
    };
}
