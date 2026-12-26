import { expect, test } from 'bun:test';
import { createPage } from '@adecore/editor/testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatHostProvider, type ChatActions, type ChatHost } from '../../host/host';
import { lendPage } from '../../page-globals.fixture.test';
import { ChatScopeContext } from '../../scope';
import { testScope } from '../../scope.fixture.test';
import { SentMessageRow } from './rows/MessageRows';

const scope = testScope('limited-messages');

test('a message held by the limit says so, and Deliver now sends the person a prompt that takes it', async () => {
    const sent: [string, string][] = [];

    const host: Partial<ChatHost> = {
        useStreaming: () => 'blocks',
        useReferables: () => ({ items: [], chatsOnly: false }),
        outsideReference: () => null,
        actions: {
            send: async (chatId: string, text: string) => {
                sent.push([chatId, text]);
            }
        } as unknown as ChatActions
    };

    const page = createPage();
    const restoreGlobals = lendPage(page, { SVGElement: page.window.SVGElement });
    const root = createRoot(page.host);

    try {
        await act(async () =>
            root.render(
                <ChatHostProvider host={host}>
                    <ChatScopeContext.Provider value={scope}>
                        <SentMessageRow chatId="chat" id="held" message={{ from: 'lead', title: 'Lead', text: 'Next step', state: 'waiting', limited: true }} />
                        <SentMessageRow chatId="chat" id="queued" message={{ from: 'lead', title: 'Lead', text: 'And this', state: 'waiting' }} />
                    </ChatScopeContext.Provider>
                </ChatHostProvider>
            )
        );

        const text = page.host.textContent ?? '';

        expect(text).toContain('Waiting. Messages may not wake this chat again this hour.');
        expect(text).toContain('Waiting for the next turn');

        const buttons = [...page.host.querySelectorAll<HTMLButtonElement>('button')].filter((button) => button.textContent === 'Deliver now');

        expect(buttons).toHaveLength(1);

        await act(async () => buttons[0]!.click());

        expect(sent).toEqual([['chat', 'Read the waiting messages and act on them.']]);
    } finally {
        await act(async () => root.unmount());
        restoreGlobals();
    }
});
