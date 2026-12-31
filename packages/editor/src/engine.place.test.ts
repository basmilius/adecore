import { afterEach, describe, expect, jest, spyOn, test } from 'bun:test';
import { createSmartEditorEngine } from './engine.ts';
import { RowPainter } from './paint.ts';
import { createPage } from './testing.ts';
import type { Editor, EditorCodeVision, EditorOptions, EditorViewState, EditorWidget } from './types.ts';

const TEXT = Array.from({ length: 80 }, (_, index) => `function call${index}() {\n    one();\n    two(${'argument, '.repeat(index % 7)});\n}`).join('\n');
/* The height of a view the page has no size for. */
const VIEW_HEIGHT = 400;
const FOLDS = { collapsed: [{ startLine: 4, endLine: 7 }], custom: [] };

afterEach(() => {
    jest.restoreAllMocks();
});

interface Opened {
    editor: Editor;
    viewport: HTMLElement;
    /* The lines on the page with where they stand. */
    drawn(): string[];
    runFrames(): void;
}

/* An editor on a page whose frames wait until the test runs them. */
function open(options: Partial<EditorOptions> = {}, setUp?: (page: ReturnType<typeof createPage>) => void): Opened {
    const page = createPage();
    setUp?.(page);
    const frames = new Map<number, FrameRequestCallback>();
    let next = 0;

    const scoped = new Proxy(page.window, {
        get: (target, key) => {
            if (key === 'requestAnimationFrame') {
                return (callback: FrameRequestCallback) => {
                    frames.set(++next, callback);

                    return next;
                };
            }

            return key === 'cancelAnimationFrame' ? (frame: number) => frames.delete(frame) : Reflect.get(target, key);
        }
    });

    Object.defineProperty(page.document, 'defaultView', { value: scoped });
    const editor = createSmartEditorEngine({ tokenizer: () => new Promise(() => {}) }).mount(page.host, {
        text: TEXT,
        language: 'typescript',
        theme: 'dark',
        ...options
    });

    return {
        editor,
        viewport: page.host.querySelector('.se-viewport') as HTMLElement,
        drawn: () =>
            [...page.host.querySelectorAll<HTMLElement>('.se-line')].map((line) => `${line.dataset.line} ${line.style.top} ${line.textContent}`).sort(),
        runFrames: () => {
            const due = [...frames.values()];
            frames.clear();
            due.forEach((callback) => callback(0));
        }
    };
}

/* Lets the draw that waits for the end of the task, and the frames asked for, happen. */
async function settle(opened: Opened): Promise<void> {
    await Promise.resolve();
    opened.runFrames();
}

test.each([
    ['folds, cursor and scroll position', { folds: FOLDS, line: 30, column: 2, scrollTop: 900 }],
    ['the same with wrapped lines', { folds: FOLDS, line: 30, column: 2, scrollTop: 900, wrap: true }],
    ['folds and a line to show', { folds: FOLDS, line: 200 }],
    ['default folds', { foldDefaults: ['function-body'] as const, scrollTop: 0 }],
    ['nothing', {}]
])('opening with %s draws once', async (_name, options) => {
    const paint = spyOn(RowPainter.prototype, 'paint');
    const opened = open(options);
    await settle(opened);

    expect(paint).toHaveBeenCalledTimes(1);

    opened.editor.dispose();
});

test('a scroll position is drawn before the host gets the editor', () => {
    const opened = open({ scrollTop: 2000 });

    expect(opened.drawn().some((line) => line.startsWith('100 '))).toBe(true);

    opened.editor.dispose();
});

