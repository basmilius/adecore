import type { DrawingElement, DrawingFont } from './protocol.ts';

/* A drawing sets its lines the way the app does: a little air, no leading of its own. */
export const LINE_HEIGHT = 1.25;

/* What each font name means outside the app, where the interface tokens do not exist. */
export const DEFAULT_FONT_STACKS: Record<DrawingFont, string> = {
    hand: 'Kalam, "Comic Sans MS", cursive',
    sans: 'system-ui, -apple-system, "Segoe UI", sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, monospace'
};

export type WrittenElement = DrawingElement & { kind: 'text' | 'note' };

/* How much paper a note keeps free around its text, on every side. */
export const NOTE_PADDING = 16;

/* The corners of a sheet of paper, which are never quite square. */
export const NOTE_RADIUS = 8;

/*
 * Where the glyphs of an element sit inside it: a note writes within its padding, a text is its
 * own box. Everything that lays out or measures a text goes through this, so both stay in step.
 */
export function writingFrameOf(element: WrittenElement): { x: number; y: number; w: number } {
    return element.kind === 'note' ? { x: NOTE_PADDING, y: NOTE_PADDING, w: Math.max(1, element.w - NOTE_PADDING * 2) } : { x: 0, y: 0, w: element.w };
}

/* Where every line of an element is anchored along its width, inside the element: its left edge, middle or right edge by `align`. */
export function lineAnchorX(element: WrittenElement): number {
    const frame = writingFrameOf(element);

    return frame.x + (element.align === 'center' ? frame.w / 2 : element.align === 'right' ? frame.w : 0);
}

/* The baseline of the line at `index`, inside the element: 0.8 of the line height below the top of its line. */
export function lineBaselineY(element: WrittenElement, index: number): number {
    return writingFrameOf(element).y + (index + 0.8) * element.size * LINE_HEIGHT;
}

export type MeasureLine = (line: string) => number;

/* A measure for where no font exists, such as on a server: most faces average a glyph a little over half its size wide. */
export function approximateMeasure(size: number, font: DrawingFont | undefined): MeasureLine {
    const glyph = fontOf(font) === 'mono' ? 0.6 : 0.55;

    return (line) => line.length * size * glyph;
}

function wrapParagraph(paragraph: string, maxWidth: number, measure: MeasureLine): string[] {
    const lines: string[] = [];
    let line = '';

    const push = (): void => {
        lines.push(line);
        line = '';
    };

    for (const word of paragraph.split(' ')) {
        const candidate = line === '' ? word : `${line} ${word}`;

        if (measure(candidate) <= maxWidth) {
            line = candidate;

            continue;
        }

        if (line !== '') {
            push();
        }

        if (measure(word) <= maxWidth) {
            line = word;

            continue;
        }

        for (const glyph of word) {
            if (line !== '' && measure(line + glyph) > maxWidth) {
                push();
            }

            line += glyph;
        }
    }

    lines.push(line);

    return lines;
}

export function wrapLines(text: string, maxWidth: number, measure: MeasureLine): string[] {
    return text.split('\n').flatMap((paragraph) => wrapParagraph(paragraph, maxWidth, measure));
}

// An unsized text element follows its content; once sized, its box controls wrapping.
export function linesOf(element: WrittenElement, measure: MeasureLine): string[] {
    if (element.kind === 'note') {
        return wrapLines(element.text, writingFrameOf(element).w, measure);
    }

    return element.sized ? wrapLines(element.text, element.w, measure) : element.text.split('\n');
}

/* Absent means hand: a drawing is written by hand unless it says otherwise. */
export function fontOf(font: DrawingFont | undefined): DrawingFont {
    return font ?? 'hand';
}
