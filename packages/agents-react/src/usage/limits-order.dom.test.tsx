import { afterEach, beforeEach, expect, test } from 'bun:test';
import type { UsageLimitsProvider, UsageLimitsSnapshot } from '@adecore/agent-contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatScopeContext, type ChatScope } from '../scope';
import { useUsageStore } from '../state/usage';
import type { ChatTransport } from '../transport';
import { readUnreadAccounts } from './unread-reader';
import { UsageLimits } from './UsageLimits';

const SCOPE = 'limits-order-test';
const READ_AT = 1_800_000_000_000;

type Way = 'ordinary' | 'manual' | 'unread';
type Answer = ReturnType<typeof Promise.withResolvers<UsageLimitsSnapshot>>;

let root: Root | null;
let asked: { type: string; answer: Answer }[];
let events: Set<(snapshot: UsageLimitsSnapshot) => void>;
let stopUnread: (() => void) | null;

const transport = {
    status: 'open',
    request: (type: string) => {
        const answer: Answer = Promise.withResolvers();
        asked.push({ type, answer });

        return answer.promise;
    },
    on: (_event: string, handler: (snapshot: UsageLimitsSnapshot) => void) => {
        events.add(handler);

        return () => events.delete(handler);
    },
    subscribeStatus: () => () => {}
} as unknown as ChatTransport;

const scope = { id: SCOPE, transport } as unknown as ChatScope;

function numbers(used: number, checkedAt = READ_AT): UsageLimitsSnapshot {
    const entry: UsageLimitsProvider = {
        kind: 'claude',
        plan: 'max',
        checkedAt,
        source: 'probe',
        windows: [{ id: 'session', kind: 'session', label: 'Session', used, resetsAt: null, durationMs: null }],
        cost: null,
        unavailable: null
    };

    return { providers: [entry] };
}

function kept(): number | undefined {
    return useUsageStore.getState().byScope[SCOPE]?.limits?.providers[0]?.windows[0]?.used;
}

async function close(): Promise<void> {
    await act(async () => root?.unmount());
    root = null;
    document.body.replaceChildren();
}

/* Opens the screen again, which asks for the limits. */
async function open(): Promise<void> {
    await close();
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    await act(async () =>
        root!.render(
            <ChatScopeContext value={scope}>
                <UsageLimits />
            </ChatScopeContext>
        )
    );
}

async function ask(way: Way): Promise<Answer> {
    if (way === 'unread') {
        stopUnread = readUnreadAccounts(scope);
    } else {
        await open();
    }

    if (way === 'manual') {
        await act(async () => document.querySelector('button')!.click());
    }

    const last = asked.at(-1)!;
    expect(last.type).toBe(way === 'ordinary' ? 'usage.limits' : 'usage.refreshLimits');

    return last.answer;
}

beforeEach(() => {
    root = null;
    asked = [];
    events = new Set();
    stopUnread = null;
});

afterEach(async () => {
    stopUnread?.();
    await close();
    useUsageStore.getState().forget(SCOPE);
});

// The unread reader has one read under way at a time, so it never passes itself.
const PAIRS: [Way, Way][] = [
    ['ordinary', 'ordinary'],
    ['ordinary', 'manual'],
    ['ordinary', 'unread'],
    ['manual', 'ordinary'],
    ['manual', 'manual'],
    ['manual', 'unread'],
    ['unread', 'ordinary'],
    ['unread', 'manual']
];

test.each(PAIRS)('a late answer to an older %s read does not replace that of a newer %s read', async (older, newer) => {
    const first = await ask(older);
    const second = await ask(newer);

    await act(async () => second.resolve(numbers(1)));
    expect(kept()).toBe(1);

    await act(async () => first.resolve(numbers(0.1)));
    expect(kept()).toBe(1);
});

test.each<Way>(['ordinary', 'manual', 'unread'])('a late answer to a %s read does not replace what the host reported since', async (way) => {
    const late = await ask(way);
    await open();

    await act(async () => events.forEach((report) => report(numbers(1))));
    await act(async () => late.resolve(numbers(0.1)));
    expect(kept()).toBe(1);
});

test.each<Way>(['ordinary', 'manual'])('a late answer to a %s read counts while nothing newer came in, also with the screen closed', async (way) => {
    const late = await ask(way);
    await close();

    await act(async () => late.resolve(numbers(0.1)));
    expect(kept()).toBe(0.1);
});

test('a slow refresh with a newer reading replaces an answer the host gave meanwhile', async () => {
    const refresh = await ask('manual');
    const meanwhile = await ask('ordinary');

    await act(async () => meanwhile.resolve(numbers(0.1)));
    await act(async () => refresh.resolve(numbers(1, READ_AT + 1)));
    expect(kept()).toBe(1);
});
