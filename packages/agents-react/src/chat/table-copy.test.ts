import { expect, test } from 'bun:test';
import { tableAsHtml, tableAsTsv } from './table-copy';

const table = {
    head: ['Name', 'Note'],
    rows: [
        ['a\tb', 'one\ntwo'],
        ['<b>', 'x & y']
    ]
};

test('a cell never breaks the tabs and lines of the copied text', () => {
    expect(tableAsTsv(table)).toBe('Name\tNote\na b\tone two\n<b>\tx & y');
});

test('the words of a cell are never markup in the copied table', () => {
    expect(tableAsHtml(table)).toContain('<tr><td>&lt;b&gt;</td><td>x &amp; y</td></tr>');
});