test('settings an editor has already draw nothing', async () => {
    const opened = open({ wrap: true, guides: true, rightMargin: 100, label: 'File', readOnly: false, scrollTop: 0 });
    await settle(opened);
    const paint = spyOn(RowPainter.prototype, 'paint');
    const { editor } = opened;
    editor.setWrap(true);
    editor.setGuides(true);
    editor.setStickyScroll?.(true);
    editor.setWhitespace(false);
    editor.setRightMargin(100);
    editor.setFoldOutline('hover');
    editor.setLabel('File');
    editor.setReadOnly(false);
    await settle(opened);

    expect(paint).not.toHaveBeenCalled();

    editor.setRightMargin(120);
    await settle(opened);

    expect(paint).toHaveBeenCalledTimes(1);

    editor.dispose();
});

test('where an editor is follows a scroll, a reveal, a scroll on its way and an edit above', async () => {
    const opened = open();
    const { editor, viewport } = opened;
    const kept = (): number => editor.getViewState!().scrollTop;
    await settle(opened);
    viewport.scrollTop = 640;
    viewport.dispatchEvent(new (viewport.ownerDocument.defaultView as Window & typeof globalThis).Event('scroll'));

    expect(kept()).toBe(640);

    editor.setScrollTop(1200);

    expect(kept()).toBe(1200);

    editor.applyEdits([{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: 'new\nlines\n' }]);

    expect(kept()).toBe(1240);
    expect(kept()).toBe(viewport.scrollTop);

    editor.revealLine(20);

    expect(viewport.scrollTop).toBe(1240);
    expect(kept()).toBe(editor.getScrollTop());
    expect(kept()).toBeLessThan(1240);

    editor.dispose();
});

test('closing reads no size and no scroll position off the page', async () => {
    const opened = open({ folds: FOLDS, line: 30, column: 2, scrollTop: 900 });
    await settle(opened);
    const reads: string[] = [];

    for (const name of ['scrollTop', 'scrollLeft', 'clientWidth', 'clientHeight', 'offsetWidth', 'offsetHeight', 'scrollHeight', 'getBoundingClientRect']) {
        Object.defineProperty(opened.viewport, name, {
            configurable: true,
            get: () => {
                reads.push(name);

                return 0;
            }
        });
    }

    expect(opened.editor.getViewState!()).toEqual({ scrollTop: 900, top: { line: 49, offset: 0 }, line: 30, column: 2, folds: FOLDS });

    opened.editor.dispose();

    expect(reads).toEqual([]);
});

test.each([false, true])('coming back shows the same lines in the same place, wrapped: %p', async (wrap) => {
    const before = open({ wrap });
    await settle(before);
    before.editor.setFolds(FOLDS);
    before.editor.setCaret({ line: 40, character: 3 });
    before.editor.setScrollTop(1111);
    await settle(before);
    const state = before.editor.getViewState!();
    const lines = before.drawn();
    before.editor.dispose();
    const after = open({ wrap, ...state });
    await settle(after);

    expect(state).toEqual({ scrollTop: 1111, top: { line: 59, offset: 11 }, line: 41, column: 4, folds: FOLDS });
    expect(after.editor.getViewState!()).toEqual(state);
    expect(after.viewport.scrollTop).toBe(1111);
    expect(after.drawn()).toEqual(lines);

    after.editor.dispose();
});

/* A row above every fourth line, which is every function of the text. */
const LENSES: EditorCodeVision[] = Array.from({ length: 80 }, (_, index) => ({
    id: `call${index}`,
    line: index * 4,
    entries: [{ id: 'usages', text: 'No usages', activate: () => undefined }]
}));

/* How far a zero-based line stands from the top of the view, by where the page has it; null when it is not drawn. */
function distanceOf(opened: Opened, line: number): number | null {
    const found = opened.drawn().find((entry) => entry.startsWith(`${line} `));

    return found === undefined ? null : Number.parseFloat(found.split(' ')[1]!) - opened.viewport.scrollTop;
}

