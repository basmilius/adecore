import { expect, test } from 'bun:test';
import { FakeEditorEngine } from '@adecore/editor/fake';
import { WorkerPoolContext } from '@pierre/diffs/react';
import { act, type ContextType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatHostProvider } from '../../../host/host';
import EditDiff from '../EditDiff';
import { CODE, mounted, setHost } from './diff-harness.fixture.test';
import { LegacyDiffPool } from './LegacyDiffPool';
import LegacyUnifiedDiff from './LegacyUnifiedDiff';
// Loaded up front: through the compile preload a lazy module lands only after the act that drew it.
import './EditorEditDiff';

class FakeWorker extends EventTarget {
    terminated = false;

    postMessage(request: { id: string; type: string }) {
        queueMicrotask(() =>
            this.dispatchEvent(
                new MessageEvent('message', {
                    data: {
                        type: 'success',
                        requestType: request.type,
                        id: request.id,
                        sentAt: 0
                    }
                })
            )
        );
    }

    terminate() {
        this.terminated = true;
    }
}

function workers() {
    const created: FakeWorker[] = [];
    let ready!: () => void;

    const started = new Promise<void>((resolve) => {
        ready = resolve;
    });

    const factory = () => {
        const worker = new FakeWorker();
        created.push(worker);

        if (created.length === 2) {
            ready();
        }

        return worker as unknown as Worker;
    };

    return { created, factory, started };
}

test('the first legacy pool starts workers and a full unmount terminates them before remount', async () => {
    await mounted(async (_page, root) => {
        const first = workers();
        setHost({ code: { ...CODE, legacyDiffWorker: first.factory } });
        await act(async () => root.render(<LegacyDiffPool>Review</LegacyDiffPool>));
        await act(async () => first.started);
        expect(first.created).toHaveLength(2);
        await act(async () => root.render(null));
        expect(first.created.every((worker) => worker.terminated)).toBe(true);
        const second = workers();
        setHost({ code: { ...CODE, legacyDiffWorker: second.factory } });
        await act(async () => root.render(<LegacyDiffPool>Review</LegacyDiffPool>));
        await act(async () => second.started);
        expect(second.created).toHaveLength(2);
        expect(second.created.every((worker) => worker.terminated)).toBe(false);
    });
});

test('an enclosing pool takes precedence over the host worker factory', async () => {
    await mounted(async (page, root) => {
        const worker = workers();
        setHost({ code: { ...CODE, legacyDiffWorker: worker.factory } });

        await act(async () =>
            root.render(
                <WorkerPoolContext value={{} as NonNullable<ContextType<typeof WorkerPoolContext>>}>
                    <LegacyDiffPool>Outer pool</LegacyDiffPool>
                </WorkerPoolContext>
            )
        );

        expect(worker.created).toHaveLength(0);
        expect(page.host.textContent).toBe('Outer pool');
    });
});

test('a host without a legacy factory renders children without a pool', async () => {
    await mounted(async (page, root) => {
        setHost({ code: { ...CODE, legacyDiffWorker: undefined } });
        await act(async () => root.render(<LegacyDiffPool>No pool</LegacyDiffPool>));
        expect(page.host.textContent).toBe('No pool');
    });
});

test('a headerless legacy patch gets its file header also when it adds a line that starts with "++ "', async () => {
    const html = renderToStaticMarkup(
        <ChatHostProvider host={{ code: CODE }}>
            <LegacyUnifiedDiff change={{ path: 'loop.c', kind: 'update', diff: '@@ -1,1 +1,2 @@\n a\n+++ i;\n' }} />
        </ChatHostProvider>
    );

    expect(html).toContain('diffs-container');
});

test('an editor diff leaves the legacy worker factory idle', async () => {
    await mounted(async (_page, root) => {
        const worker = workers();
        const engine = new FakeEditorEngine();
        setHost({ code: { ...CODE, legacyDiffWorker: worker.factory, editor: async () => engine } });
        await act(async () => root.render(<EditDiff change={{ path: 'edit.ts', before: 'old', after: 'new' }} />));
        expect(engine.editors).toHaveLength(1);
        expect(worker.created).toHaveLength(0);
    });
});
