import { afterEach, describe, expect, test } from 'bun:test';
import type { ChatQueuedMessage } from '@adecore/agent-contracts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatThreadInfo } from '../../chat-sink';
import { ChatHostProvider, type ChatActions, type ChatHost } from '../../host/host';
import { ChatScopeContext } from '../../scope';
import { testScope } from '../../scope.fixture.test';
import { rememberTasksFolded } from '../preferences';
import { TaskList } from './composer/TaskList';

const scope = testScope('task-list');

const picture = { id: 'att-1', name: 'sketch.png', mime: 'image/png', size: 5, path: '/tmp/sketch.png' };
const notes = { id: 'att-2', name: 'notes.md', mime: 'text/markdown', size: 5, path: '/tmp/notes.md' };

const waiting = (id: string, patch: Partial<ChatQueuedMessage> = {}): ChatQueuedMessage => ({ id, text: `Task ${id}`, createdAt: 1, ...patch });

function infoOf(patch: Partial<ChatThreadInfo> = {}): ChatThreadInfo {
    return {
        chatId: 'chat',
        provider: 'claude',
        status: 'running',
        activeTurnId: 'turn-1',
        queueStarted: [{ id: 'one', turnId: 'turn-1', text: 'Task one', state: 'running' }],
        queue: [waiting('two', { text: '[Image #1] Task two', attachments: [picture, notes] }), waiting('three'), waiting('four')],
        ...patch
    } as unknown as ChatThreadInfo;
}

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    await act(async () => root?.unmount());
    host?.remove();
    root = null;
    rememberTasksFolded(false);
});

async function draw(info: ChatThreadInfo, { orders = true, moved = true }: { orders?: boolean; moved?: boolean } = {}) {
    const calls: unknown[][] = [];

    const record =
        (name: string, answer?: unknown) =>
        async (...args: unknown[]): Promise<unknown> => {
            calls.push([name, ...args]);

            return answer;
        };

    const chatHost: Partial<ChatHost> = {
        actions: {
            sendNow: record('sendNow'),
            unqueue: record('unqueue'),
            moveQueued: record('moveQueued', moved),
            stopQueue: record('stopQueue')
        } as unknown as ChatActions,
        attachments: { useUrl: () => ({ url: 'blob:sketch', failure: null }), read: async () => new Blob([]) },
        useCanOrderQueue: () => orders
    };

    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);

    const render = async (next: ChatThreadInfo): Promise<void> =>
        act(async () =>
            root!.render(
                <ChatHostProvider host={chatHost}>
                    <ChatScopeContext.Provider value={scope}>
                        <TaskList chatId="chat" info={next} takingBack={false} editingId={null} onEdit={(message) => calls.push(['edit', message.id])} />
                    </ChatScopeContext.Provider>
                </ChatHostProvider>
            )
        );

    await render(info);

    const byLabel = (label: string): HTMLElement | null => host!.querySelector<HTMLElement>(`[aria-label="${label}"]`);

    return {
        calls,
        render,
        byLabel,
        rows: () => [...host!.querySelectorAll('li')].map((row) => row.textContent),
        head: () => host!.querySelector<HTMLButtonElement>('button[aria-expanded]')!,
        said: () => [...host!.querySelectorAll('[role="status"]')].map((line) => line.textContent).filter(Boolean),
        press: (element: Element, init: KeyboardEventInit) =>
            act(async () => void element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))),
        click: (element: HTMLElement) => act(async () => element.click())
    };
}

