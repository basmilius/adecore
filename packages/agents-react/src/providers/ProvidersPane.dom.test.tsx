import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { ProviderInfo } from '@adecore/agent-contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatScopeContext, type ChatScope } from '../scope';
import { useProviderAccountsStore } from '../state/provider-accounts';
import { useProvidersStore } from '../state/providers';
import { ProvidersPane } from './ProvidersPane';

const claude = { kind: 'claude', name: 'Claude Code', installed: true, models: [], capabilities: { terminal: true } } as unknown as ProviderInfo;
const codex = { ...claude, kind: 'codex', name: 'Codex' } as ProviderInfo;

const scope = {
    id: 'providers-pane-test',
    transport: { status: 'open', request: async () => ({}), on: () => () => {}, subscribeStatus: () => () => {} }
} as unknown as ChatScope;

let root: Root;
let container: HTMLElement;

const report = (providers: ProviderInfo[]): Promise<void> => act(async () => useProvidersStore.getState().setProviders(scope.id, providers));

function press(name: string): Promise<void> {
    const found = [...container.querySelectorAll('button')].find((candidate) => (candidate.getAttribute('aria-label') ?? candidate.textContent) === name);

    return act(async () => found!.click());
}

beforeEach(async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    useProviderAccountsStore.getState().set(scope.id, {
        accounts: { claude: { kind: 'claude' }, claude_work: { kind: 'claude', label: 'Work', home: '/home/work' }, codex: { kind: 'codex' } },
        statuses: [],
        loginCommands: { claude: 'claude auth login' }
    });
    await report([claude, codex]);

    await act(async () =>
        root.render(
            <ChatScopeContext value={scope}>
                <ProvidersPane />
            </ChatScopeContext>
        )
    );
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useProviderAccountsStore.getState().forget(scope.id);
    useProvidersStore.getState().forget(scope.id);
});

test.each([
    ['an account', 'Work', 'Remove account'],
    ['the add form', 'Add Claude Code account', 'Add Claude Code account']
])('%s makes way for the first CLI left once its own is uninstalled', async (_what, row, shown) => {
    await press(row);
    expect(container.textContent).toContain(shown);
    await report([{ ...claude, installed: false }, codex]);

    expect(container.textContent).not.toContain(shown);
    expect([...container.querySelectorAll('h2, h3')].map((heading) => heading.textContent)).toContain('Codex');
});
