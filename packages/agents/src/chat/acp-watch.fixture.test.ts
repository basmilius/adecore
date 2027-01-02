import type { ChatEvent, ChatInfo, ChatItem } from '@adecore/agent-contracts';
import type { ChatProvider } from '../providers/provider.ts';
import { ProviderRegistry } from '../providers/registry.ts';
import { inProcess, type FakeCli } from '../testing/fake-cli.ts';
import { AttachmentStore } from './attachment-store.ts';
import { ChatCore } from './chat-core.ts';
import { chatWatch } from './chat-session.fixture.test.ts';
import { ChatStore } from './chat-store.ts';

interface AcpWatchOptions {
    home: string;
    provider: ChatProvider;
    agent: FakeCli;
    version: string;
    instructions?: string;
    onEvent?(event: ChatEvent): void;
}

/* A chat core on one provider and a fake agent, with what it shows of its one chat. */
export function watchAcp({ home, provider, agent, version, instructions, onEvent }: AcpWatchOptions) {
    const fake = inProcess(agent);

    const chats = new ChatCore({
        providers: new ProviderRegistry({ detect: async () => ({ installed: true, version }), providers: [provider] }),
        store: new ChatStore(home),
        attachments: new AttachmentStore(home),
        env: { HOME: home },
        spawn: fake.spawn,
        instructions
    });

    const { observe, until } = chatWatch();
    let info: ChatInfo | null = null;
    const items = new Map<string, ChatItem>();

    chats.observe((event) => {
        if (event.event !== 'chat.event') {
            return;
        }

        const chatEvent = event.payload.event;
        onEvent?.(chatEvent);

        if (chatEvent.type === 'info') {
            info = chatEvent.info;
        } else if (chatEvent.type === 'item') {
            items.set(chatEvent.item.id, chatEvent.item);
        }
    });

    observe(chats);

    return { chats, fake, until, info: () => info, items: () => [...items.values()] };
}
