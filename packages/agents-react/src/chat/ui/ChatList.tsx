import { Button, ContextMenu, Icon, IconButton, ListRow, Menu, SectionLabel, useNow } from '@adecore/ui';
import { formatClock, formatDay, formatDayWithYear, formatNumber, useFormatLocale } from '@adecore/ui/format';
import clsx from 'clsx';
import { ChevronDown, ChevronRight, Ellipsis } from 'lucide-react';
import { useEffect, useId, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { chatsByDay, dayNumber, yearOf } from '../logic/chat-days';
import type { ChatState } from '../logic/chat-state';

/* A list that stays open over midnight moves its chats to their new day within this time. */
const TICK_MS = 30_000;

/* What the list reads of a chat. An app hands in its own chats with these fields on them. */
export interface ChatListEntry {
    id: string;
    title: string;
    createdAt: Date | number;

    /* What the chat is doing, from `chatStateOf`. `needs-you` moves an open chat to the top of the list. */
    state?: ChatState;

    archived?: boolean;

    /* A mark of 14 pixels before the title. */
    icon?: ReactNode;

    /* The line under the title, such as the question the agent asked. */
    detail?: ReactNode;
}

export interface ChatListProps<T extends ChatListEntry> {
    chats: readonly T[];

    /* The chat on screen beside the list. */
    currentId?: string | null;

    onOpen(chat: T): void;

    /* The `Menu` items of a chat, behind its button and at the pointer. Without it a row has no menu. */
    menu?: (chat: T) => ReactNode;

    archiveOpen?: boolean;
    onArchiveOpenChange?: (open: boolean) => void;

    /* In place of the sentence that says no chat is open. */
    empty?: ReactNode;

    className?: string;
    ref?: Ref<HTMLElement>;
}

/* Where the focus was in the list, so it can be put back when its row moves. */
interface Held {
    id: string;
    element: Element;
}

/* Every chat with the newest first: the ones that need an answer, then the rest by day, then the archive. */
export function ChatList<T extends ChatListEntry>({
    chats,
    currentId = null,
    onOpen,
    menu,
    archiveOpen,
    onArchiveOpenChange,
    empty,
    className,
    ref
}: ChatListProps<T>) {
    const { t } = useTranslation('agent-chat');
    const today = dayNumber(useNow(TICK_MS));
    const [ownArchiveOpen, setOwnArchiveOpen] = useState(false);
    const list = useRef<HTMLElement>(null);
    const held = useRef<Held | null>(null);

    useImperativeHandle(ref, () => list.current!);

    const sorted = chats.toSorted((left, right) => Number(right.createdAt) - Number(left.createdAt));
    const open = sorted.filter((chat) => !chat.archived);
    const archived = sorted.filter((chat) => chat.archived);
    const waiting = open.filter((chat) => chat.state === 'needs-you');
    const days = chatsByDay(
        open.filter((chat) => chat.state !== 'needs-you'),
        today
    );
    const showsArchive = archiveOpen ?? ownArchiveOpen;

    // A chat that moves to another section gets a new row, and the focus would drop to the page with the old one.
    useEffect(() => {
        const last = held.current;

        if (last === null || last.element.isConnected || document.activeElement !== document.body) {
            return;
        }

        const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-chat-id]') ?? [])];
        held.current = null;
        (rows.find((row) => row.dataset.chatId === last.id) ?? list.current)?.focus({ preventScroll: true });
    });

    const toggleArchive = (): void => {
        setOwnArchiveOpen(!showsArchive);
        onArchiveOpenChange?.(!showsArchive);
    };

    const rowsOf = (listed: readonly T[], { saysWaiting }: { saysWaiting: boolean }): ReactNode => (
        <ul className="flex flex-col gap-0.5">
            {listed.map((chat) => (
                <ChatListRow
                    key={chat.id}
                    chat={chat}
                    today={today}
                    current={chat.id === currentId}
                    saysWaiting={saysWaiting}
                    menu={menu?.(chat)}
                    onOpen={() => onOpen(chat)}
                    onHold={(element) => {
                        held.current = element === null ? null : { id: chat.id, element };
                    }}
                />
            ))}
        </ul>
    );

    return (
        <nav ref={list} tabIndex={-1} aria-label={t('chatList.label')} className={clsx('flex flex-col gap-3 outline-none', className)}>
            {open.length === 0 &&
                (empty === undefined ? (
                    <p className="px-2.5 py-6 text-center text-sm text-text-muted">{t(chats.length === 0 ? 'chatList.none' : 'chatList.noneOpen')}</p>
                ) : (
                    empty
                ))}

            {waiting.length > 0 && (
                <ChatListSection label={<span className="text-status-needs-you">{t('chatList.state.needs-you')}</span>}>
                    {rowsOf(waiting, { saysWaiting: false })}
                </ChatListSection>
            )}

            {days.map(({ day, chats: started }) => (
                <ChatListSection key={day} label={t(`chatList.day.${day}`)}>
                    {rowsOf(started, { saysWaiting: true })}
                </ChatListSection>
            ))}

            {archived.length > 0 && (
                <section aria-label={t('chatList.archive')} className="flex flex-col gap-0.5">
                    <Button size="sm" className="self-start" aria-expanded={showsArchive} onClick={toggleArchive}>
                        <Icon icon={showsArchive ? ChevronDown : ChevronRight} size={12} />
                        {t('chatList.archived', { total: formatNumber(archived.length) })}
                    </Button>

                    {showsArchive && rowsOf(archived, { saysWaiting: true })}
                </section>
            )}
        </nav>
    );
}

