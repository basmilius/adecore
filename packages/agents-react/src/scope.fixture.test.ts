/*
 * The scope a test renders a chat component in. Named as a test so the package does not ship it; it
 * holds none.
 */

import type { ChatClient } from './chat-client';
import type { ChatScope } from './scope';
import type { ChatTransport } from './transport';

/* An open link that answers everything with nothing, for a component that asks its host something as it mounts. */
export const IDLE_TRANSPORT = { status: 'open', request: async () => ({}), on: () => () => {}, subscribeStatus: () => () => {} } as ChatTransport;

/* Without a transport or a chat client of the test's own, a component that reaches for one throws. */
export function testScope(id: string, given: { transport?: ChatTransport; chats?: Partial<ChatClient> } = {}): ChatScope {
    return {
        id,
        keyOf: (chatId) => `${id}/${chatId}`,
        owns: (key) => key.startsWith(`${id}/`),
        transport: given.transport ?? ({} as ChatTransport),
        chats: (given.chats ?? {}) as ChatClient
    };
}
