import type { RangeBlock } from './aggregates.ts';

export interface PasteWrite {
    readonly row: number;
    readonly column: number;
    readonly text: string;
}

/* Text as a spreadsheet copies it: a line per row, a tab between cells, and a field with a tab, line break or quote in double quotes. */
export const parsePasted = (text: string): string[][] => {
    const lines: string[][] = [];
    let line: string[] = [];
    let field = '';
    let quoted = false;
    let index = 0;

    while (index < text.length) {
        const character = text[index]!;

        if (quoted) {
            if (character === '"' && text[index + 1] === '"') {
                field += '"';
                index++;
            } else if (character === '"') {
                quoted = false;
            } else {
                field += character;
            }
        } else if (character === '"' && field === '') {
            quoted = true;
        } else if (character === '\t') {
            line.push(field);
            field = '';
        } else if (character === '\n' || character === '\r') {
            if (character === '\r' && text[index + 1] === '\n') {
                index++;
            }

            line.push(field);
            lines.push(line);
            line = [];
            field = '';
        } else {
            field += character;
        }

        index++;
    }

    if (field !== '' || line.length > 0) {
        line.push(field);
        lines.push(line);
    }

    return lines;
};

/*
 * What a paste writes into a block. One cell takes the text whole, line breaks and all. A block of several
 * cells takes a line per row from the top, and a line's cells across its columns; a single line or a single
 * value repeats over every row or column, and what is left over on either side stays as it was.
 */
export const pasteWrites = (text: string, block: RangeBlock): PasteWrite[] => {
    const [first] = block.columns;

    if (first === undefined || text === '') {
        return [];
    }

    if (block.top === block.bottom && block.columns.length === 1) {
        return [{ row: block.top, column: first, text }];
    }

    const lines = parsePasted(text);
    const writes: PasteWrite[] = [];

    for (let row = block.top; row <= block.bottom; row++) {
        const line = lines.length === 1 ? lines[0] : lines[row - block.top];

        if (line === undefined) {
            break;
        }

        block.columns.forEach((column, offset) => {
            const cell = line.length === 1 ? line[0] : line[offset];

            if (cell !== undefined) {
                writes.push({ row, column, text: cell });
            }
        });
    }

    return writes;
};
