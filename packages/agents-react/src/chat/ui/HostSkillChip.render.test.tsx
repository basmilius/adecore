import { afterEach, expect, test } from 'bun:test';
import type { ChatUserItem } from '@adecore/agent-contracts';
import { createPage } from '@adecore/editor/testing';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatThreadInfo, ChatThreadItem } from '../../chat-sink';
import { ChatHostProvider, type ChatHost } from '../../host/host';
import { lendPage } from '../../page-globals.fixture.test';
import { ChatScopeContext } from '../../scope';
import { testScope } from '../../scope.fixture.test';
import { useChats } from '../../state/chats';
import { messageClipboardChips } from './chip-clipboard';
import { UserRow } from './rows/MessageRows';

const scope = testScope('host-skill-chip');

const info = { chatId: 'chat', provider: 'claude', status: 'idle', activeTurnId: null, background: [] } as unknown as ChatThreadInfo;
const mark = { title: 'Host', path: 'M0 0h24v24H0z' };
const item = { id: 'ask', kind: 'user', turnId: 'turn', createdAt: 0, text: 'Use $own-design and $review', skills: ['own-design', 'review'] } as ChatUserItem;

let root: Root | null = null;
let restoreGlobals = (): void => {};

afterEach(async () => {
    const mounted = root;
    root = null;
    await act(async () => mounted?.unmount());
    useChats.getState().forget(scope.keyOf('chat'));
    restoreGlobals();
});

async function chipsOf(host: Partial<ChatHost>): Promise<Element[]> {
    useChats.getState().reset(scope.keyOf('chat'), info, [item as ChatThreadItem]);
    const page = createPage();
    restoreGlobals = lendPage(page);
    const mounted = createRoot(page.host);
    root = mounted;

    await act(async () =>
        mounted.render(
            <ChatHostProvider host={host}>
                <ChatScopeContext.Provider value={scope}>
                    <UserRow chatId="chat" item={item} />
                </ChatScopeContext.Provider>
            </ChatHostProvider>
        )
    );

    return [...page.host.querySelectorAll('[data-chip="skill"]')];
}

test("a host's own skill in a message shows its title under the host's mark, and a copy holds $name", async () => {
    const chips = await chipsOf({ useSkills: () => [{ name: 'own-design', title: 'design', description: '', icon: mark }] });

    expect(chips.map((chip) => [chip.getAttribute('data-chip-value'), chip.querySelector('.select-none')?.textContent ?? chip.textContent])).toEqual([
        ['own-design', 'design'],
        ['review', '$review']
    ]);
    expect(chips[0]?.querySelector('path')?.getAttribute('d')).toBe(mark.path);
    expect(messageClipboardChips(item, item.text, { items: [] })).toMatchObject({ text: item.text, skills: ['own-design', 'review'] });
});

test('without a host that names skills, every skill keeps its name', async () => {
    const chips = await chipsOf({});

    expect(chips.map((chip) => chip.textContent)).toEqual(['$own-design', '$review']);
});
