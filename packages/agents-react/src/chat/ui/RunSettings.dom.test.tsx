import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { ModelInfo, ProviderAccounts, ProviderInfo, UsageLimitsProvider } from '@adecore/agent-contracts';
import { UIProvider } from '@adecore/ui';
import i18next from 'i18next';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatHostProvider } from '../../host/host';
import { ChatScopeContext } from '../../scope';
import { IDLE_TRANSPORT, testScope } from '../../scope.fixture.test';
import { useProviderAccountsStore } from '../../state/provider-accounts';
import { useProvidersStore } from '../../state/providers';
import { useUsageStore } from '../../state/usage';
import { usePlannedAccountChoice } from '../account-choice';
import { RunSettings } from './RunSettings';

const SCOPE = 'run-settings-test';

// The read of the limits stays under way: the idle answer is no snapshot, so it would count as a failed read.
const scope = testScope(SCOPE, { transport: { ...IDLE_TRANSPORT, request: () => new Promise(() => {}) } });

const MODEL = {
    slug: 'model',
    name: 'Model',
    legacy: false,
    isDefault: true,
    options: [
        {
            id: 'contextWindow',
            type: 'select',
            label: 'Context',
            choices: [
                { id: '200k', label: '200K' },
                { id: '1m', label: '1M' }
            ],
            defaultChoice: '200k'
        }
    ]
} as unknown as ModelInfo;

const CLAUDE = { kind: 'claude', name: 'Claude Code', installed: true, models: [MODEL], defaultModel: 'model' } as unknown as ProviderInfo;

const ACCOUNTS: ProviderAccounts = {
    accounts: {
        claude: { kind: 'claude', label: 'Personal' },
        claude_work: { kind: 'claude', label: 'Work', home: '~/.claude-work' }
    },
    statuses: []
};

let root: Root;
let container: HTMLElement;
let picked: Array<string | null>;
let models: string[];

const OLD_CLI = {
    ...CLAUDE,
    version: '2.0.0',
    models: [MODEL, { ...MODEL, slug: 'newer', name: 'Newer', isDefault: false, minCliVersion: '2.1' }]
} as unknown as ProviderInfo;

function Planned({ account, provider = CLAUDE, started = false }: { account?: string; provider?: ProviderInfo; started?: boolean }) {
    const [open, setOpen] = useState(false);
    const choice = usePlannedAccountChoice('claude', account);

    return (
        <RunSettings
            providers={[provider]}
            provider="claude"
            selection={{ model: 'model', options: {} }}
            model={MODEL}
            runtimeMode="supervised"
            open={open}
            onOpenChange={setOpen}
            onModel={(_, slug) => models.push(slug)}
            onOption={() => undefined}
            onMode={() => undefined}
            account={choice === null ? null : { choice, started, onPick: (id) => picked.push(id), onDefault: () => picked.push(null) }}
            kbd={null}
            side="bottom"
        />
    );
}

async function draw(account?: string, provider: ProviderInfo = CLAUDE, started = false): Promise<void> {
    await act(async () =>
        root.render(
            <UIProvider i18n={i18next}>
                <ChatHostProvider host={{}}>
                    <ChatScopeContext.Provider value={scope}>
                        <Planned provider={provider} started={started} {...(account === undefined ? {} : { account })} />
                    </ChatScopeContext.Provider>
                </ChatHostProvider>
            </UIProvider>
        )
    );
}

async function click(element: Element | null | undefined): Promise<void> {
    expect(element).toBeTruthy();
    await act(async () => (element as HTMLElement).click());
}

function pill(): HTMLElement {
    return container.querySelector('[aria-haspopup="menu"]')!;
}

function accountTrigger(): HTMLElement | undefined {
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"][aria-haspopup]')].find((item) => item.textContent?.startsWith('Account'));
}

function accountRow(name: string): HTMLElement | undefined {
    return [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((row) => row.textContent?.startsWith(name));
}

beforeEach(() => {
    picked = [];
    models = [];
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
    useUsageStore.getState().forget(SCOPE);
});

test('without a chat the window size reads as a word, and the menu holds no context meter', async () => {
    await draw();
    expect(pill().textContent).toBe('Model200K·Ask');

    await click(pill());
    expect(document.querySelector('[role="menu"]')?.textContent).not.toContain('Compact');
});

test('work that names no account reads as the default account, and an account picked is named by its id', async () => {
    await draw();
    await click(pill());
    expect(accountTrigger()?.textContent).toBe('AccountDefault account');

    await click(accountTrigger());
    expect(accountRow('Default account')?.getAttribute('aria-checked')).toBe('true');
    expect(accountRow('Personal')?.getAttribute('aria-checked')).toBe('false');
    await click(accountRow('Work'));
    expect(picked).toEqual(['claude_work']);
});

test('the default account can be picked back, also from an account the machine no longer has', async () => {
    await draw('claude_gone');
    await click(pill());
    expect(accountTrigger()?.textContent).toBe('Accountclaude_gone');

    await click(accountTrigger());
    await click(accountRow('Default account'));
    expect(picked).toEqual([null]);
});

test('an account that cannot open the conversation says so in its one tooltip, and still shows its use', async () => {
    const reading = (id: string, used: number): UsageLimitsProvider => ({
        kind: 'claude',
        account: { id, label: id },
        plan: 'max',
        checkedAt: Date.now(),
        source: 'probe',
        windows: [{ id: 'weekly', kind: 'weekly', label: 'Weekly', used, resetsAt: null, durationMs: null }],
        cost: null,
        unavailable: null
    });

    useUsageStore.getState().setLimits(SCOPE, { providers: [reading('claude', 0.4), reading('claude_work', 0.7)] });
    await draw('claude', CLAUDE, true);
    await click(pill());
    await click(accountTrigger());
    expect(accountRow('Work')?.textContent).toBe('Work70%');
    expect(accountRow('Work')?.getAttribute('aria-disabled')).toBe('true');
    expect(accountRow('Personal')?.getAttribute('aria-disabled')).not.toBe('true');

    const tooltips = () => [...document.querySelectorAll('[role="tooltip"]')].map((tooltip) => tooltip.textContent);

    await act(async () => accountRow('Work')!.focus());
    expect(tooltips()).toEqual(['Work cannot open this conversation. Fork the chat to continue on Work.']);

    await act(async () => accountRow('Personal')!.focus());
    expect(tooltips()).toEqual(['Weekly40%-']);

    await click(accountRow('Work'));
    expect(picked).toEqual([]);
});

test('a model the CLI is too old for says what it needs and cannot be picked', async () => {
    await draw(undefined, OLD_CLI);
    await click(pill());
    expect(accountRow('Newer')?.textContent).toContain('Requires Claude Code 2.1 or later');

    await click(accountRow('Newer'));
    expect(models).toEqual([]);
    expect([...document.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toContain('Provider settings');
});

test('the only account of a CLI is no choice', async () => {
    useProviderAccountsStore.getState().set(SCOPE, { accounts: { claude: { kind: 'claude' } }, statuses: [] });
    await draw();
    await click(pill());
    expect(accountTrigger()).toBeUndefined();
});
