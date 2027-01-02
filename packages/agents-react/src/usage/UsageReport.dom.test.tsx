import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import type { UsageLimitsSnapshot, UsageSummaryPayload, UsageSummaryResult, UsageTotals } from '@adecore/agent-contracts';
import { Menu } from '@adecore/ui';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatScopeContext, type ChatScope } from '../scope';
import { useUsageStore } from '../state/usage';
import { UsageDialog } from './UsageDialog';
import { UsagePage } from './UsagePage';

const SCOPE = 'usage-report-test';
const NOW = new Date(2026, 8, 10, 12);

const totals = (output: number): UsageTotals => ({ calls: 1, input: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, output, reasoning: 0 });
const counted = (costUsd: number, sessions: number) => ({ totals: totals(costUsd * 1_000), costUsd, cacheSavingsUsd: costUsd * 2, sessions });

/* Two days of work: 30 dollars of Opus on two accounts, 10 of Astra, over two folders. */
function summaryOf(asked: UsageSummaryPayload): UsageSummaryResult {
    const opus = { provider: 'claude' as const, model: 'claude-opus-5-6' };
    const astra = { provider: 'codex' as const, model: 'gpt-6-astra' };

    return {
        ...asked,
        buckets: [
            { slot: '2026-09-08', ...opus, ...counted(20, 2) },
            { slot: '2026-09-09', ...opus, ...counted(10, 2) },
            { slot: '2026-09-09', ...astra, ...counted(10, 1) }
        ],
        models: [
            { ...opus, totals: totals(30_000), costUsd: 30, sessions: 3, priceBasis: 'exact', pricedAs: null },
            { ...astra, totals: totals(10_000), costUsd: 10, sessions: 1, priceBasis: 'exact', pricedAs: null }
        ],
        projects: [
            {
                folder: '/Users/sam/work/garden',
                name: 'garden',
                projectId: null,
                ...counted(35, 4),
                byProvider: { claude: { costUsd: 25, tokens: 25_000, sessions: 3 }, codex: { costUsd: 10, tokens: 10_000, sessions: 1 } },
                models: [
                    { ...opus, ...counted(25, 3) },
                    { ...astra, ...counted(10, 1) }
                ]
            },
            {
                folder: '/Users/sam/work/notes',
                name: 'notes',
                projectId: null,
                ...counted(5, 1),
                byProvider: { claude: { costUsd: 5, tokens: 5_000, sessions: 1 } },
                models: [{ ...opus, ...counted(5, 1) }]
            }
        ],
        providers: [
            {
                provider: 'claude',
                sessions: 3,
                accounts: [
                    { account: 'claude', ...counted(18, 2) },
                    { account: 'claude-work', ...counted(12, 1) }
                ]
            },
            { provider: 'codex', sessions: 1, accounts: [{ account: 'codex', ...counted(10, 1) }] }
        ],
        slots: [
            {
                slot: '2026-09-08',
                sessionsByProvider: { claude: 2 },
                projects: [{ folder: '/Users/sam/work/garden', tokens: 20_000, output: 20_000, costUsd: 20, cacheSavingsUsd: 40, sessions: 2 }]
            },
            {
                slot: '2026-09-09',
                sessionsByProvider: { claude: 2, codex: 1 },
                projects: [
                    { folder: '/Users/sam/work/garden', tokens: 15_000, output: 15_000, costUsd: 15, cacheSavingsUsd: 30, sessions: 2 },
                    { folder: '/Users/sam/work/notes', tokens: 5_000, output: 5_000, costUsd: 5, cacheSavingsUsd: 10, sessions: 1 }
                ]
            }
        ],
        sessions: 4,
        scan: { at: 0, files: 1, changedFiles: 0, durationMs: 0, running: false, failed: false },
        pricing: { source: 'snapshot', fetchedAt: null, models: 1 },
        rate: null,
        roots: [{ provider: 'claude', path: '/', status: 'ok', message: null }],
        accounts: [
            { id: 'claude', kind: 'claude', label: 'Personal' },
            { id: 'claude-work', kind: 'claude', label: 'Studio' },
            { id: 'codex', kind: 'codex', label: 'Codex' }
        ]
    };
}

