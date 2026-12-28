import { expect, test } from 'bun:test';
import { createPage } from '@adecore/editor/testing';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { TodoItem } from '../../../host/timeline-row';
import { lendPage } from '../../../page-globals.fixture.test';
import { FindRevealContext } from '../find-reveal';
import { TodosRow } from './TodosRow';

interface Drawn {
    host: HTMLElement;
    lines(): string[];
    press(button: 'header' | 'last fold'): Promise<void>;
}

async function draw(
    todos: TodoItem[],
    props: { running?: boolean; finds?: boolean; expanded?: boolean; onToggle?(): void },
    look: (drawn: Drawn) => void | Promise<void>
): Promise<void> {
    const page = createPage();
    const restoreGlobals = lendPage(page);
    const root = createRoot(page.host);
    const { running = false, finds = false, expanded = true, onToggle = () => undefined } = props;

    try {
        await act(async () =>
            root.render(
                <FindRevealContext value={finds ? { itemId: 'list', field: 'output' } : null}>
                    <TodosRow id="list" todos={todos} running={running} expanded={expanded} onToggle={onToggle} />
                </FindRevealContext>
            )
        );

        await look({
            host: page.host,
            lines: () => [...page.host.querySelectorAll('li')].map((line) => line.textContent ?? ''),
            press: async (name) => {
                const button = [...page.host.querySelectorAll('button')].at(name === 'header' ? 0 : -1);
                await act(async () => button!.click());
            }
        });
    } finally {
        await act(async () => root.unmount());
        restoreGlobals();
    }
}

const half: TodoItem[] = [
    { text: 'Parse', state: 'done' },
    { text: 'Test', state: 'active' },
    { text: 'Docs', state: 'open' }
];

test('spins on the step the agent is on, and shows a pause once the turn stopped', async () => {
    await draw(half, { running: true }, ({ host }) => {
        expect(host.querySelectorAll('.text-status-running')).toHaveLength(1);
        expect(host.querySelector('.lucide-circle-pause')).toBeNull();
    });

    await draw(half, { running: false }, ({ host }) => {
        expect(host.querySelector('.text-status-running')).toBeNull();
        expect(host.querySelectorAll('.lucide-circle-pause')).toHaveLength(1);
    });
});

test('a closed list names the step under way in its header alone, which opens it', async () => {
    let toggled = 0;

    await draw(half, { expanded: false, onToggle: () => toggled++ }, async ({ host, lines, press }) => {
        expect(lines()).toEqual([]);
        expect(host.textContent).toContain('Test');
        expect(host.querySelector('button')!.getAttribute('aria-expanded')).toBe('false');
        await press('header');
        expect(toggled).toBe(1);
    });
});

test('a long list opens whole from either of its folds', async () => {
    const long: TodoItem[] = Array.from({ length: 14 }, (_, index) => ({ text: `Step ${index}`, state: index < 9 ? 'done' : index === 9 ? 'active' : 'open' }));

    await draw(long, { running: true }, async ({ lines, press }) => {
        expect(lines()).toHaveLength(5);
        await press('last fold');
        expect(lines()).toHaveLength(14);
    });

    // A hit may be in a step that is folded away.
    await draw(long, { running: true, finds: true }, ({ lines }) => expect(lines()).toHaveLength(14));
});