/* Lets a page scroll no further than its content is tall, as a browser does; for the page made last, until the next one. */
function limitScroll(page: ReturnType<typeof createPage>): void {
    const { prototype } = page.window.HTMLElement;
    const tops = new WeakMap<HTMLElement, number>();

    Object.defineProperty(prototype, 'scrollTop', {
        configurable: true,
        get: function (this: HTMLElement) {
            return tops.get(this) ?? 0;
        },
        set: function (this: HTMLElement, next: number) {
            const height = Number.parseFloat(this.querySelector<HTMLElement>('.se-content')?.style.height || '0');
            tops.set(this, Math.min(Math.max(0, next), Math.max(0, height - (this.clientHeight || VIEW_HEIGHT))));
        }
    });
}

function scrollBy(opened: Opened, distance: number): void {
    const { viewport } = opened;
    viewport.scrollTop += distance;
    viewport.dispatchEvent(new (viewport.ownerDocument.defaultView as Window & typeof globalThis).Event('scroll'));
}

/* Leaves an editor with its rows above the functions at a scroll position, and hands over what a host keeps of it. */
async function leaveAt(
    scrollTop: number,
    options: Partial<EditorOptions> = {}
): Promise<{ state: EditorViewState; distance: (line: number) => number | null }> {
    const before = open(options);
    before.editor.setCodeVision(LENSES);
    await settle(before);
    before.editor.setScrollTop(scrollTop);
    await settle(before);
    const state = before.editor.getViewState!();
    const distances = new Map(before.drawn().map((entry) => [Number(entry.split(' ')[0]), distanceOf(before, Number(entry.split(' ')[0]))]));
    before.editor.dispose();

    return { state, distance: (line) => distances.get(line) ?? null };
}

describe.each([false, true])('coming back to a file with rows above its functions, wrapped: %p', (wrap) => {
    test('opens on the line it was left at before the rows are there, and stays on it as they arrive', async () => {
        // Line 126 stands under 32 rows.
        const { state, distance } = await leaveAt((125 + 32) * 20 + 7, { wrap });

        if (!wrap) {
            expect(distance(125)).toBe(-7);
        }

        const after = open({ wrap, ...state });

        expect(distanceOf(after, 125)).toBe(distance(125));

        await settle(after);
        after.editor.setCodeVision(LENSES);
        await settle(after);

        expect(distanceOf(after, 125)).toBe(distance(125));
        expect(distanceOf(after, 130)).toBe(distance(130));
        expect(after.editor.getViewState!()).toEqual(state);

        after.editor.dispose();
    });
});

test('a view left halfway a row above a function comes back there once the row does', async () => {
    // Line 128 is a function, its row starts at (128 + 32) * 20.
    const { state, distance } = await leaveAt((128 + 32) * 20 + 5);

    expect(distance(128)).toBe(15);

    const after = open(state);

    expect(distanceOf(after, 128)).toBe(15);

    after.editor.setCodeVision(LENSES);
    await settle(after);

    expect(distanceOf(after, 128)).toBe(15);

    after.editor.dispose();
});

test('a view left before the rows arrive is kept where it was opened', async () => {
    const { state } = await leaveAt((128 + 32) * 20 + 5);
    const between = open(state);
    await settle(between);
    const again = between.editor.getViewState!();
    between.editor.dispose();

    expect(again.top).toEqual(state.top!);
});

test('the end of a file comes back where it was, though it is shorter until the rows arrive', async () => {
    const { state, distance } = await leaveAt(400 * 20 + 8 - VIEW_HEIGHT);
    const after = open(state, limitScroll);
    await settle(after);
    after.editor.setCodeVision(LENSES);
    await settle(after);

    expect(distanceOf(after, 319)).toBe(distance(319));

    after.editor.dispose();
});

test('the end of a file comes back where it was once a bar under the editor takes some of its height', async () => {
    const { state, distance } = await leaveAt(400 * 20 + 8 - 300);
    const after = open(state, limitScroll);
    after.editor.setCodeVision(LENSES);
    await settle(after);

    expect(after.viewport.scrollTop).toBe(400 * 20 + 8 - VIEW_HEIGHT);

    Object.defineProperty(after.viewport, 'clientHeight', { configurable: true, value: 300 });
    after.editor.setRightMargin(100);
    await settle(after);

    expect(distanceOf(after, 319)).toBe(distance(319));

    after.editor.dispose();
});

