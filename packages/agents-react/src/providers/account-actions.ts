import type { AgentKind, ProviderAccount, ProviderAccountMap } from '@adecore/agent-contracts';
import i18next from 'i18next';
import { accountFor, readChatPreferences, rememberChatAccount } from '../chat/preferences';
import type { ChatHost } from '../host/host';
import type { ChatScope } from '../scope';
import { providerAccountsOf, useProviderAccountsStore } from '../state/provider-accounts';
import { errorMessage, type ChatTransport } from '../transport';

function words(key: string, values?: Record<string, string>): string {
    return i18next.t(`agent-providers:${key}`, values ?? {});
}

function linkTo(scope: ChatScope): ChatTransport {
    if (scope.transport.status !== 'open') {
        throw new Error(words('notAnswering'));
    }

    return scope.transport;
}

const turns = new Map<string, Promise<unknown>>();

/*
 * One change of a host's accounts at a time. The host replaces its whole map with the one it gets, so a map built
 * before the answer to the change ahead of it would undo that change.
 */
function inTurn<T>(scopeId: string, change: () => Promise<T>): Promise<T> {
    const turn = (turns.get(scopeId) ?? Promise.resolve()).then(change, change);
    turns.set(scopeId, turn);

    return turn;
}

function accountsOn(scopeId: string): ProviderAccountMap {
    return providerAccountsOf(scopeId).accounts?.accounts ?? {};
}

/* The whole map, as `accounts.save` takes it. Answers false when the host refused, which a toast then says. */
async function saveAccounts(scope: ChatScope, host: Pick<ChatHost, 'notify'>, accounts: ProviderAccountMap): Promise<boolean> {
    try {
        useProviderAccountsStore.getState().set(scope.id, await linkTo(scope).request('accounts.save', { accounts }));

        return true;
    } catch (e) {
        host.notify({ id: `providers-save-${scope.id}`, kind: 'error', title: words('account.saveFailed'), description: errorMessage(e) });

        return false;
    }
}

/* One account changed from what the host last said of it, and every other one as it is there. An account removed meanwhile stays removed. */
export function saveAccount(
    scope: ChatScope,
    host: Pick<ChatHost, 'notify'>,
    id: string,
    change: (account: ProviderAccount) => ProviderAccount
): Promise<boolean> {
    return inTurn(scope.id, async () => {
        const current = accountsOn(scope.id);
        const account = current[id];

        return account !== undefined && (await saveAccounts(scope, host, { ...current, [id]: change(account) }));
    });
}

/*
 * Forgets an account; its folder stays where it is. A pick for new agents that named it goes back to
 * the CLI's default account, since no chat started from it yet.
 */
export async function removeAccount(scope: ChatScope, host: Pick<ChatHost, 'notify'>, id: string, kind: AgentKind): Promise<void> {
    const removed = await inTurn(scope.id, () => {
        const { [id]: _gone, ...rest } = accountsOn(scope.id);

        return saveAccounts(scope, host, rest);
    });

    if (!removed) {
        throw new Error(words('account.saveFailed'));
    }

    if (accountFor(readChatPreferences(), scope.id, kind) === id) {
        rememberChatAccount(scope.id, kind, null);
    }
}

/* Puts the accounts of one CLI in this order, showing it at once; a refusal puts the host's order back and says why. */
export async function reorderAccounts(scope: ChatScope, host: Pick<ChatHost, 'notify'>, kind: AgentKind, ids: readonly string[]): Promise<void> {
    const store = useProviderAccountsStore.getState();
    const before = providerAccountsOf(scope.id).accounts;

    if (before !== null) {
        const accounts = { ...before.accounts };

        for (const [order, id] of ids.entries()) {
            const account = accounts[id];

            if (account !== undefined) {
                accounts[id] = { ...account, order };
            }
        }

        store.set(scope.id, { ...before, accounts });
    }

    try {
        store.set(scope.id, await linkTo(scope).request('accounts.reorder', { kind, ids: [...ids] }));
    } catch (e) {
        if (before !== null) {
            store.set(scope.id, before);
        }

        host.notify({ id: `providers-reorder-${scope.id}`, kind: 'error', title: words('account.reorderFailed'), description: errorMessage(e) });
    }
}

/* Turns the sharing of the default account's setup on or off for one account. Answers false when the host refused, which a toast then says. */
export async function shareAccountConfig(scope: ChatScope, host: Pick<ChatHost, 'notify'>, id: string, shared: boolean): Promise<boolean> {
    try {
        useProviderAccountsStore.getState().set(scope.id, await linkTo(scope).request('accounts.shareConfig', { id, shared }));

        return true;
    } catch (e) {
        host.notify({ id: `providers-share-${scope.id}`, kind: 'error', title: words('account.shareConfigFailed'), description: errorMessage(e) });

        return false;
    }
}

/* An account in a folder the host makes for it; answers its id. Throws what the host said, for the form to show. */
export function createAccount(scope: ChatScope, kind: AgentKind, label: string, color: string): Promise<string> {
    return inTurn(scope.id, async () => {
        const { id, ...accounts } = await linkTo(scope).request('accounts.create', { kind, label, color });
        useProviderAccountsStore.getState().set(scope.id, accounts);

        return id;
    });
}

/* An account in a folder that is already on the host. Throws what the host said, for the form to show. */
export function linkAccount(scope: ChatScope, id: string, account: ProviderAccount): Promise<void> {
    return inTurn(scope.id, async () => {
        const accounts = { ...accountsOn(scope.id), [id]: account };
        useProviderAccountsStore.getState().set(scope.id, await linkTo(scope).request('accounts.save', { accounts }));
    });
}
