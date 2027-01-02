import { describe, expect, test } from 'bun:test';
import { formatCopy } from './copy-formats.ts';
import { parsePasted, pasteWrites } from './paste.ts';

describe('parsePasted', () => {
    test('splits lines and tabs, and ignores the line break at the end', () => {
        expect(parsePasted('1\ta\r\n2\tb\n')).toEqual([
            ['1', 'a'],
            ['2', 'b']
        ]);
    });

    test('keeps a quoted field whole, with its tabs, line breaks and doubled quotes', () => {
        expect(parsePasted('"two\nlines\tand tab"\t"say ""hi"""\nx')).toEqual([['two\nlines\tand tab', 'say "hi"'], ['x']]);
    });
});

describe('pasteWrites', () => {
    test('puts the whole text in one cell, line breaks and all', () => {
        expect(pasteWrites('a\nb', { top: 3, bottom: 3, columns: [1] })).toEqual([{ row: 3, column: 1, text: 'a\nb' }]);
    });

    test('spreads a list over the rows of the block, one line per row', () => {
        expect(pasteWrites('a\nb\nc', { top: 2, bottom: 4, columns: [0] })).toEqual([
            { row: 2, column: 0, text: 'a' },
            { row: 3, column: 0, text: 'b' },
            { row: 4, column: 0, text: 'c' }
        ]);
    });

    test('leaves the rows past the end of a short list, and drops the lines past the end of the block', () => {
        expect(pasteWrites('a\nb', { top: 0, bottom: 2, columns: [0] })).toHaveLength(2);
        expect(pasteWrites('a\nb\nc', { top: 0, bottom: 1, columns: [0] })).toHaveLength(2);
    });

    test('repeats a single value over every cell of the block', () => {
        expect(pasteWrites('x', { top: 0, bottom: 1, columns: [2, 4] })).toEqual([
            { row: 0, column: 2, text: 'x' },
            { row: 0, column: 4, text: 'x' },
            { row: 1, column: 2, text: 'x' },
            { row: 1, column: 4, text: 'x' }
        ]);
    });

    test('spreads the cells of a line over the columns of the block', () => {
        expect(pasteWrites('1\ta\n2\tb', { top: 0, bottom: 1, columns: [0, 1] })).toEqual([
            { row: 0, column: 0, text: '1' },
            { row: 0, column: 1, text: 'a' },
            { row: 1, column: 0, text: '2' },
            { row: 1, column: 1, text: 'b' }
        ]);
    });

    test('writes back a copied column that ends in an empty cell', () => {
        const copied = (cells: readonly string[]): string =>
            formatCopy('tsv', { columns: [{ name: 'name', kind: 'text' }], rows: cells.map((cell) => [cell]) });

        for (const cells of [
            ['Ada', ''],
            ['Ada', 'Bob', ''],
            ['', '']
        ]) {
            const writes = pasteWrites(copied(cells), { top: 0, bottom: cells.length - 1, columns: [0] });
            expect(writes.map((write) => write.text)).toEqual(cells);
        }
    });

    test('writes nothing for empty text', () => {
        expect(pasteWrites('', { top: 0, bottom: 1, columns: [0] })).toEqual([]);
    });
});