describe('the list of tasks in the composer', () => {
    test('shows what went out with its state, what waits by its number, and the files of each', async () => {
        const list = await draw(
            infoOf({
                queueStarted: [
                    { id: 'zero', turnId: 'turn-0', text: 'Task zero', state: 'done' },
                    { id: 'one', turnId: 'turn-1', text: 'Task one', state: 'running' }
                ]
            })
        );

        expect(list.head().textContent).toContain('2 of 5');
        expect(list.rows()).toEqual(['Task 1, doneTask zero', 'Task 2, runningTask one', '3Image 1 Task twonotes.md', '4Task three', '5Task four']);
        expect(host!.querySelector('img')?.getAttribute('alt')).toBe('sketch.png');
    });

    test('folds to one line that names the next task, and the next list opens as this one was left', async () => {
        const list = await draw(infoOf());
        expect(list.head().getAttribute('aria-expanded')).toBe('true');
        expect(list.head().textContent).not.toContain('Next');
        await list.click(list.head());
        expect(list.head().getAttribute('aria-expanded')).toBe('false');
        expect(host!.querySelector(`#${CSS.escape(list.head().getAttribute('aria-controls')!)}`)?.hasAttribute('hidden')).toBe(true);
        expect(list.head().textContent).toContain('Next: Image 1 Task two');
        await act(async () => root!.unmount());
        const again = await draw(infoOf());
        expect(again.head().getAttribute('aria-expanded')).toBe('false');
    });

    test('Alt with an arrow moves a task, says where it went and keeps the focus on its handle', async () => {
        const list = await draw(infoOf());
        const handle = list.byLabel('Move task 2')!;
        await act(async () => handle.focus());
        await list.press(handle, { key: 'ArrowDown', altKey: true });
        expect(list.calls).toEqual([['moveQueued', 'chat', 'two', 'three']]);
        expect(list.rows().slice(1)).toEqual(['2Task three', '3Image 1 Task twonotes.md', '4Task four']);
        expect(list.said()).toEqual(['Moved to place 3 of 4']);
        expect(document.activeElement?.getAttribute('aria-label')).toBe('Move task 3');

        await list.press(document.activeElement!, { key: 'ArrowUp', altKey: true });
        expect(list.calls.at(-1)).toEqual(['moveQueued', 'chat', 'two', null]);
    });

    test('a task that went out before it could move goes back to where the machine has it', async () => {
        const list = await draw(infoOf(), { moved: false });
        await list.press(list.byLabel('Move task 4')!, { key: 'ArrowUp', altKey: true });
        expect(list.rows().slice(1)).toEqual(['2Image 1 Task twonotes.md', '3Task three', '4Task four']);
    });

    test('pauses after the running task, and goes on', async () => {
        const list = await draw(infoOf());
        await list.click(list.byLabel('Stop after this task')!);
        expect(list.calls).toEqual([['stopQueue', 'chat', true]]);
        await list.render(infoOf({ queueStops: true }));
        expect(list.head().textContent).toContain('Stops after this task');
        await list.click(list.byLabel('Continue with the list')!);
        expect(list.calls.at(-1)).toEqual(['stopQueue', 'chat', false]);
        await list.render(infoOf({ activeTurnId: null, queueStops: true, queuePaused: true }));
        expect(list.head().textContent).toContain('Paused');
    });

    test('says that the agent asked something, with a way to go on, also while it is folded', async () => {
        rememberTasksFolded(true);

        const list = await draw(
            infoOf({
                activeTurnId: null,
                queuePaused: true,
                queueAsked: { turnId: 'turn-1' },
                queueStarted: [{ id: 'one', turnId: 'turn-1', text: 'Task one', state: 'done' }]
            })
        );

        expect(list.said()).toEqual(['Task 1 ended with a question. The list waits for your answer.Continue with task 2']);
        expect(list.rows()[0]).toBe('Task 1, ended with a questionTask one');
        const goOn = [...host!.querySelectorAll('button')].find((button) => button.textContent === 'Continue with task 2')!;
        await list.click(goOn);
        expect(list.calls).toEqual([['sendNow', 'chat', 'two']]);
    });

    test('offers no order and no pause on a machine that knows neither, and all the rest', async () => {
        const list = await draw(infoOf({ queueStarted: undefined }), { orders: false });
        expect(list.head().textContent).toContain('3 waiting');
        expect(list.byLabel('Move task 1')).toBeNull();
        expect(list.byLabel('Stop after this task')).toBeNull();
        await list.press(list.byLabel('Edit task 1')!, { key: 'ArrowDown', altKey: true });
        await list.click(list.byLabel('Edit task 1')!);
        await list.click(list.byLabel('Send task 2 now')!);
        await list.click(list.byLabel('Remove task 3')!);
        expect(list.calls).toEqual([
            ['edit', 'two'],
            ['sendNow', 'chat', 'three'],
            ['unqueue', 'chat', 'four']
        ]);
    });

    test('a task that quotes reads as its first answer, and as its question while it has none', async () => {
        const text = '> Which port?\n\nKeep it.';

        const list = await draw(
            infoOf({
                queue: [
                    waiting('two', { text, quotes: [{ from: 0, to: 13, answer: { from: 15, to: 23 } }] }),
                    waiting('three', { text, quotes: [{ from: 0, to: 13 }] })
                ]
            })
        );

        expect(list.rows().slice(1)).toEqual(['2Keep it.', '3Which port?']);
    });

    test('a message sent into the turn is no task, and the list says nothing of it', async () => {
        const list = await draw(infoOf({ queue: [waiting('aside', { steering: true }), waiting('two')] }));
        expect(list.head().textContent).toContain('1 of 2');
        expect(list.rows()).toHaveLength(2);
        expect(list.said()).toEqual([]);
        expect(host!.textContent).not.toContain('Task aside');
    });
});
