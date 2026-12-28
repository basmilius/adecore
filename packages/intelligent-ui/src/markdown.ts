import type { UiBudget } from './budget.ts';
import { isUiComponent, UI_CATALOG } from './catalog.ts';
import type { UiSyntaxNode } from './syntax.ts';

const GALLERY_IMAGES = UI_CATALOG.Gallery.count.max;

/* A Markdown image that stands for a chat attachment, `![alt](attachment:id "caption")`; `latest` is the last generated one. */
const IMAGE = /!\[((?:[^\]\\\r\n]|\\.)*)\]\(attachment:([^\s)]+)(?:[ \t]+"([^"\r\n]*)")?\)/g;
const IMAGE_LINE = new RegExp(`^ {0,3}(?:${IMAGE.source}[ \\t]*)+\\r?\\n?$`);

/* One line of a list with a box in front, `- [x] Done`. */
const TASK = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+\[([ xX])\][ \t]+(\S.*?)[ \t]*$/;
const TABLE_RULE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

/* What ends a table without a blank line, as in GitHub's Markdown: a list, a heading, a quote or a fence. */
const BLOCK_START = /^ {0,3}(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})(?:[ \t]|$)|>|```|~~~)/;

// What a cell costs besides its text: making it, and reading its key and its value back out of the row.
const VALUE_STEPS = 4;

// The words before and after a table or a list, which become nodes of their own once it is taken out of its text.
const AROUND = 2;

/* The components that stack what stands in them, where a table or a list of tasks written as Markdown is one. */
const STACKS: ReadonlySet<string | undefined> = new Set([undefined, 'Tab', 'Section', 'Pane']);

/* A cheap test for whether `text` may name an attachment as an image, before a compiler is worth creating. */
export function uiHasAttachedImage(text: string): boolean {
    return text.includes('](attachment:');
}

export function isUiImageLine(line: string): boolean {
    return uiHasAttachedImage(line) && IMAGE_LINE.test(line);
}

function attribute(name: string, value: string): string {
    return `${name}={${JSON.stringify(value)}}`;
}

/* The images of one or more lines as the block an agent could have written: one Image, or a Gallery of several. */
export function uiImageSource(lines: string): string {
    const images = [...lines.matchAll(IMAGE)].map(([, written = '', id = '', title]) => {
        const alt = written.replace(/\\(.)/g, '$1').trim();
        const caption = title?.trim() || alt;
        const target = id === 'latest' ? 'generated="latest"' : attribute('attachment', id);

        return `<Image ${target}${alt === '' ? '' : ` ${attribute('alt', alt)}`}>${caption === '' ? '' : `{${JSON.stringify(caption)}}`}</Image>`;
    });

    if (images.length === 1) {
        return images[0]!;
    }

    const galleries = Array.from({ length: Math.ceil(images.length / GALLERY_IMAGES) }, (_, i) => images.slice(i * GALLERY_IMAGES, (i + 1) * GALLERY_IMAGES));

    return galleries.map((gallery) => `<Gallery>${gallery.join('')}</Gallery>`).join('');
}

interface Line {
    text: string;
    start: number;
    end: number;
}

function linesOf(text: string): Line[] {
    const lines: Line[] = [];
    let start = 0;

    while (start < text.length) {
        const feed = text.indexOf('\n', start);
        const end = feed === -1 ? text.length : feed + 1;
        lines.push({ text: text.slice(start, end).replace(/\r?\n$/, ''), start, end });
        start = end;
    }

    return lines;
}

/* The cells of a table row as plain text, since a cell draws no Markdown: marks go and a link keeps its words. */
function cellsOf(line: string): string[] {
    const cells = line
        .trim()
        .replace(/^\|/, '')
        .replace(/(?<!\\)\|$/, '')
        .split(/(?<!\\)\|/);

    return cells.map((cell) =>
        cell
            .replaceAll('\\|', '|')
            .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/\*\*([^*]+)\*\*/g, '$1')
            .replace(/`([^`]+)`/g, '$1')
            .trim()
    );
}

class Lowering {
    private readonly source: UiSyntaxNode;
    private readonly budget: UiBudget;
    private count = 0;

    constructor(source: UiSyntaxNode, budget: UiBudget) {
        this.source = source;
        this.budget = budget;
    }

    /*
     * Whether a part of so many nodes and values may be made. One that may not stays the text it is, and the rest of the
     * block still draws. Drawing reads every value and every prop of the block again on one budget, so an iteration for
     * each node there may be stays free for the props of the others.
     */
    admits(nodes: number, characters: number, values: number): boolean {
        const { nodes: spare } = this.budget.limits;

        if (!this.budget.fits(nodes + AROUND, nodes + AROUND + characters + VALUE_STEPS * values, values + spare)) {
            return false;
        }

        this.budget.iteration(values);

        return true;
    }

    /* Whether a text is short enough to be a value of its own. */
    holds(text: string): boolean {
        return text.length <= this.budget.limits.stringLength;
    }

    node(type: string, from: number, to: number, rest: Partial<UiSyntaxNode> = {}): UiSyntaxNode {
        this.budget.node();

        return {
            id: `${this.source.id}:md${this.count++}`,
            type,
            props: {},
            children: [],
            complete: true,
            start: this.source.start + from,
            end: this.source.start + to,
            ...rest
        };
    }

    text(text: string, from: number, to: number): UiSyntaxNode {
        return this.node('$text', from, to, { text });
    }
}

/* What starts at a line and where it ends; the node is null for one too large to draw. */
interface Lowered {
    node: UiSyntaxNode | null;
    next: number;
}

