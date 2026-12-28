import { afterEach, beforeEach, expect, test } from 'bun:test';
import { orderedAccountIds, type ProviderAccountMap, type ProviderAccounts } from '@adecore/agent-contracts';
import type { ChatScope } from '../scope';
import { providerAccountsOf, useProviderAccountsStore } from '../state/provider-accounts';
import { reorderAccounts, saveAccount } from './account-actions';

const SCOPE = 'account-actions-test';

const ACCOUNTS: ProviderAccountMap = {
    claude: { kind: 'claude', order: 0 },
    claude_home: { kind: 'claude', label: 'Home', order: 1 },
    claude_work: { kind: 'claude', label: 'Work', order: 2 }
};

const HOST_ORDER = ['claude', 'claude_home', 'claude_work'];
const FIRST = ['claude_work', 'claude', 'claude_home'];
const SECOND = ['claude_work', 'claude_home', 'claude'];

interface Asked {
    type: string;
    payload: unknown;
    answer: ReturnType<typeof Promise.withResolvers<ProviderAccounts>>;
}

let asked: Asked[];
let notices: string[];

const host = { notify: ({ title }: { title: string }) => String(notices.push(title)) };

/* A host whose answers the test gives by hand. */
const scope = {
    id: SCOPE,
    transport: {
        status: 'open',
        request: (type: string, payload: unknown) => {
            const answer = Promise.withResolvers<ProviderAccounts>();
            asked.push({ type, payload, answer });

            return answer.promise;
        }
    }
} as unknown as ChatScope;

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
const says = (accounts: ProviderAccountMap): void => useProviderAccountsStore.getState().set(SCOPE, { accounts, statuses: [] });
const shown = (): ProviderAccountMap => providerAccountsOf(SCOPE).accounts!.accounts;
const order = (): string[] => orderedAccountIds(shown(), 'claude');

function inOrder(ids: readonly string[], accounts = ACCOUNTS): ProviderAccountMap {
    return Object.fromEntries(Object.entries(accounts).map(([id, account]) => [id, { ...account, order: ids.indexOf(id) }]));
}

beforeEach(() => {
    asked = [];
    notices = [];
    says(ACCOUNTS);
});

afterEach(() => useProviderAccountsStore.getState().forget(SCOPE));

test('two overlapping orders the host refuses end on the order it has', async () => {
    const first = reorderAccounts(scope, host, 'claude', FIRST);
    const second = reorderAccounts(scope, host, 'claude', SECOND);
    expect(order()).toEqual(SECOND);

    await settled();
    asked[0]!.answer.reject(new Error('The disk is full'));
    await first;
    expect(order()).toEqual(SECOND);

    await settled();
    asked[1]!.answer.reject(new Error('The disk is full'));
    await second;
    expect(shown()).toEqual(ACCOUNTS);
    expect(notices).toHaveLength(2);
});

test('a refused order keeps a name that changed meanwhile', async () => {
    const reordered = reorderAccounts(scope, host, 'claude', FIRST);
    await settled();
    const renamed = { ...ACCOUNTS, claude_home: { ...ACCOUNTS.claude_home!, label: 'Private' } };
    says(renamed);
    expect(order()).toEqual(FIRST);

    asked[0]!.answer.reject(new Error('The disk is full'));
    await reordered;
    expect(shown()).toEqual(renamed);
});

test('an account that comes in during an order goes last, with a rank of its own', async () => {
    const reordered = reorderAccounts(scope, host, 'claude', FIRST);
    await settled();
    says({ ...ACCOUNTS, claude_new: { kind: 'claude', label: 'New', order: 1 } });
    expect(order()).toEqual([...FIRST, 'claude_new']);

    const ranks = Object.values(shown()).map((account) => account.order);
    expect(new Set(ranks).size).toBe(4);

    asked[0]!.answer.reject(new Error('The disk is full'));
    await reordered;
});

test('two quick orders never show the first answer', async () => {
    const seen: string[][] = [];
    const stop = useProviderAccountsStore.subscribe(() => seen.push(order()));
    const first = reorderAccounts(scope, host, 'claude', FIRST);
    const second = reorderAccounts(scope, host, 'claude', SECOND);

    await settled();
    says(inOrder(FIRST));
    asked[0]!.answer.resolve({ accounts: inOrder(FIRST), statuses: [] });
    await first;
    await settled();
    asked[1]!.answer.resolve({ accounts: inOrder(SECOND), statuses: [] });
    await second;
    stop();

    expect(seen[0]).toEqual(FIRST);
    expect(seen.slice(1).every((ids) => ids.join() === SECOND.join())).toBe(true);
    expect(shown()).toEqual(inOrder(SECOND));
    expect(notices).toEqual([]);
});

test('a save ahead of an order sends the accounts without it', async () => {
    const saved = saveAccount(scope, host, 'claude_home', (account) => ({ ...account, label: 'Private' }));
    const reordered = reorderAccounts(scope, host, 'claude', FIRST);
    await settled();

    const accounts = { ...ACCOUNTS, claude_home: { ...ACCOUNTS.claude_home!, label: 'Private' } };
    expect(asked.map(({ type, payload }) => ({ type, payload }))).toEqual([{ type: 'accounts.save', payload: { accounts } }]);
    asked[0]!.answer.resolve({ accounts, statuses: [] });
    await saved;
    await settled();

    asked[1]!.answer.reject(new Error('The disk is full'));
    await reordered;
    expect(shown()).toEqual(accounts);
    expect(order()).toEqual(HOST_ORDER);
});