/* What a host from before the optional fields answers. */
function olderSummary(asked: UsageSummaryPayload): UsageSummaryResult {
    const { providers: _providers, slots: _slots, ...summary } = summaryOf(asked);

    return {
        ...summary,
        models: summary.models.map(({ sessions: _sessions, ...model }) => model),
        projects: summary.projects.map(({ sessions: _sessions, models: _models, cacheSavingsUsd: _savings, byProvider, ...project }) => ({
            ...project,
            byProvider: Object.fromEntries(Object.entries(byProvider).map(([provider, { costUsd, tokens }]) => [provider, { costUsd, tokens }]))
        }))
    };
}

const NO_LIMITS: UsageLimitsSnapshot = { providers: [] };

const LIMITS: UsageLimitsSnapshot = {
    providers: [
        {
            kind: 'claude',
            plan: 'max',
            checkedAt: NOW.getTime(),
            source: 'probe',
            windows: [
                { id: 'session', kind: 'session', label: 'Session', used: 0.2, resetsAt: null, durationMs: null },
                { id: 'weekly', kind: 'weekly', label: 'Week', used: 0.93, resetsAt: NOW.getTime() + 3 * 86_400_000, durationMs: null }
            ],
            cost: null,
            unavailable: null
        }
    ]
};

let root: Root;
let asked: string[];
let refuses: boolean;

interface Host {
    summary?: (payload: UsageSummaryPayload) => UsageSummaryResult;
    limits?: UsageLimitsSnapshot;
    /* What the period before cost; without it the host fails that question. */
    before?: number;
}

async function open(props: ComponentProps<typeof UsagePage> = {}, { summary = summaryOf, limits = NO_LIMITS, before }: Host = {}): Promise<void> {
    const request = (type: string, payload: UsageSummaryPayload): Promise<unknown> => {
        asked.push(type);

        if (refuses && type === 'usage.refreshLimits') {
            return Promise.reject(new Error('No answer'));
        }

        if (type === 'usage.summary' && payload.to !== '2026-09-10') {
            const answer = summaryOf(payload);

            return before === undefined
                ? Promise.reject(new Error('No answer'))
                : Promise.resolve({ ...answer, buckets: [{ ...answer.buckets[0]!, slot: payload.to, costUsd: before }] });
        }

        return Promise.resolve(type === 'usage.summary' ? summary(payload) : type.endsWith('imits') ? limits : {});
    };

    const scope = { id: SCOPE, transport: { status: 'open', request, on: () => () => {}, subscribeStatus: () => () => {} } } as unknown as ChatScope;

    await act(async () =>
        root.render(
            <ChatScopeContext value={scope}>
                <UsageDialog open onOpenChange={(next) => next || closed()}>
                    <UsagePage {...props} />
                </UsageDialog>
            </ChatScopeContext>
        )
    );
}

let closes = 0;
const closed = (): void => void closes++;

const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const named = (selector: string, text: string): HTMLElement => all(selector).find((element) => element.textContent!.includes(text))!;
const click = (element: HTMLElement): Promise<void> => act(async () => element.click());
const large = (): HTMLElement => document.querySelector('.text-4xl')!;
const tabs = (): string[] => all('[role="tab"]').map((tab) => tab.textContent!);
const splits = (): string[] => all('[role="radiogroup"][aria-label="Split the chart by"] [role="radio"]').map((option) => option.textContent!);
const legend = (name: string): HTMLElement => named('button[aria-pressed].min-h-7', name);
const row = (name: string): HTMLElement => named('[role="tabpanel"] li', name);

const press = (key: string): Promise<void> =>
    act(async () => void document.querySelector('[role="slider"]')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));

beforeEach(() => {
    setSystemTime(NOW);
    asked = [];
    refuses = false;
    closes = 0;
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => root.unmount());
    document.body.replaceChildren();
    useUsageStore.getState().forget(SCOPE);
    useUsageStore.getState().setMetric('cost');
    setSystemTime();
});

