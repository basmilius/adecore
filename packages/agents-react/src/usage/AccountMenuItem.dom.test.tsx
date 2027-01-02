import { afterEach, beforeEach, expect, jest, setSystemTime, test } from 'bun:test';
import type { UsageLimitsProvider } from '@adecore/agent-contracts';
import { Menu, UIProvider } from '@adecore/ui';
import i18next from 'i18next';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatScopeContext } from '../scope';
import { testScope } from '../scope.fixture.test';
import { useUsageStore } from '../state/usage';
import type { ChatTransport } from '../transport';
import { AccountMenuItem } from './AccountMenuItem';

const SCOPE = 'account-menu-item-test';
const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const WORK: UsageLimitsProvider = {
    kind: 'claude',
    account: { id: 'work', label: 'Work' },
    plan: 'max',
    checkedAt: NOW - 5 * MINUTE,
    source: 'probe',
    windows: [
        { id: 'session', kind: 'session', label: 'Session', used: 0.08, resetsAt: NOW + 4 * HOUR + 3 * MINUTE, durationMs: 5 * HOUR },
        { id: 'weekly', kind: 'weekly', label: 'Weekly · Claude and GPT', used: 0.71, resetsAt: null, durationMs: null }
    ],
    cost: null,
    unavailable: null
};

const FAILED = { reason: 'failed', message: 'spawn ENOENT' } as const;

let root: Root;
let container: HTMLElement;
let asked: string[];
let picked: string[];

function limits(...providers: UsageLimitsProvider[]): void {
    useUsageStore.getState().setLimits(SCOPE, { providers });
}

async function draw(rows: ReactNode, open = true): Promise<void> {
    // The read stays under way, so what a test shows is what it put in the store.
    const transport = {
        status: 'open',
        request: (type: string) => {
            asked.push(type);

            return new Promise(() => {});
        },
        on: () => () => {},
        subscribeStatus: () => () => {}
    } as unknown as ChatTransport;

    await act(async () =>
        root.render(
            <UIProvider i18n={i18next}>
                <ChatScopeContext.Provider value={testScope(SCOPE, { transport })}>
                    <Menu.Root defaultOpen={open}>
                        <Menu.Trigger>Open</Menu.Trigger>
                        <Menu.Popup>{rows}</Menu.Popup>
                    </Menu.Root>
                </ChatScopeContext.Provider>
            </UIProvider>
        )
    );
}

const ROWS = (
    <>
        <AccountMenuItem kind="claude" mark={null} name="Personal" onClick={() => picked.push('claude')} />
        <AccountMenuItem kind="claude" account="work" mark={null} name="Work" onClick={() => picked.push('work')} />
    </>
);

function row(name: string): HTMLElement {
    return [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((item) => item.textContent?.startsWith(name))!;
}

function textWithout(element: Element, selector: string): string {
    const copy = element.cloneNode(true) as Element;
    copy.querySelectorAll(selector).forEach((hidden) => hidden.remove());

    return copy.textContent ?? '';
}

/* What a person sees in each open tooltip. */
function tooltips(): string[] {
    return [...document.querySelectorAll('[role="tooltip"]')].map((tooltip) => textWithout(tooltip, '.sr-only'));
}

async function hover(element: HTMLElement): Promise<void> {
    await act(async () => {
        element.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
        element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        element.dispatchEvent(new MouseEvent('mouseenter'));
        element.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, movementX: 1 }));
    });

    // The delay every tooltip waits.
    await act(async () => jest.advanceTimersByTime(200));
}

async function press(key: string): Promise<void> {
    const target = document.activeElement === document.body ? document.querySelector('[role="menu"]')! : document.activeElement!;

    await act(async () => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });

    await act(async () => jest.advanceTimersByTime(50));
}

beforeEach(() => {
    jest.useFakeTimers();
    setSystemTime(NOW);
    asked = [];
    picked = [];
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    useUsageStore.getState().forget(SCOPE);
    setSystemTime();
    jest.useRealTimers();
});

