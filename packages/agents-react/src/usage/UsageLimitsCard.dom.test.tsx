import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatScopeContext, type ChatScope } from '../scope';
import { useUsageStore } from '../state/usage';
import { ChatTransportError } from '../transport';
import { UsageLimitsCard } from './UsageLimitsCard';

const SCOPE = 'usage-limits-card-test';

let root: Root | null = null;

const draw = async (failure: Error): Promise<void> => {
    const scope = {
        id: SCOPE,
        transport: { status: 'open', request: () => Promise.reject(failure), on: () => () => {}, subscribeStatus: () => () => {} }
    } as unknown as ChatScope;

    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    await act(async () =>
        root!.render(
            <ChatScopeContext value={scope}>
                <UsageLimitsCard open>
                    <button type="button">Limits</button>
                </UsageLimitsCard>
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
    await draw(new Error('No answer'));
    expect(document.body.textContent).toContain('Could not check the limits.');

    await act(async () => useUsageStore.getState().setLimits(SCOPE, { providers: [] }));
    expect(document.body.textContent).not.toContain('Could not check the limits.');
});

test('numbers from before a failed read stay, and say they are the last known', async () => {
    useUsageStore.getState().setLimits(SCOPE, {
        providers: [
            {
                kind: 'claude',
                plan: 'max',
                checkedAt: Date.now(),
                source: 'probe',
                windows: [{ id: 'session', kind: 'session', label: 'Session', used: 0.4, resetsAt: null, durationMs: null }],
                cost: null,
                unavailable: null
            }
        ]
    });

    await draw(new Error('No answer'));
    expect(document.body.textContent).toContain('40%');
    expect(document.body.textContent).toContain('Last known numbers');
    expect(document.body.textContent).toContain('Could not check the limits.');
});

test('a read a dropped link cut off still loads, since the reconnect asks again', async () => {
    await draw(new ChatTransportError('disconnected', 'The link is gone'));
    expect(document.body.textContent).toContain('Loading limits');
});
