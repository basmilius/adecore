import type { EditSource } from './edit-source.ts';
import type { DocumentLine } from './rope.ts';
import type { Selection } from './types.ts';

export function whitespaceOf(text: string): string {
    return /^[\t ]*/.exec(text)![0];
}

/* The offset of the first character of a line that is not indentation. */
export function textStart(line: DocumentLine): number {
    return line.start + (line.text.length - line.text.trimStart().length);
}

export function isBlank(text: string): boolean {
    return text.trim() === '';
}

/* Indentation `width` columns wide, in tabs as far as they reach when spaces are off. */
export function indentText(width: number, options: { tabSize: number; insertSpaces: boolean }): string {
    if (options.insertSpaces) {
        return ' '.repeat(width);
    }

    return '\t'.repeat(Math.floor(width / options.tabSize)) + ' '.repeat(width % options.tabSize);
}

export function rangeOf(selection: Selection): { from: number; to: number } {
    return { from: Math.min(selection.anchor, selection.head), to: Math.max(selection.anchor, selection.head) };
}

/* The lines a selection touches; one that ends at the start of a line does not touch it. */
export function touchedLines(source: EditSource, from: number, to: number): { first: number; last: number } {
    const first = source.lineAt(from);
    const last = source.lineAt(to);

    return { first, last: last > first && source.line(last).start === to ? last - 1 : last };
}

/* The numbers from `first` through `last`, none when `last` comes first. */
export function lineNumbers(first: number, last: number): number[] {
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => first + index);
}
