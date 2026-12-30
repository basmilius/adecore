import { afterEach, expect, test } from 'bun:test';
import type { UsageLimitsProvider, UsageLimitsSnapshot } from '@adecore/agent-contracts';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatScopeContext, type ChatScope } from '../scope';
import { useUsageStore } from '../state/usage';
import { ChatTransportError } from '../transport';
import { UsageLimits } from './UsageLimits';
import { UsageLimitsCard } from './UsageLimitsCard';

const SCOPE = 'usage-limits-card-test';

const READ: UsageLimitsProvider = {
    kind: 'claude',
    plan: 'max',
    checkedAt: Date.now(),
    source: 'probe',
    windows: [{ id: 'session', kind: 'session', label: 'Session', used: 0.4, resetsAt: null, durationMs: null }],
    cost: null,
    unavailable: null
};

let root: Root | null = null;

const draw = async (answer: Promise<UsageLimitsSnapshot>, content?: ReactNode): Promise<void> => {
    const scope = {
        id: SCOPE,
        transport: { status: 'open', request: () => answer, on: () => () => {}, subscribeStatus: () => () => {} }
    } as unknown as ChatScope;

    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    await act(async () =>
        root!.render(
            <ChatScopeContext value={scope}>
                {content ?? (
                    <UsageLimitsCard open>
                        <button type="button">Limits</button>
                    </UsageLimitsCard>
                )}
            </ChatScopeContext>
        )
    );
};

afterEach(async () => {
    await act(async () => root?.unmount());
    document.body.replaceChildren();
    useUsageStore.getState().forget(SCOPE);
});

test('a read the host did not answer says so until limits come in', async () => {
    await draw(Promise.reject(new Error('No answer')));
    expect(document.body.textContent).toContain('Could not check the limits.');

    await act(async () => useUsageStore.getState().setLimits(SCOPE, { providers: [] }));
    expect(document.body.textContent).not.toContain('Could not check the limits.');
});

test('numbers from before a failed read stay, and say they are the last known', async () => {
    useUsageStore.getState().setLimits(SCOPE, { providers: [READ] });

    await draw(Promise.reject(new Error('No answer')));
    expect(document.body.textContent).toContain('40%');
    expect(document.body.textContent).toContain('Last known numbers');
    expect(document.body.textContent).toContain('Could not check the limits.');
});

test('a read that fails after newer numbers came in leaves those as they are', async () => {
    const read = Promise.withResolvers<never>();
    await draw(read.promise);

    await act(async () => useUsageStore.getState().setLimits(SCOPE, { providers: [READ] }));
    await act(async () => read.reject(new Error('No answer')));
    expect(document.body.textContent).toContain('40%');
    expect(document.body.textContent).not.toContain('Last known numbers');
});

test.each(['answers', 'fails'])('a read that %s after its host was forgotten leaves nothing behind', async (end) => {
    const read = Promise.withResolvers<UsageLimitsSnapshot>();
    await draw(read.promise);

    await act(async () => root!.unmount());
    useUsageStore.getState().forget(SCOPE);

    await act(async () => (end === 'answers' ? read.resolve({ providers: [READ] }) : read.reject(new Error('No answer'))));
    expect(useUsageStore.getState().byScope[SCOPE]).toBeUndefined();
});

test('a refresh that fails after its host was forgotten leaves nothing behind', async () => {
    const read = Promise.withResolvers<UsageLimitsSnapshot>();
    await draw(read.promise, <UsageLimits />);
    await act(async () => document.querySelector('button')!.click());

    await act(async () => root!.unmount());
    useUsageStore.getState().forget(SCOPE);

    await act(async () => read.reject(new Error('No answer')));
    expect(useUsageStore.getState().byScope[SCOPE]).toBeUndefined();
});

test.each(['answers', 'fails'])('a refresh that %s after its host was forgotten leaves the numbers of the reopened host alone', async (end) => {
    const read = Promise.withResolvers<UsageLimitsSnapshot>();
    await draw(read.promise, <UsageLimits />);
    await act(async () => document.querySelector('button')!.click());

    await act(async () => root!.unmount());
    useUsageStore.getState().forget(SCOPE);
    await draw(new Promise(() => {}), <UsageLimits />);

    // A failure only marks numbers that were there as it was asked, which here were none.
    const newer = end === 'answers' ? { providers: [{ ...READ, windows: [{ ...READ.windows[0]!, used: 0.7 }] }] } : null;

    if (newer !== null) {
        await act(async () => useUsageStore.getState().setLimits(SCOPE, newer));
    }

    await act(async () => (end === 'answers' ? read.resolve({ providers: [READ] }) : read.reject(new Error('No answer'))));
    expect(useUsageStore.getState().byScope[SCOPE]?.limits ?? null).toEqual(newer);
    expect(useUsageStore.getState().byScope[SCOPE]?.limitsFailed ?? false).toBe(false);
});

test('a read a dropped link cut off still loads, since the reconnect asks again', async () => {
    await draw(Promise.reject(new ChatTransportError('disconnected', 'The link is gone')));
    expect(document.body.textContent).toContain('Loading limits');
});
