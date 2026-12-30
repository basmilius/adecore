import { afterEach, beforeEach, expect, jest, setSystemTime, test } from 'bun:test';
import type { ProviderAccountStatus, UsageLimitsProvider, UsageLimitsSnapshot } from '@adecore/agent-contracts';
import { UIProvider } from '@adecore/ui';
import i18next from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatThreadInfo } from '../../chat-sink';
import { ChatHostProvider } from '../../host/host';
import { ChatScopeContext } from '../../scope';
import { testScope } from '../../scope.fixture.test';
import { useProviderAccountsStore } from '../../state/provider-accounts';
import { useUsageStore } from '../../state/usage';
import { ChatTransportError, type ChatTransport, type ChatTransportStatus } from '../../transport';
import { LimitDock } from './LimitState';

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const INFO = { provider: 'claude', activeTurnId: null, limit: { kind: 'usage' } } as unknown as ChatThreadInfo;
const HOST = {};

const WORK: UsageLimitsProvider = {
    kind: 'claude',
    account: { id: 'claude_work', label: 'Work' },
    plan: 'max',
    checkedAt: NOW,
    source: 'probe',
    windows: [{ id: 'session', kind: 'session', label: 'Session', used: 0.1, resetsAt: null, durationMs: null }],
    cost: null,
    unavailable: null
};

const UNREAD: UsageLimitsProvider = { ...WORK, checkedAt: 0, windows: [] };

let root: Root;
let container: HTMLElement;
let scopeId: string;
let scopes = 0;
let link: ChatTransportStatus;
let listeners: Set<(status: ChatTransportStatus) => void>;

/* One per `usage.refreshLimits` the host was asked, in order. */
let refreshes: ReturnType<typeof Promise.withResolvers<UsageLimitsSnapshot>>[];

function status(id: string): ProviderAccountStatus {
    return { id, kind: 'claude', state: 'ready', email: null, plan: null, organization: null, home: '', message: null, checkedAt: 1 };
}

