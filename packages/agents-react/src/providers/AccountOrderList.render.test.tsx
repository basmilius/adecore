import { describe, expect, test } from 'bun:test';
import { createPage } from '@adecore/editor/testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { AccountEntry } from '../agents/accounts';
import { lendPage } from '../page-globals.fixture.test';
import { AccountOrderList } from './AccountOrderList';

function entry(id: string, label: string, enabled = true): AccountEntry {
    return { id, account: { kind: 'claude', label, ...(enabled ? {} : { enabled: false }) }, status: null, isDefault: id === 'claude' };
}

async function render(
    entries: AccountEntry[],
    defaultId: string,
    onReorder: ((ids: string[]) => void) | null
): Promise<{ host: HTMLElement; window: ReturnType<typeof createPage>['window']; done(): void }> {
    const page = createPage();
    const restoreGlobals = lendPage(page);
    const root = createRoot(page.host);

    await act(async () =>
        root.render(
            <AccountOrderList
                entries={entries}
                providerName="Claude Code"
                login="terminal"
                defaultId={defaultId}
                onReorder={onReorder}
                onPickAccount={() => {}}
            />
        )
    );

    return {
        host: page.host,
        window: page.window,
        done: () => {
            act(() => root.unmount());
            restoreGlobals();
        }
    };
}

describe('the order of the accounts', () => {
    test('tags the default account, and Alt+Down moves the focused one', async () => {
        const reordered: string[][] = [];
        const entries = [entry('claude_off', 'Off', false), entry('claude_work', 'Work'), entry('claude', 'Mine')];
        const view = await render(entries, 'claude_work', (ids) => reordered.push(ids));

        try {
            const rows = [...view.host.querySelectorAll('button')];
            expect(rows.map((row) => row.textContent?.includes('Default'))).toEqual([false, true, false]);
            expect(rows[1]?.getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown');
            expect(view.host.querySelectorAll('.lucide-grip-vertical')).toHaveLength(3);

            await act(async () => {
                rows[1]?.dispatchEvent(
                    Object.assign(new view.window.Event('keydown', { bubbles: true, cancelable: true }), { key: 'ArrowDown', altKey: true })
                );
            });

            await act(async () => {
                rows[0]?.dispatchEvent(Object.assign(new view.window.Event('keydown', { bubbles: true, cancelable: true }), { key: 'ArrowUp', altKey: true }));
                rows[2]?.dispatchEvent(Object.assign(new view.window.Event('keydown', { bubbles: true, cancelable: true }), { key: 'ArrowDown' }));
            });

            expect(reordered).toEqual([['claude_off', 'claude', 'claude_work']]);
        } finally {
            view.done();
        }
    });

    test('draws no handles while the machine keeps no order, and no default for one account', async () => {
        const unordered = await render([entry('claude_work', 'Work'), entry('claude', 'Mine')], 'claude', null);

        try {
            expect(unordered.host.querySelector('.lucide-grip-vertical')).toBeNull();
            expect(unordered.host.querySelector('[data-reorder-row]')).toBeNull();
            expect(unordered.host.querySelector('button')?.hasAttribute('aria-keyshortcuts')).toBe(false);
        } finally {
            unordered.done();
        }

        const single = await render([entry('claude', 'Mine')], 'claude', null);

        try {
            expect(single.host.textContent).not.toContain('Default');
        } finally {
            single.done();
        }
    });
});
