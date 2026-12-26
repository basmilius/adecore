import { describe, expect, spyOn, test } from 'bun:test';
import { DocumentModel } from '@adecore/editor-core';
import { createPage } from './testing.ts';
import { SETTINGS, mount, rendered } from './view.fixture.test.ts';
import { EditorView } from './view.ts';

describe('the fold ranges a server hands over', () => {
    test('stay on their text through an edit before them, their first and last line cut where the server said', () => {
        const source = '<?php\nuse App\\A;\nuse App\\B;\nuse App\\C;\n\nfinal class D {}';
        const { host, model, view } = mount(source, { language: 'php' });

        const at = (line: number, column: number) => model.offsetAt({ line, column });

        view.setFoldHints({ ranges: [{ from: at(1, 0), to: at(3, 0), kind: 'imports', head: at(1, 3), tail: at(3, 9) }] });
        model.applyEdits([{ from: at(1, 0), to: at(1, 0), text: '// imports\n' }]);
        view.refreshFolds();
        view.toggleFold(2);
        expect(rendered(host)).toEqual(['0', '1', '2', '5', '6']);
        expect([...host.querySelectorAll('.se-line[data-line="2"] .se-run')].map((run) => run.textContent)).toEqual(['use', ';']);
    });
});

describe('a row of the host', () => {
    test('takes the height the browser measures for it once it is drawn', () => {
        const page = createPage();
        const observed: Element[] = [];

        let measure: (entries: { target: Element }[]) => void = () => {};

        const ResizeObserver = class {
            constructor(callback: (entries: { target: Element }[]) => void) {
                measure = callback;
            }

            observe(element: Element): void {
                observed.push(element);
            }

            unobserve(): void {}

            disconnect(): void {}
        };

        // On this page alone: a LinkeDOM window writes through to the global one, where every later test would find it.
        const scoped = new Proxy(page.window, { get: (target, key) => (key === 'ResizeObserver' ? ResizeObserver : Reflect.get(target, key)) });
        Object.defineProperty(page.document, 'defaultView', { value: scoped });
        const model = new DocumentModel('one\ntwo\nthree');
        const view = new EditorView(page.host, model, SETTINGS);
        view.setBlockWidgets('host', [{ id: 'note', at: 0, placement: 'below', height: 20, render: () => {} }]);
        const before = view.contentHeight;
        const row = observed.find((element) => (element as HTMLElement).dataset.rowKey === 'block:note') as HTMLElement;
        row.getBoundingClientRect = () => ({ height: 70 }) as DOMRect;
        measure([{ target: row }]);
        expect(view.contentHeight).toBe(before + 50);
        expect(page.host.querySelector<HTMLElement>('.se-line[data-line="1"]')!.style.top).toBe('90px');
        view.dispose();
    });
});

/* A view on a page whose animation frames wait until the test runs them, drawn once. */
function mountWithFrames(text: string) {
    const page = createPage();
    const frames: FrameRequestCallback[] = [];

    const scoped = new Proxy(page.window, {
        get: (target, key) => {
            if (key === 'requestAnimationFrame') {
                return (callback: FrameRequestCallback) => frames.push(callback);
            }

            return key === 'cancelAnimationFrame' ? () => {} : Reflect.get(target, key);
        }
    });

    Object.defineProperty(page.document, 'defaultView', { value: scoped });
    const model = new DocumentModel(text);
    const view = new EditorView(page.host, model, SETTINGS);

    const runFrames = (): void => frames.splice(0).forEach((callback) => callback(0));

    runFrames();

    return { page, frames, model, view, runFrames };
}

describe('edits above what is read', () => {
    test('keep the same line on top, also two of them in one frame', () => {
        const { model, view, runFrames } = mountWithFrames(Array.from({ length: 400 }, (_, line) => `line ${line}`).join('\n'));
        view.viewport.scrollTop = 2000;
        view.render();
        model.applyEdits([{ from: 0, to: 0, text: 'new\n'.repeat(10) }]);
        model.applyEdits([{ from: 0, to: 0, text: 'x' }]);
        expect(view.viewport.scrollTop).toBe(2200);
        runFrames();
        expect(view.viewport.scrollTop).toBe(2200);
        view.dispose();
    });
});

describe('an edit that takes a suggestion away', () => {
    test('lays the text out once, with the changes', () => {
        const { model, view } = mountWithFrames('one\ntwo\nthree');
        view.setGhost({ at: 3, text: ' a\nb\nc', accessory: undefined });
        const configure = spyOn(view.layout, 'configure');
        model.applyEdits([{ from: 0, to: 0, text: 'x' }]);
        expect(configure).toHaveBeenCalledTimes(1);
        expect(view.layout.rows.map((row) => row.key)).toEqual(['line:0', 'line:1', 'line:2']);
        view.dispose();
    });

    test('keeps the geometry of the lines below right on a page without frames', () => {
        const { model, view } = mount(Array.from({ length: 12 }, (_, line) => `line ${line}`).join('\n'));
        view.setGhost({ at: 3, text: ' a\nb\nc', accessory: undefined });
        model.applyEdits([{ from: 3, to: 3, text: 'a\nbb\n' }]);
        const last = model.getLine(model.getLineCount() - 1);
        const geometry = view.layout.geometry(view.layout.rows.at(-1) as never);
        expect([geometry.start, geometry.end]).toEqual([last.start, last.end]);
        view.dispose();
    });
});

describe('what a host hands an editor in one go', () => {
    test('draws once, after the code that hands it over', async () => {
        const { page, frames, view } = mountWithFrames('one\ntwo\nthree');
        const render = spyOn(view, 'render');
        view.applySettings();
        view.setLineNumbers((line) => String(line + 10));
        view.setScopeColors(null);
        view.setLenses([]);
        view.setMarkers([]);
        expect(render).not.toHaveBeenCalled();

        await Promise.resolve();

        expect(render).toHaveBeenCalledTimes(1);
        expect(frames).toHaveLength(0);
        expect(page.host.querySelector('.se-line[data-line="0"]')).not.toBeNull();
        view.dispose();
    });
});

describe('a notice', () => {
    test('shows a while and then hides', () => {
        const timers: { callback: () => void; delay: number }[] = [];

        const set = spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void, delay?: number) => {
            timers.push({ callback, delay: delay ?? 0 });

            return 0 as unknown as ReturnType<typeof setTimeout>;
        }) as typeof setTimeout);

        try {
            const { host, view } = mount('one');
            const notice = host.querySelector<HTMLElement>('.se-notice')!;
            view.notify('The file is read only');
            expect(notice.hidden).toBe(false);
            expect(notice.textContent).toBe('The file is read only');
            timers.filter((timer) => timer.delay === 3000).forEach((timer) => timer.callback());
            expect(notice.hidden).toBe(true);
        } finally {
            set.mockRestore();
        }
    });
});
