import { Button, ContextMenu, Icon, IconButton, ListRow, Menu, SectionLabel } from '@adecore/ui';
import { formatClock, formatDay, formatDayWithYear, formatNumber, localTimeZone, useFormatLocale } from '@adecore/ui/format';
import clsx from 'clsx';
import { ChevronDown, ChevronRight, Ellipsis } from 'lucide-react';
import { createContext, memo, useContext, useEffect, useId, useImperativeHandle, useRef, useState, type ReactElement, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { chatsByDay, dayNumber, yearOf } from '../logic/chat-days';
import type { ChatState } from '../logic/chat-state';

/* A list that stays open follows midnight and a change of time zone within this time. */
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

    /* The `Menu` items of a chat, behind its button and at the pointer. Every chat has some; without `menu` no row has a menu. */
    menu?: (chat: T) => ReactElement;

    archiveOpen?: boolean;
    onArchiveOpenChange?: (open: boolean) => void;

    /* In place of the sentence that says no chat is open. */
    empty?: ReactNode;

    className?: string;
    ref?: Ref<HTMLElement>;
}

type RowControl = 'open' | 'actions';

/* Where the focus is in the list, so it can be put back when its row moves. */
interface Held {
    id: string;

    /* The button of the row that has the focus, or that a menu gives it back to. */
    control: RowControl;

    /* Null once the focus went elsewhere. */
    element: Element | null;
}

/* The calendar of the person reading. */
interface Calendar {
    /* A `dayNumber`. */
    today: number;

    /* Undefined where the runtime does not say. */
    zone: string | undefined;
}

function readCalendar(): Calendar {
    return { today: dayNumber(Date.now()), zone: localTimeZone() ?? undefined };
}

/* Apart from the clock, so a tick draws nothing until the day or the zone is another one. */
function useCalendar(): Calendar {
    const [calendar, setCalendar] = useState(readCalendar);

    useEffect(() => {
        const timer = window.setInterval(() => {
            const next = readCalendar();
            setCalendar((last) => (last.today === next.today && last.zone === next.zone ? last : next));
        }, TICK_MS);

        return () => window.clearInterval(timer);
    }, []);

    return calendar;
}

/* What the app hands in for every row. As methods, so a list of its own chats fits a row that knows only an entry. */
interface RowHandlers {
    onOpen(chat: ChatListEntry): void;
    menu?(chat: ChatListEntry): ReactElement;
}

/* An app writes `menu` in its render, so it is new each time. Only an open menu reads it here, and the rows stay as they are. */
const MenuContext = createContext<RowHandlers['menu']>(undefined);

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
    const calendar = useCalendar();
    const [ownArchiveOpen, setOwnArchiveOpen] = useState(false);
    const list = useRef<HTMLElement>(null);
    const held = useRef<Held | null>(null);
    const handlers = useRef<RowHandlers>({ onOpen });

    useImperativeHandle(ref, () => list.current!);

    const sorted = chats.toSorted((left, right) => Number(right.createdAt) - Number(left.createdAt));
    const open = sorted.filter((chat) => !chat.archived);
    const archived = sorted.filter((chat) => chat.archived);
    const waiting = open.filter((chat) => chat.state === 'needs-you');
    const days = chatsByDay(
        open.filter((chat) => chat.state !== 'needs-you'),
        calendar
    );
    const showsArchive = archiveOpen ?? ownArchiveOpen;

    useEffect(() => {
        handlers.current = { onOpen };
    }, [onOpen]);

    // A chat that moves to another section gets a new row, and the focus would drop to the page with the old one.
    useEffect(() => {
        const last = held.current;

        if (last === null || last.element === null || last.element.isConnected || document.activeElement !== document.body) {
            return;
        }

        const row = [...(list.current?.querySelectorAll<HTMLElement>('[data-chat-row]') ?? [])].find((item) => item.dataset.chatRow === last.id);
        const control = row?.querySelector<HTMLElement>(`[data-chat-control="${last.control}"]`) ?? row?.querySelector<HTMLElement>('[data-chat-control]');
        held.current = null;

        if (control) {
            control.focus();
        } else {
            list.current?.focus({ preventScroll: true });
        }
    });

    const openChat = (chat: ChatListEntry): void => handlers.current.onOpen(chat);

    const hold = (id: string, element: Element | null): void => {
        const last = held.current?.id === id ? held.current : null;
        const control = element?.closest<HTMLElement>('[data-chat-control]')?.dataset.chatControl as RowControl | undefined;

        held.current = { id, element, control: control ?? last?.control ?? 'open' };
    };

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
                    calendar={calendar}
                    current={chat.id === currentId}
                    saysWaiting={saysWaiting}
                    hasMenu={menu !== undefined}
                    onOpen={openChat}
                    onHold={hold}
                />
            ))}
        </ul>
    );

    return (
        <MenuContext value={menu}>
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
        </MenuContext>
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
    calendar: Calendar;
    current: boolean;

    /* Off under a heading that says it already. */
    saysWaiting: boolean;

    hasMenu: boolean;
    onOpen(chat: ChatListEntry): void;
    onHold(id: string, element: Element | null): void;
}