function ChatListSection({ label, children }: { label: ReactNode; children: ReactNode }) {
    const id = useId();

    return (
        <section aria-labelledby={id}>
            <SectionLabel render={<h3 />} id={id} className="px-2.5 py-1">
                {label}
            </SectionLabel>
            {children}
        </section>
    );
}

interface ChatListRowProps {
    chat: ChatListEntry;
    today: number;
    current: boolean;

    /* Off under a heading that says it already. */
    saysWaiting: boolean;

    menu: ReactNode;
    onOpen(): void;
    onHold(element: Element | null): void;
}

function ChatListRow({ chat, today, current, saysWaiting, menu, onOpen, onHold }: ChatListRowProps) {
    const { t } = useTranslation('agent-chat');
    const { state = 'finished' } = chat;
    const saysState = state !== 'finished' && (saysWaiting || state !== 'needs-you');

    const button = (
        <ListRow variant="stacked" selected={current} className="w-full" render={<button type="button" data-chat-id={chat.id} onClick={onOpen} />}>
            <span className="flex items-center gap-2 text-sm">
                {chat.icon !== undefined && <span className="flex w-3.5 shrink-0 justify-center text-text-muted">{chat.icon}</span>}
                <span className={clsx('min-w-0 grow truncate', chat.archived ? 'text-text-muted' : 'text-text')}>{chat.title}</span>
                <span className={clsx('shrink-0 text-xs text-text-faint tabular-nums', menu && MAKES_ROOM)}>
                    <StartedAt at={chat.createdAt} today={today} />
                </span>
            </span>

            {(chat.detail || saysState) && (
                <span className={clsx('flex items-center gap-2 text-xs text-text-muted', chat.icon !== undefined && 'pl-[22px]')}>
                    {chat.detail && <span className="min-w-0 grow truncate">{chat.detail}</span>}
                    {saysState && <span className={clsx('shrink-0', STATE_TONE[state])}>{t(`chatList.state.${state}`)}</span>}
                </span>
            )}
        </ListRow>
    );

    return (
        <li onFocus={(event) => onHold(event.target)} onBlur={() => onHold(null)}>
            {menu ? (
                <ContextMenu.Root>
                    <ContextMenu.Trigger render={<div className="group relative" />}>
                        {button}
                        <span className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 group-has-data-popup-open:opacity-100">
                            <Menu.Root>
                                <IconButton size="sm" icon={Ellipsis} label={t('chatList.actions', { title: chat.title })} render={<Menu.Trigger />} />
                                <Menu.Popup align="end">{menu}</Menu.Popup>
                            </Menu.Root>
                        </span>
                    </ContextMenu.Trigger>
                    <ContextMenu.Popup>{menu}</ContextMenu.Popup>
                </ContextMenu.Root>
            ) : (
                button
            )}
        </li>
    );
}

/* The button of the menu takes the place of the time, under the same conditions as it shows. */
const MAKES_ROOM = 'group-hover:opacity-0 group-has-focus-visible:opacity-0 group-has-data-popup-open:opacity-0';

const STATE_TONE: Partial<Record<ChatState, string>> = {
    'needs-you': 'font-medium text-status-needs-you',
    failed: 'text-status-error'
};

/* The time for a chat of today, the date for an older one. */
function StartedAt({ at, today }: { at: Date | number; today: number }) {
    // The formatters read the locale from a module, not from an input, so a compiled render would keep its first words.
    'use no memo';
    useFormatLocale();
    const started = new Date(at);
    const format = dayNumber(started) === today ? formatClock : yearOf(today) === started.getFullYear() ? formatDay : formatDayWithYear;

    return <time dateTime={started.toISOString()}>{format(started)}</time>;
}