function offer(): string | undefined {
    return [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Work'))?.textContent;
}

/* Null for `entry` is a host whose limits are not known yet, and `first` its answer when it is asked for them. */
async function draw(entry: UsageLimitsProvider | null, { chats = 1, first }: { chats?: number; first?: Promise<UsageLimitsSnapshot> } = {}): Promise<void> {
    if (entry !== null) {
        useUsageStore.getState().setLimits(scopeId, { providers: [entry] });
    }

    const transport = {
        get status() {
            return link;
        },
        request: (type: string) => {
            const answer = Promise.withResolvers<UsageLimitsSnapshot>();

            if (type === 'usage.refreshLimits') {
                refreshes.push(answer);
            }

            return type === 'usage.limits' && first !== undefined ? first : answer.promise;
        },
        on: () => () => {},
        subscribeStatus: (handler: (status: ChatTransportStatus) => void) => {
            listeners.add(handler);

            return () => listeners.delete(handler);
        }
    } as unknown as ChatTransport;

    await act(async () =>
        root.render(
            <UIProvider i18n={i18next}>
                <ChatHostProvider host={HOST}>
                    <ChatScopeContext.Provider value={testScope(scopeId, { transport })}>
                        {Array.from({ length: chats }, (_, i) => (
                            <LimitDock key={i} chatId={`chat-${i}`} info={INFO} />
                        ))}
                    </ChatScopeContext.Provider>
                </ChatHostProvider>
            </UIProvider>
        )
    );
}

/* The chat goes off screen and the app drops what it knew of the host. */
async function forgetHost(): Promise<void> {
    await act(async () => root.render(null));
    useUsageStore.getState().forget(scopeId);
}

async function setLink(next: ChatTransportStatus): Promise<void> {
    await act(async () => {
        link = next;
        listeners.forEach((listener) => listener(next));
    });
}

async function pass(ms: number): Promise<void> {
    await act(async () => jest.advanceTimersByTime(ms));
}

beforeEach(() => {
    jest.useFakeTimers();
    setSystemTime(NOW);
    // The time of the last read is kept per host beyond a test, so each test is a host of its own.
    scopeId = `limit-state-test-${scopes++}`;
    link = 'open';
    listeners = new Set();
    refreshes = [];
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    useProviderAccountsStore.getState().set(scopeId, {
        accounts: { claude: { kind: 'claude' }, claude_work: { kind: 'claude', label: 'Work' } },
        statuses: [status('claude'), status('claude_work')]
    });
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useProviderAccountsStore.getState().forget(scopeId);
    useUsageStore.getState().forget(scopeId);
    setSystemTime();
    jest.useRealTimers();
});

test('an account is no longer offered on numbers from before a failed read, which are asked for again', async () => {
    await draw(WORK);
    expect(offer()).toContain('Work');
    expect(refreshes).toHaveLength(0);

    await act(async () => useUsageStore.getState().failLimits(scopeId));
    expect(offer()).toBeUndefined();
    expect(refreshes).toHaveLength(1);
});

test('the button says how old the numbers of the account are once they are ten minutes old', async () => {
    await draw({ ...WORK, checkedAt: NOW - 10 * MINUTE });
    const button = container.querySelector('button[aria-label^="Continue on"]')!;
    expect(button.textContent).toBe('Continue onWork10m ago');
    expect(button.getAttribute('aria-label')).toBe('Continue on Work, 10m ago');

    await act(async () => useUsageStore.getState().setLimits(scopeId, { providers: [WORK] }));
    expect(button.textContent).toBe('Continue onWork');
    expect(button.getAttribute('aria-label')).toBe('Continue on Work');
});

test('with several accounts the button gives the age of the one it names, with the menu closed', async () => {
    useProviderAccountsStore.getState().set(scopeId, {
        accounts: { claude: { kind: 'claude' }, claude_work: { kind: 'claude', label: 'Work' }, claude_home: { kind: 'claude', label: 'Home' } },
        statuses: [status('claude'), status('claude_work'), status('claude_home')]
    });
    const home = { ...WORK, account: { id: 'claude_home', label: 'Home' }, windows: [{ ...WORK.windows[0]!, used: 0.5 }] };
    await draw(null);

    await act(async () => useUsageStore.getState().setLimits(scopeId, { providers: [{ ...WORK, checkedAt: NOW - 48 * 60 * MINUTE }, home] }));
    expect(offer()).toBe('Continue onWork2d ago');

    await act(async () => useUsageStore.getState().setLimits(scopeId, { providers: [WORK, { ...home, checkedAt: NOW - 48 * 60 * MINUTE }] }));
    expect(offer()).toBe('Continue onWork');
});

test('a read asked for while the link is down waits until it opens', async () => {
    link = 'closed';
    await draw(UNREAD);
    expect(refreshes).toHaveLength(0);

    await setLink('open');
    expect(refreshes).toHaveLength(1);

    await act(async () => refreshes[0]!.resolve({ providers: [WORK] }));
    expect(offer()).toContain('Work');
});

test('a read a dropped link cut off counts, also when the link keeps going', async () => {
    await draw(UNREAD);

    for (let minute = 0; minute < 60; minute++) {
        await setLink('closed');
        await act(async () => refreshes.at(-1)!.reject(new ChatTransportError('disconnected', 'The link is gone')));
        await setLink('open');

        if (minute < 5) {
            expect(refreshes).toHaveLength(1);
        }

        await pass(MINUTE);
    }

    expect(refreshes).toHaveLength(3);
});

test('the chats of a host share its reads, also after they were off screen', async () => {
    await draw(UNREAD, { chats: 2 });

    for (let minute = 0; minute < 25; minute++) {
        await act(async () => refreshes.at(-1)!.reject(new Error('No answer')));
        await pass(MINUTE);
    }

    expect(refreshes).toHaveLength(3);

    await act(async () => root.render(null));
    await draw(UNREAD);
    await pass(10 * MINUTE);
    expect(refreshes).toHaveLength(3);
});

test('a chat that comes back on screen waits for the read that is still under way', async () => {
    await draw(UNREAD);
    await act(async () => root.render(null));
    await pass(10 * MINUTE);
    // The store still has what the host said before, so nothing newer comes in with the chat.
    await draw(null);
    expect(refreshes).toHaveLength(1);

    await act(async () => refreshes[0]!.resolve({ providers: [WORK] }));
    expect(offer()).toContain('Work');
});

test('a chat that comes on screen an hour after the last read gets reads of its own', async () => {
    await draw(UNREAD);

    for (let minute = 0; minute < 15; minute++) {
        await act(async () => refreshes.at(-1)!.reject(new Error('No answer')));
        await pass(MINUTE);
    }

    await act(async () => root.render(null));
    await pass(60 * MINUTE);
    await draw(UNREAD);
    expect(refreshes).toHaveLength(4);
});

test('a host that was forgotten and opened again gets reads of its own', async () => {
    await draw(UNREAD);

    for (let minute = 0; minute < 15; minute++) {
        await act(async () => refreshes.at(-1)!.reject(new Error('No answer')));
        await pass(MINUTE);
    }

    expect(refreshes).toHaveLength(3);

    await forgetHost();
    await draw(UNREAD);
    expect(refreshes).toHaveLength(4);
});

test('a read from before a host was forgotten neither holds up the next one nor fills its limits', async () => {
    await draw(UNREAD);
    await forgetHost();
    await draw(UNREAD);
    expect(refreshes).toHaveLength(2);

    await act(async () => refreshes[0]!.resolve({ providers: [WORK] }));
    expect(offer()).toBeUndefined();
    await pass(10 * MINUTE);
    expect(refreshes).toHaveLength(2);

    await act(async () => refreshes[1]!.resolve({ providers: [WORK] }));
    expect(offer()).toContain('Work');
});

test('a host that never answered with its limits is asked to read them again', async () => {
    await draw(null, { first: Promise.reject(new Error('No answer')) });
    expect(refreshes).toHaveLength(1);

    await act(async () => refreshes[0]!.resolve({ providers: [WORK] }));
    expect(offer()).toContain('Work');
});

test('a read that takes longer than five minutes is not followed by another at once', async () => {
    await draw(UNREAD);
    await pass(6 * MINUTE);
    await act(async () => refreshes[0]!.resolve({ providers: [WORK] }));
    expect(offer()).toContain('Work');
    expect(refreshes).toHaveLength(1);
});

test('a failed read is tried again after five minutes, three times in all', async () => {
    await draw(UNREAD);

    for (const count of [1, 2, 3]) {
        expect(refreshes).toHaveLength(count);

        // A refused request and an answer in which the account could not be read are both a failure.
        await act(async () =>
            count === 2
                ? refreshes[1]!.resolve({ providers: [{ ...UNREAD, checkedAt: NOW, unavailable: { reason: 'failed', message: null } }] })
                : refreshes[count - 1]!.reject(new Error('No answer'))
        );
        await pass(5 * MINUTE - 1);
        expect(refreshes).toHaveLength(count);
        await pass(1);
    }

    await pass(60 * MINUTE);
    expect(refreshes).toHaveLength(3);
});

test('nothing is read again once the chat is off screen', async () => {
    await draw(UNREAD);
    await act(async () => refreshes[0]!.reject(new Error('No answer')));
    await act(async () => root.render(null));
    await pass(10 * MINUTE);
    expect(refreshes).toHaveLength(1);
});