const ChatListRow = memo(function ChatListRow({ chat, calendar, current, saysWaiting, hasMenu, onOpen, onHold }: ChatListRowProps) {
    const { t } = useTranslation('agent-chat');
    const { state = 'finished' } = chat;
    const saysState = state !== 'finished' && (saysWaiting || state !== 'needs-you');

    const button = (
        <ListRow
            variant="stacked"
            selected={current}
            className="w-full"
            render={<button type="button" data-chat-control="open" onClick={() => onOpen(chat)} />}
        >
            <span className="flex items-center gap-2 text-sm">
                {chat.icon !== undefined && <span className="flex w-3.5 shrink-0 justify-center text-text-muted">{chat.icon}</span>}
                <span className={clsx('min-w-0 grow truncate', chat.archived ? 'text-text-muted' : 'text-text')}>{chat.title}</span>
                <span className={clsx('shrink-0 text-xs text-text-faint tabular-nums', hasMenu && MAKES_ROOM)}>
                    <StartedAt at={chat.createdAt} calendar={calendar} />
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
        <li data-chat-row={chat.id} onFocus={(event) => onHold(chat.id, event.target)} onBlur={() => onHold(chat.id, null)}>
            {hasMenu ? (
                <ContextMenu.Root>
                    <ContextMenu.Trigger render={<div className="group relative" />}>
                        {button}
                        <span className="absolute top-1 right-1 opacity-0 group-hover:opacity-100 group-has-focus-visible:opacity-100 group-has-data-popup-open:opacity-100">
                            <Menu.Root>
                                <IconButton
                                    size="sm"
                                    icon={Ellipsis}
                                    label={t('chatList.actions', { title: chat.title })}
                                    data-chat-control="actions"
                                    render={<Menu.Trigger />}
                                />
                                <Menu.Popup align="end">
                                    <ChatMenuItems chat={chat} />
                                </Menu.Popup>
                            </Menu.Root>
                        </span>
                    </ContextMenu.Trigger>
                    <ContextMenu.Popup>
                        <ChatMenuItems chat={chat} />
                    </ContextMenu.Popup>
                </ContextMenu.Root>
            ) : (
                button
            )}
        </li>
    );
});

/* Mounted while its menu is open, so a closed one never asks the app for its items. */
function ChatMenuItems({ chat }: { chat: ChatListEntry }) {
    return useContext(MenuContext)?.(chat);
}

/* The button of the menu takes the place of the time, under the same conditions as it shows. */
const MAKES_ROOM = 'group-hover:opacity-0 group-has-focus-visible:opacity-0 group-has-data-popup-open:opacity-0';

const STATE_TONE: Partial<Record<ChatState, string>> = {
    'needs-you': 'font-medium text-status-needs-you',
    failed: 'text-status-error'
};

/* The time for a chat of today, the date for an older one. */
function StartedAt({ at, calendar: { today, zone } }: { at: Date | number; calendar: Calendar }) {
    // The formatters read the locale from a module, not from an input, so a compiled render would keep its first words.
    'use no memo';
    useFormatLocale();
    const started = new Date(at);
    const format = dayNumber(started) === today ? formatClock : yearOf(today) === started.getFullYear() ? formatDay : formatDayWithYear;

    return <time dateTime={started.toISOString()}>{format(started, zone)}</time>;
}
