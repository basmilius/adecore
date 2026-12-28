import type { Editor, EditorEngine, EditorTheme } from '@adecore/editor';
import { parseChord } from '@adecore/editor/keymap';
import { LineActionHost, RowHost } from './row-host.ts';

export interface MountedDiff {
    engine: EditorEngine;
    editor: Editor;
    rows: RowHost;
    actions: LineActionHost;
}

interface DiffSettings {
    theme: EditorTheme;
    wrap: boolean;
    label: string;
}

export function mountDiffEditor(engine: EditorEngine, host: HTMLElement, text: string, { theme, wrap, label }: DiffSettings, rowOwner: string): MountedDiff {
    // Prompt cards use this chord for their primary action; a read-only review has no split-line action.
    const handBack = [parseChord('Mod+Enter')];
    const editor = engine.mount(host, { text, theme, wrap, label, readOnly: true, partial: true, handBack });

    return { engine, editor, rows: new RowHost(editor, rowOwner), actions: new LineActionHost(editor, 'diff-status') };
}

export function applyDiffSettings(editor: Editor, previous: DiffSettings, next: DiffSettings): void {
    if (previous.theme !== next.theme) {
        editor.setTheme(next.theme);
    }

    if (previous.wrap !== next.wrap) {
        editor.setWrap(next.wrap);
    }

    if (previous.label !== next.label) {
        editor.setLabel(next.label);
    }
}
