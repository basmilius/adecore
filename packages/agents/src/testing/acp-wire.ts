import type { FakeIo } from './fake-cli.ts';

export type Frame = Record<string, unknown>;

/* The JSON-RPC frames an ACP agent sends, the same in every protocol version. `sessionId` is read at each update. */
export function acpWire(io: FakeIo, sessionId: () => string) {
    const send = (frame: Frame): void => {
        io.out({ jsonrpc: '2.0', ...frame });
    };

    return {
        send,
        respond: (id: unknown, result: unknown): void => send({ id, result }),
        refuse: (id: unknown, code: number, message: string): void => send({ id, error: { code, message } }),
        update: (fields: Frame): void => send({ method: 'session/update', params: { sessionId: sessionId(), update: fields } })
    };
}

export function promptBlocks(params: Frame): Frame[] {
    return Array.isArray(params.prompt) ? (params.prompt as Frame[]) : [];
}

export function promptText(params: Frame): string {
    return promptBlocks(params)
        .filter((block) => block.type === 'text')
        .map((block) => String(block.text))
        .join('\n');
}
