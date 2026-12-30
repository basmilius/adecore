import { afterEach, beforeEach, describe, expect, jest, setSystemTime, spyOn, test } from 'bun:test';
import { Menu } from '@adecore/ui';
import { act, type ComponentProps, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatList, type ChatListEntry } from './ChatList';

const NOW = new Date('2026-06-10T12:00');

const at = (moment: string): Date => new Date(moment);
const chat = (id: string, createdAt: string, patch: Partial<ChatListEntry> = {}): ChatListEntry => ({
    id,
    title: `Chat ${id}`,
    createdAt: at(createdAt),
    ...patch
});

let root: Root;
let host: HTMLElement;

beforeEach(() => {
    setSystemTime(NOW);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    jest.useRealTimers();
    setSystemTime();
});

async function draw(props: Partial<ComponentProps<typeof ChatList>>): Promise<void> {
    await act(async () => root.render(<ChatList chats={[]} onOpen={() => {}} {...props} />));
}

/* The heading of each section with the titles under it. */
function sections(): [string, string[]][] {
    return [...host.querySelectorAll('section')].map((section) => [
        (section.querySelector('h3') ?? section.querySelector('[aria-expanded]'))!.textContent,
        [...section.querySelectorAll<HTMLElement>('[data-chat-row]')].map((row) => row.dataset.chatRow!)
    ]);
}

const rowOf = (id: string): HTMLElement => host.querySelector<HTMLElement>(`[data-chat-row="${id}"] [data-chat-control="open"]`)!;
const archiveButton = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('button[aria-expanded]:not([aria-haspopup])')!;

