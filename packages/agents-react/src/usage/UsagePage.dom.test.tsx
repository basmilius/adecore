import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import type { UsageSummaryPayload, UsageSummaryResult } from '@adecore/agent-contracts';
import i18next from 'i18next';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import nl from '../locales/nl/agent-usage';
import { ChatScopeContext, type ChatScope } from '../scope';
import { useUsageStore, type UsagePeriod } from '../state/usage';
import { UsageDialog } from './UsageDialog';
import { UsagePage } from './UsagePage';

interface Question {
    asked: UsageSummaryPayload;
    answer(sessions: number): Promise<void>;
    fail(): Promise<void>;
}

let root: Root;
let container: HTMLElement;
let questions: Question[];

function summaryOf(asked: UsageSummaryPayload, sessions: number): UsageSummaryResult {
    return {
        ...asked,
        buckets: [],
        models: [],
        projects: [],
        sessions,
        scan: { files: 1, at: 0 },
        pricing: { fetchedAt: null },
        rate: null,
        roots: [{ provider: 'claude', status: 'ok' }]
    } as unknown as UsageSummaryResult;
}

const scope = {
    id: 'usage-page-test',
    transport: {
        status: 'open',
        request: (type: string, asked: UsageSummaryPayload) => {
            if (type !== 'usage.summary') {
                return Promise.resolve(type === 'usage.limits' ? { providers: [] } : {});
            }

            const reply = Promise.withResolvers<UsageSummaryResult>();

            questions.push({
                asked,
                answer: (sessions) => act(async () => reply.resolve(summaryOf(asked, sessions))),
                fail: () => act(async () => reply.reject(new Error('No answer')))
            });

            return reply.promise;
        },
        on: () => () => {},
        subscribeStatus: () => () => {}
    }
} as unknown as ChatScope;

const draw = (open: boolean, body: ReactNode = <UsagePage />): Promise<void> =>
    act(async () =>
        root.render(
            <ChatScopeContext value={scope}>
                <UsageDialog open={open} onOpenChange={() => {}}>
                    {body}
                </UsageDialog>
            </ChatScopeContext>
        )
    );

const pick = (period: UsagePeriod): Promise<void> => act(async () => useUsageStore.getState().setPeriod(period));
const row = () => useUsageStore.getState().byScope[scope.id];
const skeletons = (): number => document.querySelectorAll('.animate-pulse').length;

beforeEach(() => {
    setSystemTime(new Date(2026, 8, 25, 12));
    questions = [];
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useUsageStore.getState().forget(scope.id);
    useUsageStore.getState().setPeriod('7d');
    setSystemTime();
});

test('an answer to a period picked before the last one leaves the page as it is', async () => {
    await pick('90d');
    await draw(true);
    await pick('today');
    const [quarter, today] = questions;
    await today!.answer(4);
    await quarter!.answer(99);

    expect(row()).toMatchObject({ summary: { sessions: 4 }, loading: false });
    expect(skeletons()).toBe(0);
});

test('a page that opens again is not overtaken by what the one before it asked', async () => {
    await pick('90d');
    await draw(true);
    await draw(true, null);
    await pick('today');
    await draw(true);
    const [quarter, today] = questions;
    await today!.answer(4);
    await quarter!.fail();

    expect(row()).toMatchObject({ summary: { sessions: 4 }, loading: false, failed: false });
});

test('a first read that fails says so in place of the skeleton', async () => {
    await draw(true);
    expect(skeletons()).toBeGreaterThan(0);
    await questions[0]!.fail();

    expect(skeletons()).toBe(0);
    expect(document.body.textContent).toContain('Could not read usage. Scan again.');
    expect(document.body.textContent).not.toContain('Showing the last results.');
});

test('the description of an open dialog follows the language', async () => {
    i18next.addResourceBundle('nl', 'agent-usage', nl);

    try {
        await draw(true, null);
        expect(document.body.textContent).toContain('Cost, tokens and plan limits');
        await act(async () => void (await i18next.changeLanguage('nl')));
        expect(document.body.textContent).toContain('Kosten, tokens en planlimieten');
    } finally {
        await act(async () => void (await i18next.changeLanguage('en')));
    }
});
