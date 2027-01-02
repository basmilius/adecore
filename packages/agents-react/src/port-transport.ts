import { parseServerFrame } from '@adecore/agent-contracts/envelope';
import type { FramePort } from '@adecore/agent-contracts/port';
import { AGENT_EVENT_SCHEMAS, AGENT_REQUEST_SCHEMAS, type AgentEventType, type AgentRequestType } from '@adecore/agent-contracts/protocol';
import { readTolerant, type WireDegradation } from '@adecore/agent-contracts/tolerance';
import i18next from 'i18next';
import { ChatTransportError, type ChatEventMap, type ChatRequestMap, type ChatTransport, type ChatTransportStatus } from './transport';

export interface PortTransport extends ChatTransport {
    /* Lets go of the port: every request still waiting fails with `disconnected`, and the status turns `closed` for good. */
    close(): void;
}

export interface PortTransportOptions {
    /*
     * A reply or event of a newer host that was read by giving something up, with what; for the app to report, since
     * this package keeps no telemetry. It runs for every such frame, so an app that reports keeps its own count.
     */
    onDegraded?(source: { readonly request: AgentRequestType } | { readonly event: AgentEventType }, degraded: readonly WireDegradation[]): void;
}

interface Pending {
    type: AgentRequestType;
    resolve(result: unknown): void;
    reject(error: ChatTransportError): void;
}

function isEventType(event: string): event is AgentEventType {
    return Object.hasOwn(AGENT_EVENT_SCHEMAS, event);
}

/*
 * A chat host at the other end of a port, such as a process that runs the chats beside the window.
 * A port does not drop and come back the way a socket does, so it is open from the first request
 * until `close`. Frames are checked where they arrive, and a frame that does not hold up is dropped
 * with a warning, the way the socket transport of an app drops one.
 */
export function portTransport(port: FramePort, options: PortTransportOptions = {}): PortTransport {
    let status: ChatTransportStatus = 'open';
    let nextId = 1;
    const pending = new Map<string, Pending>();
    const eventHandlers = new Map<AgentEventType, Set<(payload: never) => void>>();
    const statusHandlers = new Set<(status: ChatTransportStatus) => void>();

    const answer = (id: string, frame: { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } }): void => {
        const entry = pending.get(id);

        if (!entry) {
            return;
        }

        pending.delete(id);

        if (!frame.ok) {
            entry.reject(new ChatTransportError(frame.error.code, frame.error.message));

            return;
        }

        const result = readTolerant(AGENT_REQUEST_SCHEMAS[entry.type].result, frame.result);

        if (!result.success) {
            entry.reject(new ChatTransportError('bad-reply', i18next.t('agent-chat:transport.badReply', { type: entry.type })));

            return;
        }

        if (result.degraded.length > 0) {
            options.onDegraded?.({ request: entry.type }, result.degraded);
        }

        entry.resolve(result.data);
    };

    const dispatch = (event: string, payload: unknown): void => {
        if (!isEventType(event)) {
            console.warn('Dropped an unknown event', event);

            return;
        }

        const parsed = readTolerant(AGENT_EVENT_SCHEMAS[event], payload);

        if (!parsed.success) {
            console.warn(`Dropped a malformed ${event} event`);

            return;
        }

        if (parsed.degraded.length > 0) {
            options.onDegraded?.({ event }, parsed.degraded);
        }

        // A copy, so a handler that unsubscribes while it runs does not change the set being walked.
        for (const handler of [...(eventHandlers.get(event) ?? [])]) {
            (handler as (payload: unknown) => void)(parsed.data);
        }
    };

    const stopListening = port.onFrame((raw) => {
        if (status === 'closed') {
            return;
        }

        const parsed = parseServerFrame(raw);

        if (!parsed.ok) {
            console.warn('Dropped a malformed frame', parsed.message);

            return;
        }

        const frame = parsed.value;

        if ('event' in frame) {
            dispatch(frame.event, frame.payload);

            return;
        }

        if (frame.id === null) {
            // An answer without an id is about a frame the host could not read; nothing waits for it.
            console.warn('The chat host refused a frame', frame);

            return;
        }

        answer(frame.id, frame);
    });

    return {
        get status(): ChatTransportStatus {
            return status;
        },
        request<T extends AgentRequestType>(type: T, payload: ChatRequestMap[T]['payload']): Promise<ChatRequestMap[T]['result']> {
            if (status !== 'open') {
                return Promise.reject(new ChatTransportError('not-connected', i18next.t('agent-chat:transport.notConnected')));
            }

            const id = String(nextId++);

            const promise = new Promise<ChatRequestMap[T]['result']>((resolve, reject) => {
                pending.set(id, { type, resolve: resolve as (result: unknown) => void, reject });
            });

            try {
                port.send({ id, type, payload });
            } catch (e) {
                // A payload the port cannot clone throws here, and the caller only listens to the promise.
                pending.delete(id);
                console.warn(`Could not send a ${type} request`, e);

                return Promise.reject(new ChatTransportError('not-sent', i18next.t('agent-chat:transport.notSent', { type })));
            }

            return promise;
        },
        on<E extends AgentEventType>(event: E, handler: (payload: ChatEventMap[E]) => void): () => void {
            const handlers = eventHandlers.get(event) ?? new Set();
            eventHandlers.set(event, handlers);
            handlers.add(handler);

            return () => {
                handlers.delete(handler);
            };
        },
        subscribeStatus(handler: (status: ChatTransportStatus) => void): () => void {
            statusHandlers.add(handler);

            return () => {
                statusHandlers.delete(handler);
            };
        },
        close(): void {
            if (status === 'closed') {
                return;
            }

            status = 'closed';
            stopListening();
            const waiting = [...pending.values()];
            pending.clear();

            for (const entry of waiting) {
                entry.reject(new ChatTransportError('disconnected', i18next.t('agent-chat:transport.closedBeforeAnswer')));
            }

            for (const handler of [...statusHandlers]) {
                handler(status);
            }
        }
    };
}
