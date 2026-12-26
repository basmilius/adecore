import { asError } from './as-error.ts';
import type { Disposable, LspTransport, RequestId, RequestOptions, RpcMessage, RpcRequest, WorkDoneProgress } from './protocol.ts';

export const ErrorCodes = {
    InvalidRequest: -32600,
    MethodNotFound: -32601,
    InternalError: -32603,
    ServerNotInitialized: -32002,
    RequestCancelled: -32800,
    ContentModified: -32801
} as const;

export class LspError extends Error {
    readonly code: number;
    readonly data?: unknown;

    constructor(message: string, code: number = ErrorCodes.InternalError, data?: unknown) {
        super(message);
        this.name = 'LspError';
        this.code = code;
        this.data = data;
    }
}

/* The document changed or closed before the answer arrived, so the answer describes a text that is gone. */
export class StaleResultError extends LspError {
    readonly uri: string;

    constructor(uri: string) {
        super(`The document changed before its language result arrived: ${uri}`, ErrorCodes.ContentModified);
        this.name = 'StaleResultError';
        this.uri = uri;
    }
}

export type RequestHandler = (params: unknown, signal: AbortSignal) => unknown | Promise<unknown>;
type NotificationHandler = (params: unknown) => void | Promise<void>;

interface PendingRequest {
    resolve(value: unknown): void;
    reject(error: unknown): void;
    cleanup(): void;
}

function cancelledError(): LspError {
    return new LspError('Request canceled', ErrorCodes.RequestCancelled);
}

export class JsonRpcConnection {
    readonly transport: LspTransport;
    readonly timeoutMs: number;
    private nextId = 0;
    private closed = false;
    private failure?: Error;
    private sendQueue: Promise<void> = Promise.resolve();
    private readonly pending = new Map<RequestId, PendingRequest>();
    private readonly incoming = new Map<RequestId, AbortController>();
    private readonly handlers = new Map<string, RequestHandler>();
    private readonly notifications = new Map<string, Set<NotificationHandler>>();
    private readonly errors = new Set<(error: Error) => void>();
    private readonly closes = new Set<(error?: Error) => void>();
    private readonly subscriptions: Disposable[];

    /* A `timeoutMs` of 0 turns the deadline off; a request then ends by its reply or its signal. */
    constructor(transport: LspTransport, timeoutMs = 30_000) {
        this.transport = transport;
        this.timeoutMs = timeoutMs;

        this.subscriptions = [
            transport.onMessage((message) => {
                void this.receive(message).catch((error) => this.reportError(error));
            }),
            transport.onClose((error) => this.finish(error))
        ];
    }

    get isClosed(): boolean {
        return this.closed;
    }

    request<T = unknown>(method: string, params?: unknown, options: RequestOptions = {}): Promise<T> {
        if (this.closed) {
            return Promise.reject(this.closedError());
        }

        if (options.signal?.aborted) {
            return Promise.reject(cancelledError());
        }

        const id = ++this.nextId;
        const progress = this.progressOf(id, params, options);
        return new Promise<T>((resolve, reject) => {
            let timer: ReturnType<typeof setTimeout> | undefined;

            const cancel = (error: LspError): void => {
                if (!this.pending.has(id)) {
                    return;
                }

                this.settle(id, undefined, error);
                void this.notify('$/cancelRequest', { id }).catch((failure) => this.reportError(failure));
            };

            const abort = (): void => cancel(cancelledError());

            this.pending.set(id, {
                resolve: (value) => resolve(value as T),
                reject,
                cleanup: () => {
                    clearTimeout(timer);
                    options.signal?.removeEventListener('abort', abort);
                    progress.listening?.dispose();
                }
            });

            options.signal?.addEventListener('abort', abort, { once: true });
            const timeout = options.timeoutMs ?? this.timeoutMs;

            if (timeout > 0) {
                timer = setTimeout(() => cancel(new LspError(`LSP request timed out: ${method}`, ErrorCodes.RequestCancelled)), timeout);
            }

            void this.send({ jsonrpc: '2.0', id, method, params: progress.params }).catch((error) => this.settle(id, undefined, error));
        });
    }

    private progressOf(id: RequestId, params: unknown, options: RequestOptions): { params: unknown; listening?: Disposable } {
        const { onPartialResult, onWorkDoneProgress } = options;
        if ((onPartialResult === undefined && onWorkDoneProgress === undefined) || params === null || typeof params !== 'object' || Array.isArray(params)) {
            return { params };
        }
        const partialResultToken = onPartialResult === undefined ? undefined : `adecore-partial-${id}`;
        const workDoneToken = onWorkDoneProgress === undefined ? undefined : `adecore-work-${id}`;
        const listening = this.onNotification('$/progress', (value) => {
            const { token, value: report } = value as { token: unknown; value: unknown };
            if (token === partialResultToken) {
                onPartialResult?.(report);
            } else if (token === workDoneToken) {
                onWorkDoneProgress?.(report as WorkDoneProgress);
            }
        });
        return {
            params: {
                ...params,
                ...(partialResultToken === undefined ? {} : { partialResultToken }),
                ...(workDoneToken === undefined ? {} : { workDoneToken })
            },
            listening
        };
    }

    notify(method: string, params?: unknown): Promise<void> {
        return this.send({ jsonrpc: '2.0', method, params });
    }

    onRequest(method: string, handler: RequestHandler): Disposable {
        if (this.handlers.has(method)) {
            throw new Error(`LSP request handler already registered: ${method}`);
        }

        this.handlers.set(method, handler);

        return {
            dispose: () => {
                if (this.handlers.get(method) === handler) {
                    this.handlers.delete(method);
                }
            }
        };
    }

