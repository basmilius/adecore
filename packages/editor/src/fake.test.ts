import { describe, expect, test } from 'bun:test';
import { FakeEditorEngine } from './fake.ts';

const element = {} as HTMLElement;

describe('FakeEditorEngine', () => {
    test('mounts an editor with the options it was given', () => {
        const engine = new FakeEditorEngine();

        const editor = engine.mount(element, {
            text: 'a\nb',
            language: 'typescript',
            path: '/repo/src/a.tsx',
            theme: 'dark',
            line: 2,
            column: 3,
            scrollTop: 40
        });

        expect(engine.last).toBe(editor);
        expect(editor.getText()).toBe('a\nb');
        expect(editor.language).toBe('typescript');
        expect(editor.path).toBe('/repo/src/a.tsx');
        expect(editor.theme).toBe('dark');
        expect(editor.revealedLine).toBe(2);
        expect(editor.column).toBe(3);
        expect(editor.scrollTop).toBe(40);
        expect(editor.readOnly).toBe(false);
        expect(editor.wrap).toBe(false);
    });

    test('returns the content height supplied by a test', () => {
        const editor = new FakeEditorEngine().mount(element, { text: '', theme: 'light' });
        editor.contentHeight = 280;
        expect(editor.getContentHeight()).toBe(280);
    });

    test('follows the sticky scroll it is set to', () => {
        const editor = new FakeEditorEngine().mount(element, { text: '', theme: 'light', stickyScroll: false });
        expect(editor.stickyScroll).toBe(false);
        editor.setStickyScroll(true);
        expect(editor.stickyScroll).toBe(true);
    });

    test('starts from what it was mounted with', () => {
        const folds = { collapsed: [{ startLine: 1, endLine: 2 }], custom: [] };

        const editor = new FakeEditorEngine().mount(element, {
            text: 'a\nb\nc',
            theme: 'light',
            guides: false,
            whitespace: true,
            rightMargin: 100,
            foldOutline: 'always',
            folds,
            messages: { fold: 'Vouw' }
        });

        expect(editor.guides).toBe(false);
        expect(editor.whitespace).toBe(true);
        expect(editor.rightMargin).toBe(100);
        expect(editor.foldOutline).toBe('always');
        expect(editor.getFolds()).toEqual(folds);
        expect(editor.messages).toEqual({ fold: 'Vouw' });
    });

    test('draws nothing of the structure of a fragment until a setter turns it on', () => {
        const editor = new FakeEditorEngine().mount(element, { text: '', theme: 'light', partial: true });
        expect([editor.guides, editor.stickyScroll, editor.foldOutline, editor.blocks]).toEqual([false, false, 'off', []]);
        editor.setGuides(true);
        expect(editor.guides).toBe(true);
    });

    test('keeps the smart keys a later call leaves out', () => {
        const editor = new FakeEditorEngine().mount(element, { text: '', theme: 'light', smartKeys: { autoPairQuotes: false } });
        editor.setSmartKeys({ camelHumps: true });
        expect(editor.smartKeys).toEqual({ autoPairQuotes: false, camelHumps: true });
    });

    test('reaches no listener once disposed', () => {
        const editor = new FakeEditorEngine().mount(element, { text: 'a', theme: 'light' });
        const heard: string[] = [];
        const position = { line: 0, character: 0 };

        editor.onClick(() => {
            heard.push('click');

            return true;
        });

        editor.onContextMenu(() => heard.push('menu'));
        editor.onChangeMarkHover(() => heard.push('change'));
        editor.onGutterAction(() => heard.push('action'));
        editor.onGutterMarker(() => heard.push('marker'));
        editor.onFontSizeChange(() => heard.push('size'));
        editor.setGutterAction({ line: 0, label: 'Show' });
        editor.dispose();

        expect(editor.click({ position, mod: false, alt: false, shift: false })).toBe(false);
        editor.openContextMenu({ position, x: 0, y: 0, inSelection: false });
        editor.hoverChangeMark(null);
        editor.pressGutterAction();
        editor.pressGutterMarker('a');
        editor.zoomTo(14);
        expect(heard).toEqual([]);
    });

    test('follows the wrap it is set to', () => {
        const editor = new FakeEditorEngine().mount(element, { text: '', theme: 'light', wrap: true });
        editor.setWrap(false);
        expect(editor.wrap).toBe(false);
    });

    test('reports a typed change and never one set from outside', () => {
        const editor = new FakeEditorEngine().mount(element, { text: 'a', theme: 'light' });
        let changes = 0;

        editor.onChange(() => {
            changes += 1;
        });

        editor.type('ab');
        editor.setText('reloaded');
        expect(changes).toBe(1);
        expect(editor.getText()).toBe('reloaded');
    });

    test('refuses typing while read-only', () => {
        const editor = new FakeEditorEngine().mount(element, { text: 'a', theme: 'light', readOnly: true, readOnlyReason: 'Zoom in to edit' });
        expect(editor.readOnlyReason).toBe('Zoom in to edit');
        let changes = 0;

        editor.onChange(() => {
            changes += 1;
        });

        editor.type('b');
        editor.setReadOnly(false);
        expect(editor.readOnlyReason).toBeUndefined();
        editor.type('c');
        expect(changes).toBe(1);
        expect(editor.getText()).toBe('c');
    });

    test('fires save and blur to whoever still listens', () => {
        const editor = new FakeEditorEngine().mount(element, { text: '', theme: 'light' });
        const heard: string[] = [];
        const stopSaving = editor.onSave(() => heard.push('save'));
        editor.onBlur(() => heard.push('blur'));
        editor.focus();
        editor.save();
        editor.blur();
        stopSaving();
        editor.save();
        expect(heard).toEqual(['save', 'blur']);
        expect(editor.focused).toBe(false);
    });

    test('refuses to be driven after it is disposed', () => {
        const editor = new FakeEditorEngine().mount(element, { text: '', theme: 'light' });
        editor.dispose();
        expect(editor.disposed).toBe(true);
        expect(() => editor.type('a')).toThrow('The editor is disposed');
    });
});