describe('ChatList', () => {
    test('puts the chats that wait first and the rest by day, the newest first', async () => {
        await draw({
            chats: [
                chat('old', '2026-05-01T09:00'),
                chat('morning', '2026-06-10T08:00'),
                chat('asks', '2026-06-01T09:00', { state: 'needs-you' }),
                chat('noon', '2026-06-10T11:00', { state: 'working' }),
                chat('monday', '2026-06-08T09:00'),
                chat('night', '2026-06-09T23:59')
            ]
        });

        expect(sections()).toEqual([
            ['Needs you', ['asks']],
            ['Today', ['noon', 'morning']],
            ['Yesterday', ['night']],
            ['This week', ['monday']],
            ['Earlier', ['old']]
        ]);
        expect(rowOf('noon').textContent).toContain('Working');
        expect(rowOf('asks').textContent).not.toContain('Needs you');
    });

    test('moves a chat to yesterday when midnight passes while the list is open', async () => {
        jest.useFakeTimers();
        setSystemTime(at('2026-06-10T23:59:50'));
        await draw({ chats: [chat('late', '2026-06-10T23:00')] });
        expect(sections()).toEqual([['Today', ['late']]]);

        await act(async () => {
            jest.advanceTimersByTime(30_000);
        });
        expect(sections()).toEqual([['Yesterday', ['late']]]);
    });

    test('folds the archive, and says there that a chat waits', async () => {
        await draw({ chats: [chat('open', '2026-06-10T08:00'), chat('put-away', '2026-06-10T09:00', { archived: true, state: 'needs-you' })] });
        expect(sections()).toEqual([
            ['Today', ['open']],
            ['Archived (1)', []]
        ]);

        await act(async () => archiveButton().click());
        expect(sections()[1]).toEqual(['Archived (1)', ['put-away']]);
        expect(rowOf('put-away').textContent).toContain('Needs you');
    });

    test('leaves the archive to an app that holds it', async () => {
        const asked: boolean[] = [];
        await draw({ chats: [chat('put-away', '2026-06-10T09:00', { archived: true })], archiveOpen: true, onArchiveOpenChange: (open) => asked.push(open) });
        await act(async () => archiveButton().click());

        expect(asked).toEqual([false]);
        expect(rowOf('put-away')).not.toBeNull();
    });

    test('says that no chat is open, or what the app says instead', async () => {
        await draw({});
        expect(host.textContent).toBe('No chats yet');

        const archived = [chat('put-away', '2026-06-10T09:00', { archived: true })];
        await draw({ chats: archived });
        expect(host.textContent).toBe('No open chatsArchived (1)');

        await draw({ chats: archived, empty: <p>Start with a question</p> });
        expect(host.textContent).toBe('Start with a questionArchived (1)');
    });

    test('opens a chat, and offers the menu only when the app has one', async () => {
        const opened: string[] = [];
        const chats = [chat('one', '2026-06-10T09:00')];
        const onOpen = ({ id }: ChatListEntry): void => void opened.push(id);
        await draw({ chats, onOpen, currentId: 'one' });
        await act(async () => rowOf('one').click());

        expect(opened).toEqual(['one']);
        expect(rowOf('one').getAttribute('aria-current')).toBe('true');
        expect(host.querySelector('[aria-label="Actions for Chat one"]')).toBeNull();

        await draw({ chats, onOpen, menu: ({ title }) => <Menu.Item>Rename {title}</Menu.Item> });
        await act(async () => host.querySelector<HTMLElement>('[aria-label="Actions for Chat one"]')!.click());
        expect(document.querySelector('[role="menuitem"]')?.textContent).toBe('Rename Chat one');
    });

    test('keeps the focus on a chat that moves to another section', async () => {
        await draw({ chats: [chat('one', '2026-06-10T09:00')] });
        rowOf('one').focus();
        await draw({ chats: [chat('one', '2026-06-10T09:00', { state: 'needs-you' })] });

        expect(document.activeElement).toBe(rowOf('one'));
    });

    test('keeps the focus in the list when a chat goes into the folded archive', async () => {
        await draw({ chats: [chat('one', '2026-06-10T09:00'), chat('two', '2026-06-10T08:00')] });
        rowOf('one').focus();
        await draw({ chats: [chat('one', '2026-06-10T09:00', { archived: true }), chat('two', '2026-06-10T08:00')] });

        expect(document.activeElement).toBe(host.querySelector('nav'));
    });

    test('keeps the focus on the button of the menu, and brings it into view', async () => {
        const menu = (): ReactElement => <Menu.Item>Rename</Menu.Item>;
        const actions = (): HTMLElement => host.querySelector<HTMLElement>('[aria-label="Actions for Chat one"]')!;
        await draw({ chats: [chat('one', '2026-06-10T09:00')], menu });
        await act(async () => actions().focus());
        const focus = spyOn(HTMLElement.prototype, 'focus');

        try {
            await draw({ chats: [chat('one', '2026-06-10T09:00', { state: 'needs-you' })], menu });
            expect(document.activeElement).toBe(actions());
            expect(focus.mock.calls.at(-1)?.[0]?.preventScroll ?? false).toBe(false);
        } finally {
            focus.mockRestore();
        }
    });

    test('leaves the focus alone when it is outside the list', async () => {
        await draw({ chats: [chat('one', '2026-06-10T09:00')] });
        await draw({ chats: [chat('one', '2026-06-10T09:00', { archived: true })] });

        expect(document.activeElement).toBe(document.body);
    });

    test('follows a change of time zone in the day and in the time', async () => {
        const zone = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

        try {
            process.env.TZ = 'Europe/Amsterdam';
            jest.useFakeTimers();
            setSystemTime(new Date('2026-06-10T10:00Z'));
            const chats = [
                { id: 'night', title: 'Night', createdAt: new Date('2026-06-09T22:30Z') },
                { id: 'morning', title: 'Morning', createdAt: new Date('2026-06-10T08:00Z') }
            ];
            await draw({ chats });
            expect(sections()).toEqual([['Today', ['morning', 'night']]]);
            expect(rowOf('morning').querySelector('time')!.textContent).toStartWith('10:00');

            process.env.TZ = 'America/New_York';
            await act(async () => {
                jest.advanceTimersByTime(30_000);
            });
            expect(sections()).toEqual([
                ['Today', ['morning']],
                ['Yesterday', ['night']]
            ]);
            expect(rowOf('morning').querySelector('time')!.textContent).toStartWith('04:00');
            expect(rowOf('night').querySelector('time')!.textContent).toBe('Jun 9');
        } finally {
            process.env.TZ = zone;
        }
    });

    test('draws only the rows that change, and asks for a menu when it opens', async () => {
        jest.useFakeTimers();
        setSystemTime(NOW);
        const drawn: string[] = [];
        const asked: string[] = [];
        const opened: string[] = [];

        const chats = ['one', 'two', 'three'].map((id) => ({
            id,
            createdAt: at('2026-06-10T09:00'),
            get title() {
                drawn.push(id);

                return id;
            }
        }));

        /* An app writes both callbacks in its render, so each draw hands in new ones. */
        const select = (currentId: string, name: string): Promise<void> =>
            draw({
                chats,
                currentId,
                onOpen: ({ id }) => opened.push(`${name} ${id}`),
                menu: ({ id }) => {
                    asked.push(id);

                    return <Menu.Item>{name}</Menu.Item>;
                }
            });

        await select('one', 'first');
        drawn.length = 0;
        await act(async () => {
            jest.advanceTimersByTime(30_000);
        });
        expect(drawn).toEqual([]);

        await select('two', 'second');
        expect([...new Set(drawn)]).toEqual(['one', 'two']);
        expect(asked).toEqual([]);

        await act(async () => rowOf('three').click());
        expect(opened).toEqual(['second three']);

        await act(async () => host.querySelector<HTMLElement>('[aria-label="Actions for three"]')!.click());
        expect([...new Set(asked)]).toEqual(['three']);
        expect(document.querySelector('[role="menuitem"]')?.textContent).toBe('second');

        await select('two', 'third');
        expect(document.querySelector('[role="menuitem"]')?.textContent).toBe('third');
    });
});
