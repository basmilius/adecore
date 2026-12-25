import { afterEach, expect, test } from 'bun:test';
import type { ChatNoteItem, ProviderAccounts } from '@adecore/agent-contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { ChatThreadInfo } from '../../../chat-sink';
import { ChatHostProvider, type ChatHost } from '../../../host/host';
import { ChatScopeContext, type ChatScope } from '../../../scope';
import { useChats } from '../../../state/chats';
import { useProviderAccountsStore } from '../../../state/provider-accounts';
import { NoteRow } from './MessageRows';

const scope: ChatScope = {
    id: 'note-login',
    keyOf: (chatId) => `note-login/${chatId}`,
    owns: (key) => key.startsWith('note-login/'),
    transport: {} as ChatScope['transport'],
    chats: {} as ChatScope['chats']
};
const info = { chatId: 'chat', provider: 'claude', status: 'idle', activeTurnId: null } as unknown as ChatThreadInfo;
const accounts: ProviderAccounts = {
    accounts: { claude: { kind: 'claude' }, claude_work: { kind: 'claude', label: 'Work' } },
    statuses: [],
    loginCommands: { claude: 'claude auth login' }
};
const note: ChatNoteItem = {
    id: 'note-1',
    kind: 'note',
    createdAt: 0,
    turnId: null,
    level: 'error',
    text: 'The login of Work no longer works. Log in again, then send your message again.',
    signIn: { account: 'claude_work' }
};
let unmount: (() => Promise<void>) | undefined;

afterEach(async () => {
    await unmount?.();
    unmount = undefined;
    useProviderAccountsStore.getState().forget(scope.id);
    useChats.getState().forgetWhere((key) => key.startsWith('note-login/'));
});

async function mount(host: Partial<ChatHost>): Promise<HTMLElement> {
    useChats.getState().reset(scope.keyOf('chat'), info, [note]);
    useProviderAccountsStore.getState().set(scope.id, accounts);
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    unmount = async () => {
        await act(async () => root.unmount());
        container.remove();
    };

    await act(async () =>
        root.render(
            <ChatHostProvider host={host}>
                <ChatScopeContext value={scope}>
                    <NoteRow id={note.id} level={note.level} text={note.text} chatId="chat" signIn={note.signIn} />
                </ChatScopeContext>
            </ChatHostProvider>
        )
    );

    return container;
}

test("a note about a login that no longer works opens the host's login for that account", async () => {
    const opened: unknown[][] = [];

    const row = await mount({
        openLogin: async (...args) => {
            opened.push(args);
        }
    });

    await act(async () => row.querySelector('button')!.click());
    expect(opened).toEqual([['note-login', 'claude', 'claude_work', 'Work']]);
});

test('the button waits while a login cannot start here', async () => {
    const row = await mount({ openLogin: async () => undefined, useLoginBlocked: () => 'Only on the machine itself.' });
    expect(row.querySelector('button')!.disabled).toBe(true);
});

test('a host that opens no login shows the words alone', async () => {
    const row = await mount({});
    expect(row.textContent).toBe(note.text);
    expect(row.querySelector('button')).toBeNull();
});