/* The table that starts at `index`, or null: a row of titles, a rule of as many cells, and the rows after it until another block starts. */
function tableAt(lines: readonly Line[], index: number, lowering: Lowering): Lowered | null {
    const head = lines[index]!;
    const rule = lines[index + 1];

    if (!head.text.includes('|') || rule === undefined || !rule.text.includes('|') || !TABLE_RULE.test(rule.text)) {
        return null;
    }

    const titles = cellsOf(head.text);

    if (titles.length !== cellsOf(rule.text).length) {
        return null;
    }

    let next = index + 2;

    while (next < lines.length && lines[next]!.text.includes('|') && !BLOCK_START.test(lines[next]!.text)) {
        next += 1;
    }

    const written = lines.slice(index + 2, next);

    // Every row gets all columns, however few it wrote, so the size counts before a row is made. A column has a key and a title, and the table its rows.
    const values = 1 + (2 + written.length) * titles.length + written.length;

    if (![head, ...written].every((line) => lowering.holds(line.text)) || !lowering.admits(1 + titles.length, lines[next - 1]!.end - head.start, values)) {
        return { node: null, next };
    }

    const rows = written.map((line) => {
        const cells = cellsOf(line.text);

        return Object.fromEntries(titles.map((_, at) => [`c${at + 1}`, cells[at] ?? '']));
    });

    const node = lowering.node('Table', head.start, lines[next - 1]!.end, { values: { rows } });

    node.children = titles.map((title, at) =>
        lowering.node('Column', head.start, head.end, {
            props: { key: { kind: 'literal', value: `c${at + 1}` }, title: { kind: 'literal', value: title } }
        })
    );

    return { node, next };
}

function stepsAt(lines: readonly Line[], index: number, lowering: Lowering): Lowered | null {
    const tasks: { line: Line; done: boolean; words: string }[] = [];
    let next = index;

    while (next < lines.length) {
        const line = lines[next]!;
        const task = TASK.exec(line.text);

        if (task === null) {
            break;
        }

        tasks.push({ line, done: task[1] !== ' ', words: task[2]! });
        next += 1;
    }

    if (tasks.length === 0) {
        return null;
    }

    if (!lowering.admits(1 + 2 * tasks.length, lines[next - 1]!.end - lines[index]!.start, 0)) {
        return { node: null, next };
    }

    const steps = tasks.map(({ line, done, words }) =>
        lowering.node('Step', line.start, line.end, {
            props: { state: { kind: 'literal', value: done ? 'done' : 'pending' } },
            children: [lowering.text(words, line.start, line.end)]
        })
    );

    return { node: lowering.node('Steps', lines[index]!.start, lines[next - 1]!.end, { children: steps }), next };
}

/* The tables and the lists of tasks in a text, as the Table and the Steps they stand for, between the text around them. */
function lowerText(source: UiSyntaxNode, budget: UiBudget): UiSyntaxNode[] {
    const text = source.text ?? '';

    if (!text.includes('|') && !text.includes('[')) {
        return [source];
    }

    const lowering = new Lowering(source, budget);
    const lines = linesOf(text);
    const nodes: UiSyntaxNode[] = [];
    let index = 0;
    let from = 0;

    const closeText = (to: number) => {
        const between = text.slice(from, to);

        if (between.trim() !== '') {
            nodes.push(lowering.text(between, from, to));
        }
    };

    while (index < lines.length) {
        const found = tableAt(lines, index, lowering) ?? stepsAt(lines, index, lowering);

        if (found === null) {
            index += 1;

            continue;
        }

        if (found.node === null) {
            index = found.next;

            continue;
        }

        closeText(lines[index]!.start);
        nodes.push(found.node);
        index = found.next;
        from = lines[index - 1]!.end;
    }

    if (nodes.length === 0) {
        return [source];
    }

    closeText(text.length);

    return nodes;
}

export function lowerUiMarkdown(children: readonly UiSyntaxNode[], parent: string | undefined, budget: UiBudget): readonly UiSyntaxNode[] {
    return STACKS.has(parent) && children.some((child) => child.type === '$text')
        ? children.flatMap((child) => (child.text === undefined ? [child] : lowerText(child, budget)))
        : children;
}

function isBlank(node: UiSyntaxNode): boolean {
    return node.type === '$text' && node.expression === undefined && (node.text ?? '').trim() === '';
}

/* Whether a child is a Section for certain: one still arriving may yet turn out to be the start of a Sections tag. */
function isSection(node: UiSyntaxNode): boolean {
    return node.type === 'Section' && (node.complete || Object.keys(node.props).length > 0 || node.children.length > 0);
}

/* Every run of Section children written without their Sections, in one of their own. */
export function gatherUiSections(children: readonly UiSyntaxNode[], parent: string | undefined, budget: UiBudget): readonly UiSyntaxNode[] {
    if (parent === 'Sections' || !children.some(isSection) || (parent !== undefined && !isUiComponent(parent))) {
        return children;
    }

    const gathered: UiSyntaxNode[] = [];
    let run: UiSyntaxNode | null = null;

    for (const child of children) {
        if (isSection(child)) {
            if (run === null) {
                budget.node();
                run = {
                    id: `${child.id}:sections`,
                    type: 'Sections',
                    props: {},
                    children: [],
                    complete: true,
                    gathered: true,
                    start: child.start,
                    end: child.end
                };
                gathered.push(run);
            }

            run.children.push(child);
            run.complete = child.complete;
            run.end = child.end;

            continue;
        }

        if (isBlank(child) && run !== null) {
            continue;
        }

        run = null;
        gathered.push(child);
    }

    return gathered;
}