describe('the figures', () => {
    test('one is large, and picking another keeps every figure where it stands', async () => {
        await open();
        expect(large().textContent).toBe('$40.00');
        const names = () => all('[role="group"][aria-label="Metric"] button').map((button) => button.textContent);
        const before = names();
        expect(before).toEqual(['Cost$40.00', 'Tokens40K', 'Sessions4', 'Output40K', 'Cache savings$80.00']);

        await click(named('[role="group"] button', 'Sessions'));
        expect(large().textContent).toBe('4');
        expect(names()).toEqual(before);
        expect(named('[role="group"] button', 'Sessions').getAttribute('aria-pressed')).toBe('true');
    });

    test('compares with the days right before once those are in', async () => {
        await open({}, { before: 32 });
        expect(document.body.textContent).toContain('Cost · 25% more than the 7 days before');
    });

    test('says nothing about the days before when the host does not answer', async () => {
        await open();
        expect(document.body.textContent).not.toContain('days before');
    });

    test('a day reached with the arrows is told by the figure and the legend, and the first Escape lets go of it', async () => {
        await open();
        await press('End');
        await press('ArrowLeft');
        expect(large().textContent).toBe('$20.00');
        expect(legend('Codex').querySelector('.tabular-nums > span')!.textContent).toBe('$10.00');
        expect(document.querySelector('[role="slider"]')!.getAttribute('aria-valuetext')).toContain('$20.00');

        await press('Escape');
        expect(large().textContent).toBe('$40.00');
        expect(closes).toBe(0);
        await press('Escape');
        expect(closes).toBe(1);
    });
});

describe('the tabs', () => {
    test('projects are for an app that asks for them', async () => {
        await open();
        expect(tabs()).toEqual(['Models', 'Providers']);
        expect(splits()).toEqual(['Providers', 'Models']);
        await open({ projects: true });
        expect(tabs()).toEqual(['Projects', 'Models', 'Providers']);
        expect(splits()).toEqual(['Providers', 'Models', 'Projects']);
    });

    test('limits come with a plan, and the account nearest its limit opens them', async () => {
        await open({}, { limits: LIMITS });
        expect(tabs()[2]).toContain('1 account near its limit');
        await click(named('button', 'Claude Code is at 93% until'));
        expect(all('[role="progressbar"]')).toHaveLength(2);

        asked = [];
        await click(document.querySelector('[aria-label="Scan again"]')!);
        expect(asked).toContain('usage.refreshLimits');
        expect(asked).toContain('usage.summary');
    });

    test('numbers from before a failed read warn of no account, and a failed refresh still says so', async () => {
        await open({}, { limits: LIMITS });
        await act(async () => useUsageStore.getState().failLimits(SCOPE));
        expect(tabs()[2]).toBe('Limits');
        expect(document.body.textContent).not.toContain('is at 93%');

        await click(named('[role="tab"]', 'Limits'));
        refuses = true;
        await click(document.querySelector('[aria-label="Scan again"]')!);
        expect(document.querySelector('[role="tabpanel"] [role="alert"]')).not.toBeNull();
    });

    test('a failed refresh marks the numbers as old in every view, until new ones come in', async () => {
        await open({}, { limits: LIMITS });
        await click(named('button', 'Claude Code is at 93% until'));
        refuses = true;
        await click(document.querySelector('[aria-label="Scan again"]')!);
        expect(useUsageStore.getState().byScope[SCOPE]!.limitsFailed).toBe(true);
        expect(tabs()[2]).toBe('Limits');
        expect(document.querySelector('[role="tabpanel"]')!.textContent).toContain('Last known numbers');

        refuses = false;
        await click(document.querySelector('[aria-label="Scan again"]')!);
        expect(document.querySelector('[role="tabpanel"]')!.textContent).not.toContain('Last known numbers');
    });

    test('a period of one model by one provider has nothing to choose', async () => {
        await open(
            {},
            {
                summary: (payload) => {
                    const summary = summaryOf(payload);

                    return { ...summary, buckets: summary.buckets.slice(0, 2), models: summary.models.slice(0, 1), providers: [], projects: [] };
                }
            }
        );
        expect(tabs()).toEqual(['Models']);
        expect(splits()).toEqual([]);
    });
});

describe('the filter', () => {
    test('a pressed provider leaves its part of every project', async () => {
        await open({ projects: true });
        expect(row('garden').textContent).toContain('4 sessions88%$35.00');
        await click(legend('Codex'));
        expect(legend('Codex').getAttribute('aria-pressed')).toBe('true');
        expect(row('garden').textContent).toContain('1 session100%$10.00');
        expect(row('notes').querySelector('.opacity-40')).not.toBeNull();

        await click(legend('Codex'));
        expect(row('garden').textContent).toContain('4 sessions88%$35.00');
    });
});

