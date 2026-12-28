import { orderedAccountIds, type AgentKind, type ProviderAccounts } from '@adecore/agent-contracts';
import { create } from 'zustand';
import { useChatScope } from '../scope';
import { errorCode, whenOpen, type ChatTransport } from '../transport';

interface AccountOrder {
    kind: AgentKind;
    ids: readonly string[];
}

export interface ProviderAccountsRow {
    /* Null until the host answered, and for a host too old to keep accounts. */
    accounts: ProviderAccounts | null;
    loaded: boolean;

    /* The orders the host has not answered yet, oldest first, and its accounts without them. */
    unanswered?: { accounts: ProviderAccounts; orders: readonly AccountOrder[] };
}

/* One object for a host that has not answered yet, so a selector gets a stable snapshot. */
const NONE: ProviderAccountsRow = { accounts: null, loaded: false };

/* As the host does it: an account the order does not name yet goes after the ones it does. */
function inOrder(said: ProviderAccounts, { kind, ids }: AccountOrder): ProviderAccounts {
    const accounts = { ...said.accounts };
    const known = orderedAccountIds(accounts, kind);
    const ordered = [...ids.filter((id) => known.includes(id)), ...known.filter((id) => !ids.includes(id))];

    for (const [order, id] of ordered.entries()) {
        accounts[id] = { ...accounts[id]!, order };
    }

    return { ...said, accounts };
}

function rowOf(accounts: ProviderAccounts | null, orders: readonly AccountOrder[]): ProviderAccountsRow {
    if (accounts === null || orders.length === 0) {
        return { accounts, loaded: true };
    }

    return { accounts: orders.reduce(inOrder, accounts), loaded: true, unanswered: { accounts, orders } };
}

interface ProviderAccountsStore {
    byScope: Record<string, ProviderAccountsRow>;
    set(scopeId: string, accounts: ProviderAccounts | null): void;
    forget(scopeId: string): void;
}

/* The accounts of every agent CLI on each host, and what each CLI last said about who is signed in there. */
export const useProviderAccountsStore = create<ProviderAccountsStore>((set, get) => ({
    byScope: {},
    set(scopeId, accounts) {
        const { byScope } = get();
        set({ byScope: { ...byScope, [scopeId]: rowOf(accounts, byScope[scopeId]?.unanswered?.orders ?? []) } });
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

/* The accounts as the host last said them, without an order it has not answered yet. */
export function hostAccountsOf(scopeId: string): ProviderAccounts | null {
    const row = providerAccountsOf(scopeId);

    return row.unanswered?.accounts ?? row.accounts;
}

/* Shows the accounts of one CLI in this order over whatever the host says meanwhile. Answers the function that takes it away again. */
export function showAccountOrder(scopeId: string, kind: AgentKind, ids: readonly string[]): () => void {
    const shown: AccountOrder = { kind, ids };

    const change = (next: (orders: readonly AccountOrder[]) => readonly AccountOrder[]): void => {
        const accounts = hostAccountsOf(scopeId);

        if (accounts !== null) {
            const row = rowOf(accounts, next(providerAccountsOf(scopeId).unanswered?.orders ?? []));
            useProviderAccountsStore.setState(({ byScope }) => ({ byScope: { ...byScope, [scopeId]: row } }));
        }
    };

    change((orders) => [...orders, shown]);

    return () => change((orders) => orders.filter((order) => order !== shown));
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
