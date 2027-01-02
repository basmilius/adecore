import i18next from 'i18next';
import { useChatHost, type ChatActions, type ChatHost } from '../host/host';
import { useChatScope, type ChatScope } from '../scope';
import { ChatTransportError, type ChatTransport } from '../transport';

/* Every action as the request a chat host answers, for an app that runs them through nothing of its own. */
function transportActions(transport: ChatTransport): ChatActions {
    return {
        clear: async (chatId, force) => {
            await transport.request('chat.clear', { chatId, ...(force ? { force: true } : {}) });
        },
        stopTurn: async (chatId, subagents) => {
            await transport.request('chat.cancel', { chatId, ...(subagents ? { subagents: true } : {}) });
        },
        unqueue: async (chatId, messageId) => {
            const { message } = await transport.request('chat.unqueue', { chatId, messageId });

            // A host answers without the message once it went out, which is what the composer tells a person.
            if (message === undefined) {
                throw new ChatTransportError('request-not-found', i18next.t('agent-chat:composer.queue.alreadySent'));
            }
        },
        editQueued: async (chatId, messageId, edit) => (await transport.request('chat.editQueued', { chatId, messageId, ...edit })).message,
        moveQueued: async (chatId, messageId, after) => (await transport.request('chat.moveQueued', { chatId, messageId, after })).moved,
        stopQueue: async (chatId, stops) => {
            await transport.request('chat.stopQueue', { chatId, stops });
        },
        sendNow: async (chatId, messageId) => {
            await transport.request('chat.sendNow', { chatId, messageId });
        },
        send: async (chatId, text) => {
            await transport.request('chat.send', { chatId, text });
        },
        compact: async (chatId) => {
            await transport.request('chat.compact', { chatId });
        },
        configure: async (chatId, patch) => {
            await transport.request('chat.configure', { chatId, ...patch });
        },
        continueOn: async (chatId, account) => {
            await transport.request('chat.continueOn', { chatId, account });
        },
        turnDiff: async (chatId, turnId) => (await transport.request('chat.turnDiff', { chatId, turnId })).diff,
        toolOutput: async (chatId, itemId) => (await transport.request('chat.toolOutput', { chatId, itemId })).output,
        stopSubagent: async (chatId, toolUseId) => {
            await transport.request('chat.stopSubagent', { chatId, toolUseId });
        },
        stopTask: async (chatId, taskId) => {
            await transport.request('chat.stopTask', { chatId, taskId });
        },
        backgroundOutput: (chatId, taskId) => transport.request('chat.backgroundOutput', { chatId, taskId }),
        goal: async (chatId, action) => {
            await transport.request('chat.goal', { chatId, action });
        },
        approve: async (chatId, requestId, decision, message) => {
            await transport.request('chat.approve', { chatId, requestId, decision, ...(message === undefined ? {} : { message }) });
        },
        answer: async (chatId, requestId, answers) => {
            await transport.request('chat.answer', { chatId, requestId, answers });
        },
        dismiss: async (chatId, itemId) => {
            await transport.request('chat.dismiss', { chatId, itemId });
        }
    };
}

const byTransport = new WeakMap<ChatTransport, ChatActions>();

/* The app's own actions when its host has them, and the requests of this scope's host of chats otherwise. */
export function actionsOf(scope: ChatScope, host: Pick<ChatHost, 'actions'>): ChatActions {
    const own = host.actions;

    if (own !== null) {
        return own;
    }

    const { transport } = scope;
    let actions = byTransport.get(transport);

    if (actions === undefined) {
        actions = transportActions(transport);
        byTransport.set(transport, actions);
    }

    return actions;
}

export function useChatActions(): ChatActions {
    return actionsOf(useChatScope(), useChatHost());
}