function block(line: number, placement: 'above' | 'below'): EditorWidget {
    return { id: 'block', line, placement, height: 200, fixed: true, render: () => undefined };
}

test.each(['above', 'below'] as const)(
    'a view left halfway a tall block %s its line comes back there with the block, also on the last line',
    async (placement) => {
        const line = placement === 'below' ? 319 : 200;
        const before = open();
        before.editor.setWidgets([block(line, placement)]);
        await settle(before);
        before.editor.setScrollTop(placement === 'below' ? line * 20 + 100 : line * 20 + 50);
        await settle(before);
        const state = before.editor.getViewState!();
        const top = before.viewport.scrollTop;
        before.editor.dispose();

        const after = open(state);
        after.editor.setWidgets([block(line, placement)]);
        await settle(after);

        expect(after.viewport.scrollTop).toBe(top);

        after.editor.dispose();
    }
);

test('a view left halfway a tall block that is gone opens on the line the block was at', async () => {
    const before = open();
    before.editor.setWidgets([block(200, 'above')]);
    await settle(before);
    before.editor.setScrollTop(200 * 20 + 50);
    await settle(before);
    const state = before.editor.getViewState!();
    before.editor.dispose();

    const after = open(state);
    await settle(after);

    expect(distanceOf(after, 200)).toBe(0);

    after.editor.dispose();
});

test('a line stays where it is when rows arrive with the view at the end of the file', async () => {
    const opened = open({ scrollTop: 320 * 20 + 8 - VIEW_HEIGHT }, limitScroll);
    await settle(opened);
    const top = Math.floor(opened.viewport.scrollTop / 20) + 1;
    const before = distanceOf(opened, top - 1);
    opened.editor.setCodeVision(LENSES);
    await settle(opened);

    expect(distanceOf(opened, top - 1)).toBe(before);

    opened.editor.dispose();
});

test('a person who scrolled keeps the line they scrolled to as the rows arrive', async () => {
    const { state } = await leaveAt((125 + 32) * 20 + 7);
    const after = open(state);
    await settle(after);
    scrollBy(after, 200);
    await settle(after);
    const before = distanceOf(after, 135);
    after.editor.setCodeVision(LENSES);
    await settle(after);

    expect(distanceOf(after, 135)).toBe(before);

    after.editor.dispose();
});

test('a file left at its top opens at its top, with the row above its first line in view', async () => {
    const { state } = await leaveAt(0);
    const after = open(state);
    await settle(after);
    after.editor.setCodeVision(LENSES);
    await settle(after);

    expect(after.viewport.scrollTop).toBe(0);

    after.editor.dispose();
});

test('a scroll position alone opens in pixels as before', () => {
    const opened = open({ scrollTop: 1111 });

    expect(opened.viewport.scrollTop).toBe(1111);

    opened.editor.dispose();
});

test('an edit above a view halfway a row above a function leaves the text where it is', async () => {
    const opened = open();
    opened.editor.setCodeVision(LENSES);
    await settle(opened);
    opened.editor.setScrollTop((128 + 32) * 20 + 5);
    await settle(opened);
    opened.editor.applyEdits([{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, text: 'new\n' }]);
    await settle(opened);

    expect(distanceOf(opened, 129)).toBe(15);

    opened.editor.dispose();
});

test('a fold that arrives over the line at the top puts its own first line there', async () => {
    const opened = open({ scrollTop: 126 * 20 });
    await settle(opened);
    opened.editor.setFolds({ collapsed: [{ startLine: 124, endLine: 127 }], custom: [] });
    await settle(opened);

    expect(distanceOf(opened, 124)).toBe(0);

    opened.editor.dispose();
});
