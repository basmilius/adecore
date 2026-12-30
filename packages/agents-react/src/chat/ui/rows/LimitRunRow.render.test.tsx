import { expect, test } from 'bun:test';
import { createPage } from '@adecore/editor/testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { LimitFailure } from '../../../host/timeline-row';
import { lendPage } from '../../../page-globals.fixture.test';
import type { LimitRow } from '../../logic/limit-run';
import { LimitRunRow } from './LimitRunRow';

async function draw(row: Partial<LimitRow>, look: (host: HTMLElement) => void | Promise<void>, onOpenAgent: (toolUseId: string) => void = () => undefined) {
    const page = createPage();
    const restoreGlobals = lendPage(page);
    const root = createRoot(page.host);

    try {
        await act(async () =>
            root.render(
                <LimitRunRow
                    row={{ kind: 'limit', id: 'limit-1', limit: 'usage', failures: [], expanded: false, toggleIds: ['limit-1'], ...row }}
                    onToggle={() => undefined}
                    onOpenAgent={onOpenAgent}
                />
            )
        );

        await look(page.host);
    } finally {
        await act(async () => root.unmount());
        restoreGlobals();
    }
}

const refused = 'The request failed: rate limit';

const parser = { name: 'Review the parser', startedAt: 5000, status: 'failed' as const };

const failures: LimitFailure[] = [
    { id: 'n1', itemIds: ['n1'], at: 65_000, text: refused, toolUseId: 'a1', agent: parser },
    {
        id: 'n2',
        itemIds: ['n2'],
        at: 66_000,
        text: "You've hit your 5-hour limit",
        agent: parser,
        turn: { id: 't2', kind: 'turn', createdAt: 65_000, turnId: 't2', state: 'error', origin: 'agent', endedAt: 66_000, costUsd: 0 }
    },
    { id: 'n3', itemIds: ['n3'], at: 67_000, text: refused, toolUseId: 'a2' }
];
const known = failures.with(2, { ...failures[2]!, agent: { name: 'Check CI', startedAt: 7000, status: 'failed' } });

test('counts the sub-agents that failed on one line', async () => {
    await draw({ failures: known }, (host) => {
        expect(host.querySelectorAll('button')).toHaveLength(1);
        expect(host.textContent).toContain('Hit the usage limit2 sub-agents failed');
        expect(host.textContent).not.toContain(refused);
    });
});

test('counts requests while a sub-agent goes on, and says no more of it than that', async () => {
    const running = failures.with(0, { ...failures[0]!, agent: { ...parser, status: 'running' } });

    await draw({ failures: running, expanded: true }, (host) => {
        expect(host.textContent).toContain('Hit the usage limit3 requests failed');
        expect(host.textContent).toContain('Review the parsera request failed after 1m');
    });
});

test('gives no duration from a start after the refused request', async () => {
    const again = failures.with(0, { ...failures[0]!, agent: { ...parser, startedAt: 70_000, status: 'done' } });

    await draw({ failures: again, expanded: true }, (host) => {
        expect(host.textContent).toContain('Review the parsera request failed');
        expect(host.textContent).not.toContain('Review the parsera request failed after');
    });
});

test('does not call a sub-agent that was stopped a failed one', async () => {
    const stopped = failures.with(0, { ...failures[0]!, agent: { ...parser, stopped: true } });

    await draw({ failures: stopped, expanded: true }, (host) => expect(host.textContent).toContain('Review the parsera request failed after 1m'));
});

test('opened it names every failure, says each error once and leads to a sub-agent', async () => {
    const opened: string[] = [];

    await draw(
        { failures, expanded: true },
        async (host) => {
            expect(host.textContent).toContain('Review the parserfailed after 1m');
            expect(host.textContent).toContain('This chatcontinued for "Review the parser", failed after 1s');
            expect(host.querySelector('[data-find-field="output"]')?.textContent).toBe(`${refused}\nYou've hit your 5-hour limit`);

            // The one the thread holds no row of has nowhere to lead.
            const buttons = [...host.querySelectorAll('button')];
            expect(buttons).toHaveLength(2);
            expect(buttons.map((button) => button.getAttribute('aria-expanded'))).toEqual(['true', null]);
            await act(async () => buttons[1]!.click());
        },
        (toolUseId) => opened.push(toolUseId)
    );

    expect(opened).toEqual(['a1']);
});

test('says that a request failed and the next one went through', async () => {
    await draw({ limit: 'overload', recovered: true, failures: [{ id: 'n1', itemIds: ['n1'], at: 1000, text: refused }] }, (host) => {
        expect(host.textContent).toContain('1 request failed, the next one went throughModel too busy');
    });
});
