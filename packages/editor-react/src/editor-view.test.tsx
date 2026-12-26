import './test-setup.ts';
import { expect, spyOn, test } from 'bun:test';
import { createSmartEditorEngine, type Editor } from '@adecore/editor';
import { FakeEditorEngine } from '@adecore/editor/fake';
import { typeInto } from '@adecore/editor/testing';
import { act, createElement } from 'react';
import type { EditorLanguage } from './editor-language.ts';
import { EditorView } from './EditorView.tsx';
import { ProjectLanguage } from './project-language.ts';
import { inPage } from './test-support.ts';
import { FakeLanguageService, ManualTimers } from './testing.ts';

test('the React view mounts the real engine, forwards edits and releases its document on unmount', async () => {
    await inPage(async (page, root) => {
        const service = new FakeLanguageService();
        const project = new ProjectLanguage(service);
        const mounted = { editor: null as Editor | null, ready: null as Promise<void> | null };
        let stopped = false;

        try {
            await act(async () =>
                root.render(
                    createElement(EditorView, {
                        engine: createSmartEditorEngine({ tokenizer: async () => null }),
                        options: { text: 'hello', language: 'typescript', theme: 'light' },
                        project,
                        uri: 'file:///example.ts',
                        languageId: 'typescript',
                        onMount: (editor, language) => {
                            mounted.editor = editor;
                            mounted.ready = language!.document.ready;

                            return () => {
                                stopped = true;
                            };
                        }
                    })
                )
            );

            await mounted.ready;

            expect(page.host.querySelector('.se-editor')).not.toBeNull();
            expect(service.documents.get('file:///example.ts')?.text).toBe('hello');

            await act(async () => typeInto(page.window, page.host.querySelector('textarea')!, '!'));

            expect(mounted.editor!.getText()).toBe('!hello');
            expect(service.documents.get('file:///example.ts')?.text).toBe('!hello');

            await act(async () => root.unmount());
            await Promise.resolve();
            await Promise.resolve();

            expect(stopped).toBe(true);
            expect(service.documents.size).toBe(0);
        } finally {
            project.dispose();
        }
    });
});

test('the view hands its language to the rows the app adds to the context menu', async () => {
    await inPage(async (_page, root) => {
        const project = new ProjectLanguage(new FakeLanguageService());
        const asked: EditorLanguage[] = [];
        let attached: EditorLanguage | null = null;

        try {
            await act(async () =>
                root.render(
                    createElement(EditorView, {
                        engine: createSmartEditorEngine({ tokenizer: async () => null }),
                        options: { text: 'hello', language: 'typescript', theme: 'light' },
                        project,
                        uri: 'file:///example.ts',
                        languageId: 'typescript',
                        onMount: (_editor, language) => {
                            attached = language;
                        },
                        contextMenuItems: (language) => {
                            asked.push(language);

                            return null;
                        }
                    })
                )
            );

            expect(asked).toHaveLength(0);

            await act(async () => attached!.popups.slot('menu').set({ x: 10, y: 20, refactors: [] }));

            expect(asked.length).toBeGreaterThan(0);
            expect(asked.every((language) => language === attached)).toBe(true);
        } finally {
            project.dispose();
        }
    });
});

test('the view lets the host name the fold controls and does not lay the text out a second time', async () => {
    await inPage(async (page, root) => {
        const real = createSmartEditorEngine({ tokenizer: async () => null });
        let relayout: ReturnType<typeof spyOn> | null = null;

        const engine = {
            ...real,
            mount: (...args: Parameters<typeof real.mount>) => {
                const mounted = real.mount(...args);
                relayout = spyOn((mounted as unknown as { view: { applySettings(): void } }).view, 'applySettings');

                return mounted;
            }
        } as typeof real;

        let editor: Editor | null = null;

        try {
            await act(async () =>
                root.render(
                    createElement(EditorView, {
                        engine,
                        options: { text: 'function a() {\n    one();\n}\n', theme: 'light', messages: { fold: 'Host {start} to {end}' } },
                        onMount: (mounted) => {
                            editor = mounted;
                        }
                    })
                )
            );

            (editor as unknown as { view: { refreshFolds(): void } }).view.refreshFolds();

            expect(page.host.querySelector('.se-fold-toggle')!.getAttribute('aria-label')).toBe('Host 1 to 3');
            expect(relayout).toHaveBeenCalledTimes(0);
        } finally {
            (relayout as ReturnType<typeof spyOn> | null)?.mockRestore();
        }
    });
});

test('a new options object or onMount function per render keeps the editor, and only engine, uri and languageId mount it again', async () => {
    await inPage(async (_page, root) => {
        const project = new ProjectLanguage(new FakeLanguageService());
        const engine = new FakeEditorEngine();
        const mount = spyOn(engine, 'mount');
        const timers = new ManualTimers();
        const languages: (EditorLanguage | null)[] = [];

        const render = (props: { engine?: FakeEditorEngine; uri?: string; languageId?: string; theme?: string; wrap?: boolean }) =>
            act(async () =>
                root.render(
                    createElement(EditorView, {
                        engine: props.engine ?? engine,
                        options: { text: 'hello', theme: props.theme ?? 'light', wrap: props.wrap, smartKeys: { autoPairQuotes: false } },
                        project,
                        uri: props.uri ?? 'file:///example.ts',
                        languageId: props.languageId ?? 'typescript',
                        timers,
                        languageOptions: { semanticTokens: { rangeLines: 10 } },
                        onMount: (_editor, language) => {
                            languages.push(language);
                        }
                    })
                )
            );

        try {
            await render({});
            await render({});
            await render({});

            expect(mount).toHaveBeenCalledTimes(1);
            expect(languages).toHaveLength(1);

            const editor = engine.last;
            editor.type('typed');
            await render({ theme: 'dark', wrap: true });

            expect(mount).toHaveBeenCalledTimes(1);
            expect(editor.theme).toBe('dark');
            expect(editor.wrap).toBe(true);
            expect(editor.getText()).toBe('typed');
            expect(editor.disposed).toBe(false);

            await render({ theme: 'dark', wrap: true, uri: 'file:///other.ts' });

            expect(mount).toHaveBeenCalledTimes(2);
            expect(editor.disposed).toBe(true);

            await render({ theme: 'dark', wrap: true, uri: 'file:///other.ts', languageId: 'javascript' });

            expect(mount).toHaveBeenCalledTimes(3);

            const other = new FakeEditorEngine();
            await render({ engine: other, theme: 'dark', wrap: true, uri: 'file:///other.ts', languageId: 'javascript' });

            expect(mount).toHaveBeenCalledTimes(3);
            expect(other.editors).toHaveLength(1);
            expect(other.last.theme).toBe('dark');
            expect(languages).toHaveLength(4);
        } finally {
            mount.mockRestore();
            project.dispose();
        }
    });
});
