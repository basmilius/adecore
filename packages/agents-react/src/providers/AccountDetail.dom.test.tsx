import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { ProviderAccount, ProviderAccountMap, ProviderAccounts, ProviderInfo } from '@adecore/agent-contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { accountsOfKind } from '../agents/accounts';
import { ChatHostProvider, type ChatHostLayer } from '../host/host';
import { ChatScopeContext, type ChatScope } from '../scope';
import { useProviderAccounts, useProviderAccountsStore } from '../state/provider-accounts';
import { AccountDetail } from './AccountDetail';
import { InstallPage } from './InstallPage';

const claude = { kind: 'claude', name: 'Claude Code', installed: true, models: [], capabilities: { terminal: true } } as unknown as ProviderInfo;
const WORK: ProviderAccount = { kind: 'claude', label: 'Work', home: '/home/work', color: 'blue' };

const HOST: ChatHostLayer = {
    accents: {
        all: [
            { id: 'blue', color: '#0000ff' },
            { id: 'red', color: '#ff0000' }
        ],
        featured: ['blue', 'red'],
        label: (id) => id,
        current: () => 'blue'
    },
    notify: (notice) => {
        notices.push(notice.title);

        return '';
    }
};

let root: Root;
let container: HTMLElement;
let notices: string[];
/* Every map the host was sent, each with the function that has it answer. */
let saves: { sent: ProviderAccountMap; answer(): Promise<void> }[];

function snapshot(accounts: ProviderAccountMap): ProviderAccounts {
    const status = {
        id: 'claude_work',
        kind: 'claude',
        state: 'ready',
        email: null,
        plan: null,
        organization: null,
        home: '/home/work',
        message: null,
        checkedAt: 1
    };

    return { accounts, statuses: [status as ProviderAccounts['statuses'][number]], secretsAvailable: true };
}

/* What the host tells of the accounts it stored: a secret goes to its keychain and never comes back. */
function redacted(accounts: ProviderAccountMap): ProviderAccountMap {
    return Object.fromEntries(
        Object.entries(accounts).map(([id, account]) => [
            id,
            { ...account, env: account.env?.map((entry) => (entry.sensitive ? { ...entry, value: '', valueRedacted: true } : entry)) }
        ])
    );
}

const scope = {
    id: 'account-detail-dom-test',
    transport: {
        status: 'open',
        request: (_type: string, { accounts }: { accounts: ProviderAccountMap }) => {
            const reply = Promise.withResolvers<ProviderAccounts>();

            saves.push({
                sent: accounts,
                answer: () => act(async () => reply.resolve(snapshot(redacted(accounts))))
            });

            return reply.promise;
        },
        on: () => () => {},
        subscribeStatus: () => () => {}
    }
} as unknown as ChatScope;

function Detail() {
    const accounts = useProviderAccounts((row) => row.accounts);
    const entry = accountsOfKind(accounts, 'claude').find((candidate) => candidate.id === 'claude_work')!;

    return <AccountDetail provider={claude} entry={entry} login={null} canOpenLogin={false} loginBlocked={null} secretsAvailable onRemoved={() => {}} />;
}

async function mount(account: ProviderAccount): Promise<void> {
    useProviderAccountsStore.getState().set(scope.id, snapshot({ claude_work: account }));

    await act(async () =>
        root.render(
            <ChatHostProvider host={HOST}>
                <ChatScopeContext value={scope}>
                    <Detail />
                </ChatScopeContext>
            </ChatHostProvider>
        )
    );
}

function labeled(label: string): HTMLElement {
    return container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
}

function button(text: string): HTMLButtonElement | undefined {
    return [...container.querySelectorAll('button')].find((candidate) => candidate.textContent === text);
}

async function type(label: string, value: string): Promise<void> {
    const field = labeled(label) as HTMLInputElement;

    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    });
}

beforeEach(() => {
    notices = [];
    saves = [];
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useProviderAccountsStore.getState().forget(scope.id);
});

test('a color picked while a new name is on its way keeps that name', async () => {
    await mount(WORK);
    await act(async () => labeled('Name').focus());
    await type('Name', 'Studio');
    await act(async () => labeled('Name').blur());
    await act(async () => labeled('red').click());

    for (let sent = 0; sent < saves.length; sent += 1) {
        await saves[sent]!.answer();
    }

    expect(saves.at(-1)!.sent.claude_work).toMatchObject({ label: 'Studio', color: 'red' });
});

test('a new value for a secret the host already kept leaves the form once it is saved', async () => {
    await mount({ ...WORK, env: [{ name: 'API_TOKEN', value: '', sensitive: true, valueRedacted: true }] });
    await type('Value of API_TOKEN', 'new-secret');
    await act(async () => button('Save')!.click());

    expect(saves[0]!.sent.claude_work!.env).toEqual([{ name: 'API_TOKEN', value: 'new-secret', sensitive: true }]);
    await saves[0]!.answer();

    expect((labeled('Value of API_TOKEN') as HTMLInputElement).value).toBe('');
    expect(button('Save')).toBeUndefined();
});

test('a copy the browser refuses is never confirmed', async () => {
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('Not allowed')) }, configurable: true });

    try {
        await mount(WORK);
        await act(async () => button('Show folder')!.click());
        expect(notices).toEqual([]);

        const missing = { ...claude, installed: false, install: { description: '', commands: { linux: 'install it' } } } as unknown as ProviderInfo;

        await act(async () =>
            root.render(
                <ChatScopeContext value={scope}>
                    <InstallPage provider={missing} signedIn={false} extra={null} />
                </ChatScopeContext>
            )
        );
        await act(async () => button('Copy')!.click());
        expect(button('Copied')).toBeUndefined();
    } finally {
        if (previous === undefined) {
            Reflect.deleteProperty(navigator, 'clipboard');
        } else {
            Object.defineProperty(navigator, 'clipboard', previous);
        }
    }
});