describe('the providers', () => {
    test('unfold to their accounts, and one with a single account does not', async () => {
        await open();
        await click(named('[role="tab"]', 'Providers'));
        expect(row('Codex').querySelector('button')).toBeNull();
        const provider = row('Claude Code').querySelector('button')!;
        expect(provider.getAttribute('aria-expanded')).toBe('false');
        await click(provider);
        expect(provider.getAttribute('aria-expanded')).toBe('true');
        expect(row('Claude Code').textContent).toContain('Studio1 session40%$12.00');
    });

    /* The width of the bar, and the weight of every part in it. */
    const barOf = (name: string) => {
        const bar = row(name).querySelector<HTMLElement>('.bg-track > span')!;

        return { width: bar.style.width, parts: [...bar.children].map((part) => Number((part as HTMLElement).style.flexGrow)) };
    };

    test('split the bar over their accounts while folded', async () => {
        await open();
        await click(named('[role="tab"]', 'Providers'));
        expect(barOf('Claude Code')).toEqual({ width: '100%', parts: [18, 12] });
        expect(barOf('Codex').parts).toEqual([10]);
    });

    test('count a session of two accounts once in the length of the bar', async () => {
        useUsageStore.getState().setMetric('sessions');

        await open(
            {},
            {
                summary: (payload) => {
                    const summary = summaryOf(payload);

                    return { ...summary, providers: summary.providers!.map((entry) => (entry.provider === 'claude' ? { ...entry, sessions: 2 } : entry)) };
                }
            }
        );

        await click(named('[role="tab"]', 'Providers'));
        const { width, parts } = barOf('Claude Code');
        expect(parseFloat(width)).toBeCloseTo(100);
        expect(parts[0]! / parts[1]!).toBeCloseTo(2);
    });
});

describe('the menu of a project', () => {
    const actions = (project: { name: string }) => (project.name === 'garden' ? <Menu.Item>Open project</Menu.Item> : null);
    const items = (): string[] => all('[role="menuitem"]').map((item) => item.textContent!);

    test('holds what the app adds and shows the project in the chart', async () => {
        await open({ projects: true, projectActions: actions });
        await click(document.querySelector('[aria-label="Actions for garden"]')!);
        expect(items()).toEqual(['Open project', 'Show in chart']);
        expect(document.body.textContent).toContain('~/work/garden');

        await click(named('[role="menuitem"]', 'Show in chart'));
        expect(legend('garden').getAttribute('aria-pressed')).toBe('true');
    });

    test('opens on a right click too', async () => {
        await open({ projects: true, projectActions: actions });
        await act(
            async () => void row('notes').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 5 }))
        );
        expect(items()).toEqual(['Show in chart']);
    });
});

describe('work of no project', () => {
    /* The garden was the larger of the two projects until its folder was removed. */
    const removed = (payload: UsageSummaryPayload): UsageSummaryResult => {
        const text = JSON.stringify(summaryOf(payload)).replaceAll('/Users/sam/work/garden', '').replaceAll('"name":"garden"', '"name":"Other"');

        return JSON.parse(text) as UsageSummaryResult;
    };

    test('closes the list as one row without a menu, however large it is', async () => {
        await open({ projects: true, projectActions: () => <Menu.Item>Open project</Menu.Item> }, { summary: removed });
        expect(all('[role="tabpanel"] li').map((item) => item.textContent!.replace(/\d.*/, ''))).toEqual(['notes', 'Other']);
        expect(document.querySelector('[aria-label="Actions for notes"]')).not.toBeNull();
        expect(document.querySelector('[aria-label="Actions for Other"]')).toBeNull();
    });

    test('is the last series of the chart, under the same name', async () => {
        await open({ projects: true }, { summary: removed });
        await click(named('[role="radio"]', 'Projects'));
        expect(legend('notes')).toBeDefined();
        expect(legend('Other').textContent).toContain('$35.00');
    });
});

describe('a host from before the optional fields', () => {
    test('loses the parts it does not report and shows no number it cannot know', async () => {
        useUsageStore.getState().setMetric('sessions');
        await open({ projects: true }, { summary: olderSummary });
        expect(large().textContent).toBe('$40.00');
        expect(named('[role="group"] button', 'Sessions').getAttribute('aria-disabled')).toBe('true');
        expect(splits()).toEqual(['Providers', 'Models']);
        expect(row('garden').textContent).toContain('garden88%$35.00');
        expect(row('garden').textContent).not.toContain('session');
        expect(all('[aria-label^="Actions for"]')).toHaveLength(0);

        await click(named('[role="tab"]', 'Providers'));
        expect(all('[aria-expanded][type="button"]:not([aria-haspopup])')).toHaveLength(0);
    });
});
