/*
 * The link of a test that plays the host itself. Named as a test so the package does not ship it; it
 * holds none.
 */
import type { AgentEventType, AgentRequestType } from '@adecore/agent-contracts';
import type { ChatEventMap, ChatRequestMap, ChatTransport, ChatTransportStatus } from './transport';

/* Tells whoever listens what the test emits, and leaves the answers to the class that extends it. */
export abstract class FakeLink implements ChatTransport {
    status: ChatTransportStatus = 'open';
    private readonly statusHandlers = new Set<(status: ChatTransportStatus) => void>();
    private readonly eventHandlers = new Map<string, Set<(payload: unknown) => void>>();

    abstract request<T extends AgentRequestType>(type: T, payload: ChatRequestMap[T]['payload']): Promise<ChatRequestMap[T]['result']>;

    on<E extends AgentEventType>(event: E, handler: (payload: ChatEventMap[E]) => void): () => void {
        const handlers = this.eventHandlers.get(event) ?? new Set();
        handlers.add(handler as (payload: unknown) => void);
        this.eventHandlers.set(event, handlers);

        return () => handlers.delete(handler as (payload: unknown) => void);
    }

    subscribeStatus(handler: (status: ChatTransportStatus) => void): () => void {
        this.statusHandlers.add(handler);

        return () => this.statusHandlers.delete(handler);
    }

    emit<E extends AgentEventType>(event: E, payload: ChatEventMap[E]): void {
        for (const handler of this.eventHandlers.get(event) ?? []) {
            handler(payload);
        }
    }

    setStatus(status: ChatTransportStatus): void {
        this.status = status;

        for (const handler of this.statusHandlers) {
            handler(status);
        }
    }
}
