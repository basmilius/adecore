import { afterEach, expect, test } from 'bun:test';
import type { ProviderAccounts } from '@adecore/agent-contracts';
import { ChatTransportError, type ChatTransport } from '../transport';
import { providerAccountsOf, useProviderAccountsStore, watchProviderAccounts } from './provider-accounts';

const SCOPE = 'watch-accounts-test';
const NOT_ANSWERED = { accounts: null, loaded: false };

afterEach(() => useProviderAccountsStore.getState().forget(SCOPE));

/* A host whose answer to `accounts.list` the test gives by hand. */
function watched() {
    const list = Promise.withResolvers<ProviderAccounts>();

    const stop = watchProviderAccounts(SCOPE, {
        status: 'open',
        request: () => list.promise,
        on: () => () => {},
        subscribeStatus: () => () => {}
    } as unknown as ChatTransport);

    return { list, stop };
}

const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('a host that does not know the request keeps no accounts', async () => {
    const { list, stop } = watched();
    list.reject(new ChatTransportError('unknown-request', 'Unknown request type: accounts.list'));
    await settled();

    expect(providerAccountsOf(SCOPE)).toEqual({ accounts: null, loaded: true });
    stop();
});

test.each(['timeout', 'disconnected'])('a list that fails with %s leaves the host as one that has not answered', async (code) => {
    const { list, stop } = watched();
    list.reject(new ChatTransportError(code, 'No answer'));
    await settled();

    expect(providerAccountsOf(SCOPE)).toEqual(NOT_ANSWERED);
    stop();
});

test('an answer after the stop brings back no row of a forgotten host', async () => {
    const answered = watched();
    answered.stop();
    answered.list.resolve({ accounts: {}, statuses: [] });
    const refused = watched();
    refused.stop();
    refused.list.reject(new ChatTransportError('unknown-request', 'Unknown request type: accounts.list'));
    await settled();

    expect(useProviderAccountsStore.getState().byScope).not.toHaveProperty(SCOPE);
});
