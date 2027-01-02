import './test-setup.ts';
import { describe, expect, test } from 'bun:test';
import { at, mountLanguage } from './test-support.ts';
import { FakeLanguageService, settle } from './testing.ts';

const uri = 'file:///work/app/src/a.ts';

async function setup(served = true) {
    const service = new FakeLanguageService();

    if (served) {
        service.respond('textDocument/codeAction', () => [
            { title: 'Extract to constant', kind: 'refactor.extract' },
            { title: 'Fix spelling', kind: 'quickfix' }
        ]);
    }

    const { editor, language } = await mountLanguage(service, { text: 'let value = 1;\nvalue + 1;', uri });

    const asked = () => service.calls.filter((call) => call.method === 'textDocument/codeAction').map((call) => call.params);

    return { editor, language, asked };
}

describe('the context menu', () => {
    test('moves the caret to where it was asked for, opens at the pointer and lists the refactors once the servers say', async () => {
        const { editor, language, asked } = await setup();
        editor.openContextMenu({ position: at(1, 2), inSelection: false, x: 120, y: 80 });

        expect(editor.getCaret()).toEqual(at(1, 2));
        expect(language.popups.slot('menu').get()).toEqual({ x: 120, y: 80, refactors: [] });

        await settle();

        expect(
            language.popups
                .slot('menu')
                .get()
                ?.refactors.map((entry) => entry.action.title)
        ).toEqual(['Extract to constant']);
        expect(asked()[0]).toMatchObject({ context: { only: ['refactor'] } });
    });

    test('leaves the selection alone when the pointer is in it', async () => {
        const { editor, language } = await setup();
        editor.moveCaret(at(0, 3));
        editor.openContextMenu({ position: at(0, 5), inSelection: true, x: 10, y: 10 });

        expect(editor.getCaret()).toEqual(at(0, 3));

        language.contextMenu.close();

        expect(language.popups.slot('menu').get()).toBeNull();
    });

    test('drops a late answer for a menu that has closed', async () => {
        const { editor, language } = await setup();
        editor.openContextMenu({ position: at(0, 1), inSelection: false, x: 1, y: 1 });
        language.contextMenu.close();
        await settle();

        expect(language.popups.slot('menu').get()).toBeNull();
    });

    test('opens without refactors when no server offers code actions', async () => {
        const { editor, language, asked } = await setup(false);
        editor.openContextMenu({ position: at(0, 1), inSelection: false, x: 5, y: 6 });
        await settle();

        expect(language.popups.slot('menu').get()).toEqual({ x: 5, y: 6, refactors: [] });
        expect(asked()).toEqual([]);
    });

    test('pastes at every caret when the browser refuses its own paste', async () => {
        const { editor, language } = await setup();
        const carets = [at(0, 14), at(1, 10)].map((position) => ({ start: position, end: position }));
        editor.setSelections(carets);
        const globals = { document: { execCommand: () => false }, navigator: { clipboard: { readText: () => Promise.resolve('X') } } };
        const previous = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

        for (const [name, value] of Object.entries(globals)) {
            Object.defineProperty(globalThis, name, { value, configurable: true });
        }

        try {
            language.contextMenu.clipboard('paste');
            await settle();
        } finally {
            for (const [name, descriptor] of previous) {
                if (descriptor === undefined) {
                    Reflect.deleteProperty(globalThis, name);
                } else {
                    Object.defineProperty(globalThis, name, descriptor);
                }
            }
        }

        expect(editor.getText()).toBe('let value = 1;X\nvalue + 1;X');
    });

    test('closes when the editor lets go of the document', async () => {
        const { editor, language } = await setup();
        editor.openContextMenu({ position: at(0, 1), inSelection: false, x: 1, y: 1 });
        language.dispose();

        expect(language.popups.slot('menu').get()).toBeNull();
    });
});
