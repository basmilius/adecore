import './test-setup.ts';
import { expect, test } from 'bun:test';
import { FakeEditorEngine } from '@adecore/editor/fake';
import { act, createElement } from 'react';
import { EditorLanguage } from './editor-language.ts';
import { LanguagePopups } from './LanguagePopups.tsx';
import type { HoverView } from './popups.ts';
import { ProjectLanguage } from './project-language.ts';
import { inPage, at, range } from './test-support.ts';
import { FakeLanguageService, ManualTimers } from './testing.ts';

class NamedLanguage extends EditorLanguage {
    readonly label = 'named';
}

test('the hover card carries the sections of the app at its foot, and the layer of the app sits over the editor', async () => {
    await inPage(async (page, root) => {
        const project = new ProjectLanguage(new FakeLanguageService());
        const editor = new FakeEditorEngine().mount(page.host, { text: 'const total = 1;', theme: 'light' });
        const language = new NamedLanguage(project, editor, 'file:///work/a.ts', 'typescript', new ManualTimers());
        const footers: Array<{ view: HoverView; label: string }> = [];

        await act(async () =>
            root.render(
                createElement(
                    LanguagePopups<NamedLanguage>,
                    {
                        language,
                        hoverFooter: (view, owner) => {
                            footers.push({ view, label: owner.label });

                            return createElement('div', { 'data-testid': 'footer' }, 'Explain');
                        }
                    },
                    createElement('div', { 'data-testid': 'layer' })
                )
            )
        );

        expect(page.document.querySelector('[data-testid="layer"]')).not.toBeNull();
        expect(page.document.querySelector('[data-testid="footer"]')).toBeNull();

        const view: HoverView = { anchor: at(0, 6), position: at(0, 8), subject: { start: at(0, 6), end: at(0, 11) }, problems: [], info: null };
        await act(async () => language.popups.slot('hover').set(view));

        expect(page.document.querySelector('[data-testid="footer"]')?.textContent).toBe('Explain');
        expect(footers.at(-1)).toEqual({ view, label: 'named' });

        await act(async () => language.popups.slot('hover').set(null));

        expect(page.document.querySelector('[data-testid="footer"]')).toBeNull();

        await act(async () => {
            language.dispose();
            project.dispose();
        });
    });
});

test('a hover card keeps its scroll position, and the card of the next problem starts at its top', async () => {
    await inPage(async (page, root) => {
        const service = new FakeLanguageService();
        const project = new ProjectLanguage(service);
        const editor = new FakeEditorEngine().mount(page.host, { text: 'one\ntwo', theme: 'light' });
        const language = new NamedLanguage(project, editor, 'file:///work/a.ts', 'typescript', new ManualTimers());
        service.report({
            uri: 'file:///work/a.ts',
            source: 'typescript',
            diagnostics: [0, 1].map((line) => ({ range: range(line, 0, 3), message: `problem ${line}` }))
        });
        const card = () => page.document.querySelector('.ade-scroll-viewport')!;

        await act(async () => root.render(createElement(LanguagePopups<NamedLanguage>, { language })));
        await act(async () => language.diagnostics.goToFirst());
        card().scrollTop = 40;
        await act(async () => editor.scroll());

        expect(card().textContent).toContain('problem 0');
        expect(card().scrollTop).toBe(40);

        await act(async () => language.diagnostics.step(1));

        expect(card().textContent).toContain('problem 1');
        expect(card().scrollTop || 0).toBe(0);

        await act(async () => {
            language.dispose();
            project.dispose();
        });
    });
});

test('the rename field leaves the character after the name uncovered', async () => {
    await inPage(async (page, root) => {
        // The page has no selection, and the field selects the name when it opens.
        const inputs = (page.window as unknown as { HTMLInputElement: { prototype: { select?: () => void } } }).HTMLInputElement.prototype;
        inputs.select ??= () => undefined;
        const project = new ProjectLanguage(new FakeLanguageService());
        const editor = new FakeEditorEngine().mount(page.host, { text: 'export function greetAll(names) {}', theme: 'light' });
        const language = new NamedLanguage(project, editor, 'file:///work/a.ts', 'typescript', new ManualTimers());
        await act(async () => root.render(createElement(LanguagePopups<NamedLanguage>, { language })));

        const range = { start: at(0, 16), end: at(0, 24) };

        await act(async () =>
            language.popups.slot('rename').set({
                phase: 'input',
                range,
                original: 'greetAll',
                placeholder: 'greetAll',
                occurrences: null,
                busy: false,
                error: null,
                name: 'greetAll',
                files: [],
                suggestions: []
            })
        );

        const input = page.document.querySelector('input') as HTMLInputElement;
        const start = editor.rectAt(range.start)!;
        const end = editor.rectAt(range.end)!;
        const border = 1;

        expect(Number.parseFloat(input.style.left)).toBe(start.left - border);
        expect(Number.parseFloat(input.style.left) + Number.parseFloat(input.style.minWidth)).toBe(end.left + border);
        expect(input.className).toContain('px-0');

        await act(async () => {
            language.dispose();
            project.dispose();
        });
    });
});
