import type { ProviderAccounts } from '@adecore/agent-contracts';
import { create } from 'zustand';
import { useChatScope } from '../scope';
import { errorCode, whenOpen, type ChatTransport } from '../transport';

export interface ProviderAccountsRow {
    /* Null until the host answered, and for a host too old to keep accounts. */
    accounts: ProviderAccounts | null;
    loaded: boolean;
}

/* One object for a host that has not answered yet, so a selector gets a stable snapshot. */
const NONE: ProviderAccountsRow = { accounts: null, loaded: false };

interface ProviderAccountsStore {
    byScope: Record<string, ProviderAccountsRow>;
    set(scopeId: string, accounts: ProviderAccounts | null): void;
    forget(scopeId: string): void;
}

/* The accounts of every agent CLI on each host, and what each CLI last said about who is signed in there. */
export const useProviderAccountsStore = create<ProviderAccountsStore>((set, get) => ({
    byScope: {},
    set(scopeId, accounts) {
        set({ byScope: { ...get().byScope, [scopeId]: { accounts, loaded: true } } });
    },
    forget(scopeId) {
        const { [scopeId]: _gone, ...rest } = get().byScope;
        set({ byScope: rest });
    }
}));

export function useProviderAccounts<T>(select: (row: ProviderAccountsRow) => T): T {
    const { id } = useChatScope();

    return useProviderAccountsStore((s) => select(s.byScope[id] ?? NONE));
}

export function providerAccountsOf(scopeId: string): ProviderAccountsRow {
    return useProviderAccountsStore.getState().byScope[scopeId] ?? NONE;
}

/* The accounts as `accountFor` takes them: undefined until the host answered, null for one that keeps none. */
export function knownAccounts(row: ProviderAccountsRow): ProviderAccounts | null | undefined {
    return row.loaded ? row.accounts : undefined;
}

/*
 * Keeps one host's accounts in the store: the whole list on every fresh link, then every change the
 * host announces. Answers the function that stops it.
 */
export function watchProviderAccounts(scopeId: string, transport: ChatTransport): () => void {
    const store = useProviderAccountsStore.getState();
    // A list asked for before a change arrived is older than that change, so it is dropped.
    let changes = 0;

    const load = (): void => {
        const asked = changes;

        transport
            .request('accounts.list', {})
            .then((accounts) => {
                if (changes === asked) {
                    store.set(scopeId, accounts);
                }
            })
            .catch((e: unknown) => {
                // Only a host from before accounts refuses the request itself; any other failure says nothing about what it keeps.
                if (changes === asked && errorCode(e) === 'unknown-request' && !providerAccountsOf(scopeId).loaded) {
                    store.set(scopeId, null);
                }
            });
    };

    const off = [
        transport.on('accounts.changed', (accounts) => {
            changes += 1;
            store.set(scopeId, accounts);
        }),
        whenOpen(transport, load)
    ];

    return () => {
        // A list still on its way would bring back the row of a host the app forgets after this.
        changes += 1;
        off.forEach((stop) => stop());
    };
}