describe('FakeEditor.trackRange', () => {
    const range = (from: number, to: number) => ({ start: { line: 0, character: from }, end: { line: 0, character: to } });

    test('follows an edit before the range and returns null once an edit touches it', () => {
        const editor = new FakeEditorEngine().mount(element, { text: 'alpha beta', theme: 'light' });
        const tracked = editor.trackRange(range(6, 10));
        editor.type('xalpha beta');
        expect(tracked.get()).toEqual(range(7, 11));
        editor.type('xalpha bXta');
        expect(tracked.get()).toBeNull();
    });
});

describe('FakeEditor.setWidgets', () => {
    test('keeps the widgets of each owner apart and answers `widgets` with the default owner', () => {
        const editor = new FakeEditorEngine().mount(element, { text: 'a', theme: 'light' });

        const row = (id: string) => ({ id, line: 0, render: () => undefined });

        editor.setWidgets([row('peek')]);
        editor.setWidgets([row('change')], 'review');
        expect(editor.widgets.map((widget) => widget.id)).toEqual(['peek']);
        expect([...editor.widgetsByOwner.keys()]).toEqual(['default', 'review']);
        editor.setWidgets([], 'review');
        expect([...editor.widgetsByOwner.keys()]).toEqual(['default']);
    });
});

describe('FakeEditor.setGhostText', () => {
    test('holds the suggestion until the text changes', () => {
        const editor = new FakeEditorEngine().mount(element, { text: 'a', theme: 'light' });
        editor.setGhostText({ position: { line: 0, character: 1 }, text: 'bc' });
        expect(editor.ghost?.text).toBe('bc');
        editor.type('ax');
        expect(editor.ghost).toBeNull();
        editor.setGhostText({ position: { line: 0, character: 2 }, text: 'bc' });
        editor.setGhostText(null);
        expect(editor.ghost).toBeNull();
    });

    test('mounts the accessory of each suggestion and disposes it once, as the real editor does', () => {
        const editor = new FakeEditorEngine().mount(element, { text: 'a', theme: 'light' });
        const events: string[] = [];

        const accessory = (name: string) => () => {
            events.push(`mount ${name}`);

            return () => void events.push(`dispose ${name}`);
        };

        editor.setGhostText({ position: { line: 0, character: 1 }, text: 'bc', accessory: accessory('one') });
        editor.setGhostText({ position: { line: 0, character: 1 }, text: 'bd', accessory: accessory('two') });
        editor.type('ax');
        editor.setGhostText({ position: { line: 0, character: 2 }, text: 'bc', accessory: accessory('three') });
        editor.dispose();

        expect(events).toEqual(['mount one', 'dispose one', 'mount two', 'dispose two', 'mount three', 'dispose three']);
    });
});

describe('FakeEditor.setWordSources', () => {
    test('holds the source until it is taken away', () => {
        const editor = new FakeEditorEngine().mount(element, { text: 'a', theme: 'light' });
        const source = () => ['abc'];

        editor.setWordSources(source);

        expect(editor.wordSources).toBe(source);

        editor.setWordSources(null);

        expect(editor.wordSources).toBeNull();
    });
});
