/*
 * What the DOM tests of the attachments in a person's message share. Named as a test so the package
 * does not ship it; it holds none.
 */

import type { ChatAttachment, ChatUserItem } from '@adecore/agent-contracts';
import { act, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatHostProvider, type ChatHost } from '../../../host/host';
import { ChatScopeContext } from '../../../scope';
import { testScope } from '../../../scope.fixture.test';
import { UserRow } from './MessageRows';

type UseUrl = ChatHost['attachments']['useUrl'];

const scope = testScope('user-row');
let unmount: (() => Promise<void>) | undefined;

export async function unmountRows(): Promise<void> {
    await unmount?.();
    unmount = undefined;
}

export function message(text: string, attachments: ChatAttachment[], id = 'first'): ChatUserItem {
    return { kind: 'user', text, attachments, id, createdAt: 0, turnId: null };
}

/* A test that mounts calls `unmountRows` after itself. */
export async function mountRows(items: ChatUserItem[], useUrl: UseUrl = (_, chatId, id) => ({ url: `blob:${chatId}/${id}`, failure: null })) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);

    unmount = async () => {
        await act(async () => root.unmount());
        container.remove();
    };

    await act(async () => {
        root.render(
            <ChatHostProvider host={{ attachments: { useUrl } }}>
                <ChatScopeContext value={scope}>
                    {items.map((item) => (
                        <UserRow key={item.id} chatId="chat" item={item} />
                    ))}
                </ChatScopeContext>
            </ChatHostProvider>
        );
    });

    return container;
}

/* A host that has no address for an attachment yet: `resolve` holds one entry per subscription, which gives it one. */
export function lateUrl() {
    const resolve: Array<(url: string) => void> = [];

    function useUrl() {
        const [url, setUrl] = useState<string | null>(null);

        useEffect(() => {
            resolve.push(setUrl);
        }, []);

        return { url, failure: null };
    }

    return { resolve, useUrl };
}