    onNotification(method: string, listener: NotificationHandler): Disposable {
        const listeners = this.notifications.get(method) ?? new Set<NotificationHandler>();
        this.notifications.set(method, listeners);
        listeners.add(listener);

        return {
            dispose: () => {
                listeners.delete(listener);

                if (listeners.size === 0) {
                    this.notifications.delete(method);
                }
            }
        };
    }

    onError(listener: (error: Error) => void): Disposable {
        this.errors.add(listener);

        return {
            dispose: () => {
                this.errors.delete(listener);
            }
        };
    }

    onClose(listener: (error?: Error) => void): Disposable {
        this.closes.add(listener);

        if (this.closed) {
            listener(this.failure);
        }

        return {
            dispose: () => {
                this.closes.delete(listener);
            }
        };
    }

    reportError(error: unknown): void {
        const normalized = asError(error);

        for (const listener of this.errors) {
            try {
                listener(normalized);
            } catch {
                // An error observer must not break protocol dispatch.
            }
        }
    }

    async close(): Promise<void> {
        this.finish();
        await this.transport.close();
    }

    private closedError(): LspError {
        return new LspError(this.failure === undefined ? 'LSP connection is closed' : `LSP connection is closed: ${this.failure.message}`);
    }

    private send(message: RpcMessage): Promise<void> {
        const sent = this.sendQueue.then(async () => {
            if (this.closed) {
                throw this.closedError();
            }

            await this.transport.send(message);
        });

        this.sendQueue = sent.catch((error) => this.finish(asError(error)));

        return sent;
    }

    private settle(id: RequestId, result?: unknown, error?: unknown): void {
        const request = this.pending.get(id);

        if (!request) {
            return;
        }

        this.pending.delete(id);
        request.cleanup();

        if (error !== undefined) {
            request.reject(error);
        } else {
            request.resolve(result);
        }
    }

    private async receive(value: unknown): Promise<void> {
        if (this.closed) {
            return;
        }

        if (!value || typeof value !== 'object' || !('jsonrpc' in value) || value.jsonrpc !== '2.0') {
            throw new LspError('Invalid JSON-RPC message', ErrorCodes.InvalidRequest);
        }

        const message = value as RpcMessage;

        if ('method' in message) {
            if (typeof message.method !== 'string') {
                throw new LspError('Invalid JSON-RPC method', ErrorCodes.InvalidRequest);
            }

            if ('id' in message) {
                if (typeof message.id !== 'number' && typeof message.id !== 'string') {
                    throw new LspError('Invalid request id', ErrorCodes.InvalidRequest);
                }

                await this.handleRequest(message);
            } else if (message.method === '$/cancelRequest') {
                const id = (message.params as { id?: RequestId } | undefined)?.id;

                if (id !== undefined) {
                    this.incoming.get(id)?.abort();
                }
            } else {
                // Every listener hears it before the next message, since a response in the same chunk disposes the progress listener of its request.
                for (const listener of this.notifications.get(message.method) ?? []) {
                    void this.deliver(listener, message.params);
                }
            }
        } else if ('id' in message && message.id !== null) {
            if (message.error) {
                this.settle(message.id, undefined, new LspError(message.error.message, message.error.code, message.error.data));
            } else if ('result' in message) {
                this.settle(message.id, message.result);
            } else {
                this.settle(message.id, undefined, new LspError('Invalid JSON-RPC response', ErrorCodes.InvalidRequest));
            }
        } else {
            throw new LspError('Invalid JSON-RPC response', ErrorCodes.InvalidRequest);
        }
    }

    private async deliver(listener: NotificationHandler, params: unknown): Promise<void> {
        try {
            await listener(params);
        } catch (error) {
            this.reportError(error);
        }
    }

    private async handleRequest(message: RpcRequest): Promise<void> {
        const controller = new AbortController();
        this.incoming.set(message.id, controller);

        try {
            const handler = this.handlers.get(message.method);

            if (!handler) {
                throw new LspError(`Unsupported server request: ${message.method}`, ErrorCodes.MethodNotFound);
            }

            const result = await handler(message.params, controller.signal);

            if (controller.signal.aborted) {
                throw cancelledError();
            }

            await this.send({ jsonrpc: '2.0', id: message.id, result: result ?? null });
        } catch (error) {
            const failure = error instanceof LspError ? error : new LspError(asError(error).message);

            if (!this.closed) {
                await this.send({ jsonrpc: '2.0', id: message.id, error: { code: failure.code, message: failure.message, data: failure.data } });
            }
        } finally {
            this.incoming.delete(message.id);
        }
    }

    private finish(error?: Error): void {
        if (this.closed) {
            return;
        }

        this.closed = true;
        this.failure = error;

        for (const id of [...this.pending.keys()]) {
            this.settle(id, undefined, error ?? new LspError('LSP connection closed'));
        }

        for (const controller of this.incoming.values()) {
            controller.abort();
        }

        this.incoming.clear();

        // A transport that is closed already calls back from inside the constructor, before the subscriptions exist.
        for (const subscription of this.subscriptions ?? []) {
            subscription.dispose();
        }

        for (const listener of this.closes) {
            try {
                listener(error);
            } catch (failure) {
                this.reportError(failure);
            }
        }

        this.handlers.clear();
        this.notifications.clear();
        this.closes.clear();

        if (error) {
            this.reportError(error);
        }
    }
}
