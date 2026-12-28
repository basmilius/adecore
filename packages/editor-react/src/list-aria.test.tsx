import './test-setup.ts';
import { expect, test } from 'bun:test';
import { FakeEditor } from '@adecore/editor/fake';
import { act, createElement } from 'react';
import { CompletionPopup } from './CompletionPopup.tsx';
import type { EditorLanguage } from './editor-language.ts';
import { PickPopup } from './PickPopup.tsx';
import type { CompletionView, PickView } from './popups.ts';
import { inPage } from './test-support.ts';

const rect = { left: 0, top: 0, right: 8, bottom: 16 };

function row(label: string) {
    return { label, kind: undefined, detail: '', description: '', matches: [], deprecated: false };
}

test('the suggestions list is what the input points at, and the active option follows', async () => {
    await inPage(async (page, root) => {
        const editor = new FakeEditor(page.host, { text: 'fo' } as never);
        const language = { editor, shortcuts: { triggerCompletion: null }, completion: { accept: () => Promise.resolve() } } as unknown as EditorLanguage;

        const view = (active: number): CompletionView => ({
            anchor: { line: 0, character: 0 },
            rows: [row('foo'), row('food'), row('fool')],
            active,
            detailsOpen: false,
            docs: null,
            server: 'ts',
            highlightLanguage: 'typescript'
        });

        await act(async () => root.render(createElement(CompletionPopup, { language, view: view(1), rect })));
        const list = page.document.querySelector('[role="listbox"]')!;
        const options = [...list.querySelectorAll('[role="option"]')];

        expect(editor.inputPopup).toEqual({ controls: list.id, activeDescendant: options[1]!.id });
        expect(new Set(options.map((option) => option.id)).size).toBe(3);

        await act(async () => root.render(createElement(CompletionPopup, { language, view: view(2), rect })));

        expect(editor.inputPopup!.activeDescendant).toBe(options[2]!.id);

        await act(async () => root.render(createElement('div')));

        expect(editor.inputPopup).toBeNull();
    });
});

test('a pick list is what the input points at while it is open', async () => {
    await inPage(async (page, root) => {
        const editor = new FakeEditor(page.host, { text: 'fo' } as never);
        const language = { editor, pick: { choose: () => undefined } } as unknown as EditorLanguage;

        const view: PickView = {
            anchor: { line: 0, character: 0 },
            title: null,
            preview: null,
            query: null,
            chosen: [],
            active: 'b',
            groups: [
                { title: 'One', rows: [{ id: 'a', label: 'A', detail: '' }] },
                { title: 'Two', rows: [{ id: 'b', label: 'B', detail: '' }] }
            ]
        };

        await act(async () => root.render(createElement(PickPopup, { language, view, rect })));
        const list = page.document.querySelector('[role="listbox"]')!;
        const options = [...list.querySelectorAll('[role="option"]')];

        expect(editor.inputPopup).toEqual({ controls: list.id, activeDescendant: options[1]!.id });
        expect(options[0]!.id).not.toBe(options[1]!.id);

        await act(async () => root.render(createElement('div')));

        expect(editor.inputPopup).toBeNull();
    });
});

test('a filtering pick list shows its query, marks the match and the chosen rows, and plain preview lines', async () => {
    await inPage(async (page, root) => {
        const editor = new FakeEditor(page.host, { text: 'fo' } as never);
        const pressed: unknown[] = [];
        const language = { editor, pick: { choose: (...args: unknown[]) => pressed.push(args) } } as unknown as EditorLanguage;

        const view: PickView = {
            anchor: { line: 0, character: 0 },
            title: 'Choose',
            preview: { removed: [], added: ['one', 'two'], note: null, kind: 'text' },
            query: 'et',
            chosen: ['a', 'b'],
            active: 'b',
            groups: [
                {
                    title: null,
                    rows: [
                        { id: 'a', label: 'Beta', detail: '' },
                        { id: 'b', label: 'Zeta', detail: '' }
                    ]
                }
            ]
        };

        await act(async () => root.render(createElement(PickPopup, { language, view, rect })));
        const options = [...page.document.querySelectorAll('[role="option"]')];

        expect(page.document.body.textContent).toContain('et');
        expect([...page.document.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['et', 'et']);
        expect(options.map((option) => option.getAttribute('aria-selected'))).toEqual(['true', 'true']);
        expect(options.map((option) => option.getAttribute('data-chosen'))).toEqual(['true', 'true']);
        expect(page.document.body.textContent).toContain('one');
        expect(page.document.body.textContent).not.toContain('+');

        await act(async () => {
            options[0]!.dispatchEvent(Object.assign(new page.window.Event('click', { bubbles: true }), { metaKey: true }));
        });

        expect(pressed).toEqual([['a', { toggle: true, range: undefined }]]);
    });
});

test('a pick list with mnemonics draws them in a column of their own, and an option is still named by its label', async () => {
    await inPage(async (page, root) => {
        const editor = new FakeEditor(page.host, { text: 'fo' } as never);
        const language = { editor, pick: { choose: () => undefined } } as unknown as EditorLanguage;

        const view: PickView = {
            anchor: { line: 0, character: 0 },
            title: 'Surround With',
            preview: null,
            query: null,
            chosen: [],
            active: 'a',
            groups: [
                {
                    title: null,
                    rows: [
                        { id: 'a', label: 'if', detail: '', mnemonic: '1' },
                        { id: 'b', label: 'while', detail: '' }
                    ]
                }
            ]
        };

        await act(async () => root.render(createElement(PickPopup, { language, view, rect })));
        const options = [...page.document.querySelectorAll('[role="option"]')];

        expect(options.map((option) => option.getAttribute('aria-keyshortcuts'))).toEqual(['1', null]);
        expect(options.map((option) => option.firstElementChild?.textContent)).toEqual(['1', '']);
        expect(options.map((option) => option.firstElementChild?.getAttribute('aria-hidden'))).toEqual(['true', 'true']);
        expect(options.map((option) => option.children[1]?.textContent)).toEqual(['if', 'while']);
    });
});
