import { onTestFinished } from 'bun:test';
import type { Editor, EditorPosition, EditorRange } from '@adecore/editor';
import { FakeEditorEngine } from '@adecore/editor/fake';
import { createPage, mountEditor } from '@adecore/editor/testing';
import type { WorkerRequestPort } from '@adecore/editor/worker-client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorLanguage } from './editor-language.ts';
import type { LanguageHost } from './host-types.ts';
import { ProjectLanguage } from './project-language.ts';
import type { SnippetTransformInput, SnippetTransformOutput } from './snippet-transform-protocol.ts';
import { ManualTimers, settle, type FakeLanguageService } from './testing.ts';

export type Page = ReturnType<typeof createPage>;

export function at(line: number, character = 0): EditorPosition {
    return { line, character };
}

export function range(line: number, start: number, end: number): EditorRange {
    return { start: at(line, start), end: at(line, end) };
}

const opened: { dispose(): void }[] = [];

/* Disposes the owners once the running test is over, the last one opened first. */
export function disposeAfterTest(...owners: { dispose(): void }[]): void {
    if (opened.length === 0) {
        onTestFinished(() => {
            for (const owner of opened.splice(0).reverse()) {
                owner.dispose();
            }
        });
    }

    opened.push(...owners);
}

/* The language of a TypeScript document in a fake editor, gone after the test. */
export async function mountLanguage(service: FakeLanguageService, { text, uri, host }: { text: string; uri: string; host?: LanguageHost }) {
    const project = new ProjectLanguage(service, host);
    const editor = new FakeEditorEngine().mount({} as HTMLElement, { text, theme: 'light' });
    const timers = new ManualTimers();
    const language = new EditorLanguage(project, editor, uri, 'typescript', timers);
    disposeAfterTest(project, language);
    await language.document.ready;

    return { project, editor, timers, language };
}

/* The text with a `|` at the caret. */
export function shownWithCaret(editor: Editor): string {
    const caret = editor.offsetAt(editor.getCaret());
    const text = editor.getText();

    return `${text.slice(0, caret)}|${text.slice(caret)}`;
}

/* One key per character, each followed by the pause after which the suggestions open. */
export async function typeWithPauses(type: (text: string) => void, timers: ManualTimers, keys: string): Promise<void> {
    for (const character of keys) {
        type(character);
        await settle();
        timers.advance(80);
        await settle();
    }
}

/* The worker of the snippet transforms, answered by hand. */
export class FakeTransformPort implements WorkerRequestPort {
    private readonly events = new EventTarget();
    readonly messages: SnippetTransformInput[] = [];
    stops = 0;
    addEventListener = this.events.addEventListener.bind(this.events);
    removeEventListener = this.events.removeEventListener.bind(this.events);

    postMessage(message: SnippetTransformInput): void {
        this.messages.push(message);
    }

    terminate(): void {
        this.stops++;
    }

    reply(data: SnippetTransformOutput): void {
        this.events.dispatchEvent(Object.assign(new Event('message'), { data }));
    }

    answer(values: readonly string[]): void {
        this.reply({ type: 'transformed', id: this.messages.at(-1)!.id, values });
    }

    fail(): void {
        this.events.dispatchEvent(Object.assign(new Event('error'), { message: 'cannot load' }));
    }
}

/* Runs `run` with `page` behind the globals React and a portal read, and puts them back after. */
async function withPageGlobals(page: Page, run: () => Promise<void>): Promise<void> {
    const { document, window } = page;
    const { Element, HTMLElement, Node, getComputedStyle } = window;
    // LinkeDOM only has a mouse event as a plain event.
    const scope = { window, document, Element, HTMLElement, Node, getComputedStyle, MouseEvent: window.MouseEvent ?? window.Event };
    // LinkeDOM writes the frame functions a test gives its window into the globals of the process.
    const names = [...Object.keys(scope), 'requestAnimationFrame', 'cancelAnimationFrame'];
    const previous = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));

    for (const [name, value] of Object.entries(scope)) {
        Object.defineProperty(globalThis, name, { value, configurable: true });
    }

    const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousAct = globals.IS_REACT_ACT_ENVIRONMENT;
    globals.IS_REACT_ACT_ENVIRONMENT = true;

    try {
        await run();
    } finally {
        globals.IS_REACT_ACT_ENVIRONMENT = previousAct;

        for (const [index, name] of names.entries()) {
            const descriptor = previous[index];

            if (descriptor === undefined) {
                Reflect.deleteProperty(globalThis, name);
            } else {
                Object.defineProperty(globalThis, name, descriptor);
            }
        }
    }
}

/* Runs `run` with a page of its own as the global window and document, which a portal renders into. */
export async function inPage(run: (page: Page, root: Root) => Promise<void>): Promise<void> {
    const page = createPage();
    // The page has no layout, so nothing scrolls.
    page.window.HTMLElement.prototype.scrollIntoView = () => undefined;

    await withPageGlobals(page, async () => {
        const root = createRoot(page.host);

        try {
            await run(page, root);
        } finally {
            await act(async () => root.unmount());
        }
    });
}

/* A real editor and a React root beside it on one page. */
export function mountBesideEditor(text: string) {
    const mounted = mountEditor({ text });
    const { document, window } = mounted.page;
    // LinkeDOM has no focus: the element that was told to take it is the active one until it leaves the page.
    const focused: { element: Element | null } = { element: null };

    window.HTMLElement.prototype.focus = function () {
        focused.element = this;
    };

    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => (focused.element?.isConnected ? focused.element : document.body) });

    const container = document.createElement('div');
    document.body.append(container);

    return { mounted, container, root: createRoot(container) };
}

/* Runs `run` with the page of `context` as the global one, and takes its root and then its editor down after. */
export async function besideEditor<Context extends ReturnType<typeof mountBesideEditor>>(
    context: Context,
    run: (context: Context) => Promise<void>
): Promise<void> {
    await withPageGlobals(context.mounted.page, async () => {
        try {
            await run(context);
        } finally {
            await act(async () => context.root.unmount());
            context.mounted.editor.dispose();
        }
    });
}
