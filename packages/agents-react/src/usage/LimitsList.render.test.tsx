import { expect, test } from 'bun:test';
import type { UsageLimitsProvider, UsageLimitsSnapshot } from '@adecore/agent-contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatScopeContext } from '../scope';
import { testScope } from '../scope.fixture.test';
import { limitGroups } from './limit-groups';
import { LimitCards } from './LimitCards';
import { AccountLimitsList, LimitsList, WindowMeter } from './LimitsList';

const NOW = 1_800_000_000_000;

function entry(id: string, extra: Partial<UsageLimitsProvider> = {}): UsageLimitsProvider {
    return {
        kind: 'claude',
        account: { id, label: id === 'claude' ? 'Own' : 'Work' },
        plan: 'max',
        checkedAt: NOW - 60_000,
        source: 'probe',
        windows: [{ id: 'five_hour', kind: 'session', used: 0.4, durationMs: 18_000_000, resetsAt: NOW + 3_600_000 }],
        cost: null,
        unavailable: null,
        ...extra
    } as UsageLimitsProvider;
}

const failed = { unavailable: { reason: 'failed', message: 'The CLI did not answer' } } as const;

test('a failed read keeps the last numbers with a readable status instead of the technical error', () => {
    const limits: UsageLimitsSnapshot = { providers: [entry('claude', failed)] };
    const html = renderToStaticMarkup(<LimitsList limits={limits} now={NOW} />);

    expect(html).toContain('Last known numbers');
    expect(html).toContain('40%');
    expect(html).toContain('Could not check the limits.');
    expect(html).not.toContain('The CLI did not answer');
});

test('an account row keeps its bars after a failed read without exposing the technical error', () => {
    const snapshot: UsageLimitsSnapshot = { providers: [entry('claude'), entry('work', failed)] };
    const groups = limitGroups(snapshot, null);
    const html = renderToStaticMarkup(<AccountLimitsList groups={groups} now={NOW} folded={new Set()} onFoldedChange={() => {}} />);
    const work = html.slice(html.indexOf('Work'));

    expect(work).toContain('Last known numbers');
    expect(work).toContain('Could not check the limits.');
    expect(work).not.toContain('The CLI did not answer');
    expect(work).toContain('40%');
});

test('a folded account shows no ring after a failed read, only that its numbers are old', () => {
    const groups = limitGroups({ providers: [entry('claude'), entry('work', failed)] }, null);
    const folded = new Set(['claude:claude', 'claude:work']);
    const html = renderToStaticMarkup(<AccountLimitsList groups={groups} now={NOW} folded={folded} onFoldedChange={() => {}} />);

    expect(html.match(/role="img"/g)).toHaveLength(1);
    expect(html.match(/Last known numbers/g)).toHaveLength(1);
    expect(html.slice(html.indexOf('Work'))).toContain('Last known numbers');
});

test('a window past its reset is drawn empty, with no reset time and no pace', () => {
    const spent = entry('claude', { windows: [{ id: 'session', kind: 'session', label: 'Session', used: 1, durationMs: 18_000_000, resetsAt: NOW }] });
    const limits: UsageLimitsSnapshot = { providers: [spent] };
    const groups = limitGroups(limits, null);

    const views = (now: number): string[] => [
        renderToStaticMarkup(<LimitsList limits={limits} now={now} />),
        renderToStaticMarkup(<AccountLimitsList groups={groups} now={now} folded={new Set()} onFoldedChange={() => {}} />),
        renderToStaticMarkup(<AccountLimitsList groups={groups} now={now} folded={new Set(['claude:claude'])} onFoldedChange={() => {}} />),
        renderToStaticMarkup(<WindowMeter window={spent.windows[0]!} now={now} />)
    ];

    for (const html of views(NOW - 60_000)) {
        expect(html).toContain('Session, 100% used');
    }

    for (const html of views(NOW)) {
        expect(html).toContain('Session, 0% used');
        expect(html).not.toContain('100%');
        expect(html).not.toContain('Resets');
        expect(html).not.toContain('even pace');
    }
});

test('after a failed read a window past its reset keeps the use it was last read at, with no reset time and no pace', () => {
    const spent = entry('claude', {
        ...failed,
        windows: [{ id: 'session', kind: 'session', label: 'Session', used: 0.95, durationMs: 18_000_000, resetsAt: NOW - 60_000 }]
    });
    const limits: UsageLimitsSnapshot = { providers: [spent] };
    const groups = limitGroups(limits, null);

    const views = [
        renderToStaticMarkup(<LimitsList limits={limits} now={NOW} />),
        renderToStaticMarkup(<AccountLimitsList groups={groups} now={NOW} folded={new Set()} onFoldedChange={() => {}} />),
        renderToStaticMarkup(
            <ChatScopeContext value={testScope('limits-list-test')}>
                <LimitCards groups={groups} now={NOW} />
            </ChatScopeContext>
        )
    ];

    for (const html of views) {
        expect(html).toContain('Last known numbers');
        expect(html).toContain('Session, 95% used');
        expect(html).not.toContain('Resets');
        expect(html).not.toContain('even pace');
    }
});

test('a folded account shows how old its numbers are once nobody read them for a while', () => {
    const groups = limitGroups({ providers: [entry('claude'), entry('work', { checkedAt: NOW - 2 * 86_400_000 })] }, null);
    const folded = new Set(['claude:claude', 'claude:work']);
    const html = renderToStaticMarkup(<AccountLimitsList groups={groups} now={NOW} folded={folded} onFoldedChange={() => {}} />);

    expect(html.match(/ago/g)).toHaveLength(1);
    expect(html.slice(html.indexOf('Work'))).toContain('2d ago');
});

test('numbers older than ten minutes say they may be out of date', () => {
    const limits: UsageLimitsSnapshot = { providers: [entry('claude', { checkedAt: NOW - 600_000 })] };

    expect(renderToStaticMarkup(<LimitsList limits={limits} now={NOW} />)).toContain('May be out of date');
    expect(renderToStaticMarkup(<LimitsList limits={{ providers: [entry('claude', { checkedAt: NOW - 599_000 })] }} now={NOW} />)).not.toContain(
        'May be out of date'
    );
});
