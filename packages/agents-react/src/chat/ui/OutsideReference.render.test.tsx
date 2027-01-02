import { expect, test } from 'bun:test';
import { createPage } from '@adecore/editor/testing';
import { Plug } from 'lucide-react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatHostProvider, type ChatHost } from '../../host/host';
import { lendPage } from '../../page-globals.fixture.test';
import { ChatScopeContext } from '../../scope';
import { testScope } from '../../scope.fixture.test';
import { SentMessageRow } from './rows/MessageRows';

const scope = testScope('outside-references');

test('a sender the host knows from outside wears its mark and name, and opens what the host opens', async () => {
    const opened: string[] = [];

    const host: Partial<ChatHost> = {
        useStreaming: () => 'blocks',
        useReferables: () => ({ items: [], chatsOnly: false }),
        outsideReference: (scopeId, id) =>
            id === 'outside-client'
                ? {
                      icon: Plug,
                      open: () => {
                          opened.push(`${scopeId}/${id}`);
                      }
                  }
                : null
    };

    const page = createPage();
    const restoreGlobals = lendPage(page, { SVGElement: page.window.SVGElement });
    const root = createRoot(page.host);

    try {
        await act(async () =>
            root.render(
                <ChatHostProvider host={host}>
                    <ChatScopeContext.Provider value={scope}>
                        <SentMessageRow chatId="chat" id="from-outside" message={{ from: 'outside-client', title: 'Hosted bot', text: 'Hello' }} />
                        <SentMessageRow chatId="chat" id="from-gone" message={{ from: 'gone-node', title: 'Old node', text: 'Bye' }} />
                    </ChatScopeContext.Provider>
                </ChatHostProvider>
            )
        );

        const heads = [...page.host.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]')];
        expect(heads.map((head) => head.textContent)).toEqual(['Hosted botHello', 'Old nodeBye']);
        expect(heads[0]?.querySelector('.lucide-plug')).not.toBeNull();
        await act(async () => heads.forEach((head) => head.click()));

        const chips = [...page.host.querySelectorAll<HTMLElement>('[data-chip]')];

        expect(chips.map((chip) => [chip.textContent, chip.getAttribute('role')])).toEqual([
            ['Hosted bot', 'button'],
            ['Old node', null]
        ]);
        expect(chips[0]?.querySelector('svg')?.getAttribute('class')).toContain('lucide-plug');

        await act(async () => chips[0]?.click());

        expect(opened).toEqual(['outside-references/outside-client']);
    } finally {
        await act(async () => root.unmount());
        restoreGlobals();
    }
});
