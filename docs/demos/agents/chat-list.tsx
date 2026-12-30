import { ChatList, type ChatListEntry } from '@adecore/agents-react/chat/ui';
import { AgentIcon } from '@adecore/agents-react/providers';
import { Icon, Menu } from '@adecore/ui';
import { Archive, ArchiveRestore, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { NOW } from '../shared/agents-data.ts';
import { DemoChatHost } from '../shared/agents.tsx';

const startedOn = (daysAgo: number, hour: number): Date => {
    const day = new Date(NOW);
    day.setDate(day.getDate() - daysAgo);
    day.setHours(hour, 24, 0, 0);

    return day;
};

const CLAUDE = <AgentIcon kind="claude" />;
const CODEX = <AgentIcon kind="codex" />;

const CHATS: ChatListEntry[] = [
    { id: 'retry', title: 'Retry a failed request', createdAt: startedOn(0, 0), state: 'working', icon: CLAUDE, detail: 'Reads how the station fetches' },
    {
        id: 'sensor',
        title: 'Add a rain sensor',
        createdAt: startedOn(1, 16),
        state: 'needs-you',
        icon: CODEX,
        detail: 'Which unit should the sensor report in?'
    },
    { id: 'readme', title: 'Explain the setup in the readme', createdAt: startedOn(1, 11), icon: CLAUDE, detail: 'The readme now starts with the install.' },
    { id: 'tests', title: 'Make the barometer tests run without a clock', createdAt: startedOn(3, 9), state: 'failed', icon: CLAUDE },
    { id: 'types', title: 'Tighten the types of a reading', createdAt: startedOn(40, 14), icon: CODEX, detail: 'Every reading has a unit.' },
    { id: 'names', title: 'Rename the sensors', createdAt: startedOn(41, 10), archived: true, icon: CLAUDE, detail: 'Renamed in four files.' },
    { id: 'logo', title: 'Draw a logo', createdAt: startedOn(60, 15), archived: true, icon: CODEX }
];

export default function ChatListDemo() {
    const [chats, setChats] = useState(CHATS);
    const [currentId, setCurrentId] = useState('retry');

    const archive = (id: string, archived: boolean): void => setChats((all) => all.map((chat) => (chat.id === id ? { ...chat, archived } : chat)));

    return (
        <DemoChatHost>
            <div className="flex w-full flex-wrap items-start gap-4">
                <div className="w-80 rounded-lg border border-border bg-surface">
                    <ChatList
                        chats={chats}
                        currentId={currentId}
                        onOpen={(chat) => setCurrentId(chat.id)}
                        menu={({ id, archived }) => (
                            <>
                                <Menu.Item onClick={() => archive(id, !archived)}>
                                    <Icon icon={archived ? ArchiveRestore : Archive} size={14} /> {archived ? 'Restore' : 'Archive'}
                                </Menu.Item>
                                <Menu.Separator />
                                <Menu.Item onClick={() => setChats((all) => all.filter((chat) => chat.id !== id))}>
                                    <Icon icon={Trash2} size={14} /> Delete
                                </Menu.Item>
                            </>
                        )}
                        className="p-2"
                    />
                </div>
                <div className="w-80 rounded-lg border border-border bg-surface">
                    <ChatList chats={[]} onOpen={() => {}} className="p-2" />
                </div>
            </div>
        </DemoChatHost>
    );
}