test('the row ends in its fullest window, and hovering it shows every window with its time to reset', async () => {
    limits(WORK);
    await draw(ROWS);
    expect(row('Work').textContent).toBe('Work71%');
    expect(row('Work').querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Session, 8% used, Weekly · Claude and GPT, 71% used');
    expect(tooltips()).toEqual([]);

    await hover(row('Work'));
    expect(tooltips()).toEqual(['Session8%4h 3mWeekly · Claude and GPT71%-']);
});

test('a screen reader hears each percent once, and what the time counts to', async () => {
    limits(WORK);
    await draw(ROWS);
    await hover(row('Work'));

    const description = document.getElementById(row('Work').getAttribute('aria-describedby')!)!;
    expect(textWithout(description, '[aria-hidden]')).toBe('SessionResets in 4h 3mWeekly · Claude and GPT');
    expect([...description.querySelectorAll('[role="progressbar"]')].map((bar) => bar.getAttribute('aria-valuetext'))).toEqual([
        '8% used, behind an even pace of 19%',
        '71% used'
    ]);
});

test('a window that resets while the menu is open turns empty without a new read', async () => {
    limits({ ...WORK, windows: [{ ...WORK.windows[0]!, used: 1, resetsAt: NOW + 30_000 }] });
    await draw(ROWS);
    await hover(row('Work'));
    expect(row('Work').textContent).toBe('Work100%');
    expect(tooltips()).toEqual(['Session100%1m']);

    await act(async () => jest.advanceTimersByTime(MINUTE));
    expect(row('Work').textContent).toBe('Work0%');
    expect(row('Work').querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Session, 0% used');
    expect(tooltips()).toEqual(['Session0%-']);
});

test('the arrow keys bring the tooltip of the row they land on', async () => {
    limits({ ...WORK, account: undefined, windows: [WORK.windows[0]!] }, WORK);
    await draw(ROWS);

    await press('ArrowDown');
    expect(document.activeElement).toBe(row('Personal'));
    expect(tooltips()).toEqual(['Session8%4h 3m']);

    await press('ArrowDown');
    expect(document.activeElement).toBe(row('Work'));
    expect(tooltips()).toEqual(['Session8%4h 3mWeekly · Claude and GPT71%-']);
});

test('numbers nobody read for a while show their age on the row and in its tooltip', async () => {
    limits({ ...WORK, checkedAt: NOW - 48 * HOUR });
    await draw(ROWS);
    expect(row('Work').textContent).toBe('Work2d ago71%');

    await hover(row('Work'));
    expect(tooltips()[0]).toStartWith('Last updated · 2d agoMay be out of date');
    expect(tooltips()[0]).toContain('71%');
});

test('after a failed read the row shows no ring, and the tooltip gives the last known numbers with their age', async () => {
    limits({ ...WORK, unavailable: FAILED });
    await draw(ROWS);
    expect(row('Work').textContent).toBe('Work');
    expect(row('Work').querySelector('[role="img"]')).toBeNull();

    await hover(row('Work'));
    expect(tooltips()).toHaveLength(1);
    expect(tooltips()[0]).toStartWith('Could not check the limits. Last known numbers, 5m ago.');
    expect(tooltips()[0]).toContain('71%');
    expect(tooltips()[0]).not.toContain('ENOENT');
});

test('numbers kept after the host did not answer read as last known until new ones come in', async () => {
    limits(WORK);
    await draw(ROWS);
    await hover(row('Work'));

    await act(async () => useUsageStore.getState().failLimits(SCOPE));
    expect(row('Work').textContent).toBe('Work');
    expect(tooltips()[0]).toStartWith('Could not check the limits. Last known numbers, 5m ago.');
    expect(tooltips()[0]).toContain('71%');

    await act(async () => limits(WORK));
    expect(row('Work').textContent).toBe('Work71%');
    expect(tooltips()[0]).not.toContain('Last known numbers');
});

test('an account without numbers says why, and one the host does not read has no tooltip', async () => {
    limits({ ...WORK, windows: [], unavailable: { reason: 'no-subscription', message: null } });
    await draw(ROWS);
    expect(row('Work').textContent).toBe('Work');

    await hover(row('Personal'));
    expect(tooltips()).toEqual([]);

    await hover(row('Work'));
    expect(tooltips()).toEqual(['API key, no plan limits.']);
});

test('the tooltip says the limits are on their way until the host answers', async () => {
    await draw(ROWS);
    await hover(row('Work'));
    expect(tooltips()).toEqual(['Loading limits…']);

    await act(async () => limits(WORK));
    expect(tooltips()[0]).toContain('71%');
});

test('a row that cannot be picked gives its own reason and nothing else', async () => {
    limits(WORK);
    await draw(
        <AccountMenuItem kind="claude" account="work" mark={null} name="Work" disabledReason="Fork the chat first." onClick={() => picked.push('work')} />
    );
    expect(row('Work').getAttribute('aria-disabled')).toBe('true');

    await hover(row('Work'));
    expect(tooltips()).toEqual(['Fork the chat first.']);

    await act(async () => row('Work').click());
    expect(picked).toEqual([]);
});

test('a click picks the row, and typing jumps to a name', async () => {
    limits(WORK);
    await draw(ROWS);
    await press('w');
    expect(document.activeElement).toBe(row('Work'));

    await act(async () => row('Work').click());
    expect(picked).toEqual(['work']);
});

test('typing goes by the name, also with letters in the mark before it', async () => {
    await draw(
        <>
            <AccountMenuItem kind="claude" mark={null} name="Personal" />
            <AccountMenuItem kind="claude" account="work" mark={<span>AB</span>} name="Work" />
        </>
    );
    await press('w');
    expect(document.activeElement?.textContent).toBe('ABWork');
});

test('the limits are read once for all rows, and only with the menu open', async () => {
    await draw(ROWS, false);
    expect(asked).toEqual([]);

    await act(async () => container.querySelector('button')!.click());
    expect(row('Work')).toBeTruthy();
    expect(asked).toEqual(['usage.limits']);
});
