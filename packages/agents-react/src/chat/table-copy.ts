import { copyText } from '@adecore/ui';

export interface TableText {
    readonly head: readonly string[];
    readonly rows: readonly (readonly string[])[];
}

function lineOf(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
}

export function tableAsTsv({ head, rows }: TableText): string {
    return [head, ...rows].map((row) => row.map(lineOf).join('\t')).join('\n');
}

function escaped(text: string): string {
    return lineOf(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* Only cells and words: the classes and controls of the page mean nothing where it is pasted. */
export function tableAsHtml({ head, rows }: TableText): string {
    const row = (cells: readonly string[], tag: 'th' | 'td'): string => `<tr>${cells.map((cell) => `<${tag}>${escaped(cell)}</${tag}>`).join('')}</tr>`;

    return `<table><thead>${row(head, 'th')}</thead><tbody>${rows.map((cells) => row(cells, 'td')).join('')}</tbody></table>`;
}

function cellWords(cell: Element): string {
    const copy = cell.cloneNode(true) as Element;

    for (const lineBreak of copy.querySelectorAll('br')) {
        lineBreak.replaceWith(' ');
    }

    return copy.textContent ?? '';
}

export function tableTextOf(table: HTMLTableElement): TableText {
    const [head = [], ...rows] = [...table.rows].map((row) => [...row.cells].map(cellWords));

    return { head, rows };
}

/* As a table for a document or a spreadsheet, and as tabbed text for everything else. */
export async function copyTable(table: TableText): Promise<boolean> {
    const text = tableAsTsv(table);

    try {
        await navigator.clipboard.write([
            new ClipboardItem({
                'text/html': new Blob([tableAsHtml(table)], { type: 'text/html' }),
                'text/plain': new Blob([text], { type: 'text/plain' })
            })
        ]);

        return true;
    } catch {
        return copyText(text);
    }
}
