import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { ProviderAccountStatus } from '@adecore/agent-contracts';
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
import type { ChatTransport } from '../../transport';
import { LimitDock } from './LimitState';

const SCOPE = 'limit-state-test';
const INFO = { provider: 'claude', activeTurnId: null, limit: { kind: 'usage' } } as unknown as ChatThreadInfo;
const HOST = {};

let root: Root;
let container: HTMLElement;
let asked: string[];

function status(id: string): ProviderAccountStatus {
    return { id, kind: 'claude', state: 'ready', email: null, plan: null, organization: null, home: '', message: null, checkedAt: 1 };
}

function offer(): string | undefined {
    return [...container.querySelectorAll('button')].find((button) => button.textContent?.includes('Work'))?.textContent;
}

beforeEach(() => {
    asked = [];
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    useProviderAccountsStore.getState().set(SCOPE, {
        accounts: { claude: { kind: 'claude' }, claude_work: { kind: 'claude', label: 'Work' } },
        statuses: [status('claude'), status('claude_work')]
    });

    useUsageStore.getState().setLimits(SCOPE, {
        providers: [
            {
                kind: 'claude',
                account: { id: 'claude_work', label: 'Work' },
                plan: 'max',
                checkedAt: 1,
                source: 'probe',
                windows: [{ id: 'session', kind: 'session', label: 'Session', used: 0.1, resetsAt: null, durationMs: null }],
                cost: null,
                unavailable: null
            }
        ]
    });
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useProviderAccountsStore.getState().forget(SCOPE);
    useUsageStore.getState().forget(SCOPE);
});

test('an account is no longer offered on numbers from before a failed read, which are asked for again', async () => {
    // The reads stay under way, so what the test shows is what it put in the store.
    const transport = {
        status: 'open',
        request: (type: string) => {
            asked.push(type);

            return new Promise(() => {});
        },
        on: () => () => {},
        subscribeStatus: () => () => {}
    } as unknown as ChatTransport;

    await act(async () =>
        root.render(
            <UIProvider i18n={i18next}>
                <ChatHostProvider host={HOST}>
                    <ChatScopeContext.Provider value={testScope(SCOPE, { transport })}>
                        <LimitDock chatId="chat" info={INFO} />
                    </ChatScopeContext.Provider>
                </ChatHostProvider>
            </UIProvider>
        )
    );

    expect(offer()).toContain('Work');
    expect(asked).not.toContain('usage.refreshLimits');

    await act(async () => useUsageStore.getState().failLimits(SCOPE));
    expect(offer()).toBeUndefined();
    expect(asked).toContain('usage.refreshLimits');
});
