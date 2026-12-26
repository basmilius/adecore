import { expect } from 'bun:test';
import { DocumentModel } from './document.ts';
import type { CommandOptions, EditorCommand } from './types.ts';

/* `¦` marks a caret, which has to be there. */
export function marked(text: string): { text: string; offset: number } {
    const offset = text.indexOf('¦');

    if (offset < 0) {
        throw new Error('Caret marker is missing.');
    }

    return { text: text.replace('¦', ''), offset };
}

/* `¦` marks a caret, `«` and `»` a selection. */
export function parse(source: string): { text: string; selection: { anchor: number; head: number } } {
    const open = source.indexOf('«');
    const close = source.indexOf('»');

    if (open >= 0 && close >= 0) {
        return { text: source.slice(0, open) + source.slice(open + 1, close) + source.slice(close + 1), selection: { anchor: open, head: close - 1 } };
    }

    const { text, offset } = marked(source);

    return { text, selection: { anchor: offset, head: offset } };
}

export function render(model: DocumentModel): string {
    const { anchor, head } = model.getSelections()[0]!;
    const text = model.getText();

    if (anchor === head) {
        return text.slice(0, head) + '¦' + text.slice(head);
    }

    const from = Math.min(anchor, head);
    const to = Math.max(anchor, head);

    return `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`;
}

/* Runs a command on a marked text, in TypeScript unless the options name another language. */
export function run(command: EditorCommand, source: string, expected: string, options: CommandOptions = {}): void {
    const initial = parse(source);
    const model = new DocumentModel(initial.text);
    model.setSelections([initial.selection]);
    model.execute(command, { language: 'typescript', ...options });
    expect(render(model)).toBe(expected);
}
