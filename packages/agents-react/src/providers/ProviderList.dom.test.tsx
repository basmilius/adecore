import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { ProviderAccounts, ProviderInfo } from '@adecore/agent-contracts';
import { UIProvider } from '@adecore/ui';
import i18next from 'i18next';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { rememberChatAccount } from '../chat/preferences';
import { ChatHostProvider } from '../host/host';
import { ChatScopeContext, type ChatScope } from '../scope';
import { useProviderAccountsStore } from '../state/provider-accounts';
import { useProvidersStore } from '../state/providers';
import { ProvidersPane } from './ProvidersPane';

const SCOPE = 'providers-pane-test';
const ROW_HEIGHT = 20;

const CLAUDE = {
    kind: 'claude',
    name: 'Claude Code',
    installed: true,
    version: '2.1.0',
    models: [],
    capabilities: { terminal: true }
} as unknown as ProviderInfo;

const ACCOUNTS: ProviderAccounts = {
    accounts: {
        claude: { kind: 'claude', label: 'Shared' },
        claude_home: { kind: 'claude', label: 'Home' },
        claude_work: { kind: 'claude', label: 'Work' }
    },
    statuses: []
};

let root: Root;
let container: HTMLElement;
let requests: { type: string; payload: unknown }[];
let refuses: boolean;
let canReorder: boolean;

const host = { useCanReorderAccounts: () => canReorder };

const scope = {
    id: SCOPE,
    keyOf: (chatId: string) => `${SCOPE}/${chatId}`,
    owns: (key: string) => key.startsWith(`${SCOPE}/`),
    transport: {
        status: 'open',
        request: async (type: string, payload: unknown) => {
            requests.push({ type, payload });

            if (refuses) {
                throw new Error('The disk is full');
            }

            return useProviderAccountsStore.getState().byScope[SCOPE]?.accounts;
        },
        on: () => () => {},
        subscribeStatus: () => () => {}
    }
} as unknown as ChatScope;

function rows(): HTMLElement[] {
    const list = container.querySelector('section[aria-label="Ready"]')!;

    // The first row is the provider's own.
    return [...list.querySelectorAll('button:not([aria-label])')].slice(1).map((button) => button.parentElement!);
}

function names(): string[] {
    return rows().map((row) => ['Shared', 'Home', 'Work'].find((name) => row.textContent?.includes(name)) ?? '');
}

function pointer(type: string, clientY: number): Event {
    return Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        button: 0,
        buttons: 1,
        ctrlKey: false,
        pointerId: 1,
        clientX: 10,
        clientY
    });
}

async function render(reorders: boolean): Promise<void> {
    canReorder = reorders;

    await act(async () =>
        root.render(
            <UIProvider i18n={i18next}>
                <ChatHostProvider host={host}>
                    <ChatScopeContext.Provider value={scope}>
                        <ProvidersPane />
                    </ChatScopeContext.Provider>
                </ChatHostProvider>
            </UIProvider>
        )
    );
}

/* Holds the row at `from` over the upper half of the one at `to`, each row 20px high from y 0. Answers the release. */
async function hold(from: number, to: number): Promise<() => Promise<void>> {
    const all = rows();

    all.forEach((row, index) => {
        row.getBoundingClientRect = () => ({ top: index * ROW_HEIGHT, bottom: (index + 1) * ROW_HEIGHT, left: 0, right: 100 }) as DOMRect;
        row.setPointerCapture = () => {};
    });

    const target = all[from]!.querySelector('button')!;
    const landing = to * ROW_HEIGHT + 2;

    await act(async () => void target.dispatchEvent(pointer('pointerdown', from * ROW_HEIGHT + 10)));
    await act(async () => void target.dispatchEvent(pointer('pointermove', landing)));

    return () => act(async () => void target.dispatchEvent(pointer('pointerup', landing)));
}

async function drag(from: number, to: number): Promise<void> {
    const release = await hold(from, to);

    await release();
}

beforeEach(() => {
    requests = [];
    refuses = false;
    useProvidersStore.getState().setProviders(SCOPE, [CLAUDE]);
    useProviderAccountsStore.getState().set(SCOPE, ACCOUNTS);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useProvidersStore.getState().forget(SCOPE);
    useProviderAccountsStore.getState().forget(SCOPE);
});

test('an account dragged in the list takes its new place there and on the machine', async () => {
    await render(true);
    expect(names()).toEqual(['Shared', 'Home', 'Work']);

    await drag(2, 0);

    expect(requests).toEqual([{ type: 'accounts.reorder', payload: { kind: 'claude', ids: ['claude_work', 'claude', 'claude_home'] } }]);
    expect(names()).toEqual(['Work', 'Shared', 'Home']);
});

test('Alt+Down moves the focused account, and a click still opens it', async () => {
    await render(true);
    const first = rows()[0]!.querySelector('button')!;

    await act(async () => void first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true })));
    expect(names()).toEqual(['Home', 'Shared', 'Work']);

    await act(async () => rows()[2]!.querySelector('button')!.click());
    expect(rows()[2]!.querySelector('button')!.getAttribute('aria-current')).toBe('true');
    expect(requests).toHaveLength(1);
});

test('a refused order goes back to the one the machine has', async () => {
    refuses = true;
    await render(true);
    await drag(2, 0);
    expect(requests).toHaveLength(1);
    expect(names()).toEqual(['Shared', 'Home', 'Work']);
});

test('a drag ends once the machine stops keeping an order, and the next one works', async () => {
    await render(true);
    await hold(2, 0);
    expect(rows()[2]!.className).toContain('opacity-50');

    await render(false);
    await render(true);
    expect(rows()[2]!.className).not.toContain('opacity-50');
    expect(container.querySelector('[data-reorder-line]')).toBeNull();
    expect(requests).toEqual([]);

    await drag(2, 0);
    expect(names()).toEqual(['Work', 'Shared', 'Home']);
});

/* The accounts tagged as the default, in the list and in the detail beside it. */
function defaults(): string[] {
    const tags = [...container.querySelectorAll('button span')].filter((tag) => tag.children.length === 0 && tag.textContent === 'Default');

    return tags.map((tag) => ['Shared', 'Home', 'Work'].find((name) => tag.closest('button')!.textContent?.includes(name)) ?? '');
}

test('Default stands on the account a new chat starts on, also while the machine keeps no order', async () => {
    rememberChatAccount(SCOPE, 'claude', 'claude_work');

    try {
        await render(false);
        expect(defaults()).toEqual(['Work', 'Work']);

        await render(true);
        expect(defaults()).toEqual(['Shared', 'Shared']);
    } finally {
        await act(async () => rememberChatAccount(SCOPE, 'claude', 'claude'));
    }
});

test('nothing drags while the machine keeps no order', async () => {
    await render(false);
    await drag(2, 0);
    expect(requests).toEqual([]);
    expect(names()).toEqual(['Shared', 'Home', 'Work']);
    expect(rows()[0]!.querySelector('button')!.hasAttribute('aria-keyshortcuts')).toBe(false);
});
