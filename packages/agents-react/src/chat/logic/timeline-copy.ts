import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { TimelineRow } from '../../host/timeline-row';
import { stripAnsi } from './ansi';

interface MarkdownNode {
    type: string;
    value?: string;
    children?: MarkdownNode[];
    position?: { start: { offset?: number }; end: { offset?: number } };
}

// What text that holds no code cannot have: a backtick, a tilde fence or an indented line.
const MAY_HOLD_CODE = /`|~~~| {4}|\t/;

// Private use characters, which stand for a piece of code while the marks around it are taken out.
const HELD_CODE = /\uE000(\d+)\uE001/g;

/* The text with a placeholder for every code block and inline code, and what each of them holds. */
function holdCode(text: string): { prose: string; held: string[] } {
    const held: string[] = [];

    if (!MAY_HOLD_CODE.test(text)) {
        return { prose: text, held };
    }

    let prose = '';
    let copied = 0;

    const visit = (node: MarkdownNode): void => {
        if (node.type !== 'code' && node.type !== 'inlineCode') {
            node.children?.forEach(visit);

            return;
        }

        let start = node.position!.start.offset!;

        if (node.type === 'code') {
            // The indentation before a fence goes too, or only the first line of the block would keep it.
            const lineStart = text.lastIndexOf('\n', start - 1) + 1;
            start = /^[ \t]*$/.test(text.slice(lineStart, start)) ? lineStart : start;
        }

        prose += `${text.slice(copied, start)}\uE000${held.length}\uE001`;
        copied = node.position!.end.offset!;
        held.push(node.value ?? '');
    };

    visit(unified().use(remarkParse).use(remarkGfm).parse(text) as MarkdownNode);

    return { prose: prose + text.slice(copied), held };
}

/*
 * An answer is markdown on the wire and rendered text on screen, so a copy as text undoes the marks the
 * renderer swallowed. `_` stays, and `__` inside a word: they are letters in half the identifiers an
 * agent writes (`file_path`, `mcp__docs__search`). Code comes through as it was written.
 */
export function stripMarkdown(text: string): string {
    const { prose, held } = holdCode(text);

    return prose
        .replace(/^ *(#{1,6}) +/gm, '')
        .replace(/^ *> ?/gm, '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '$1')
        .replace(/(?<![\p{L}\p{N}_])__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}_])/gu, '$1')
        .replace(/\*(?=\S)([^*\n]*\S)\*/g, '$1')
        .trim()
        .replace(HELD_CODE, (match, index) => held[Number(index)] ?? match);
}

function outputOf(tool: { output: string | null; progress?: { output: string | null } }): string | null {
    const output = tool.output ?? tool.progress?.output ?? null;

    return output === null ? null : stripAnsi(output);
}

export function messageTextOf(row: TimelineRow): string | null {
    switch (row.kind) {
        case 'user':
            return row.item.text || null;
        case 'assistant':
            return stripMarkdown(row.item.text) || null;
        case 'report':
            return stripMarkdown(row.text) || null;
        case 'thinking':
            return row.item.text || null;
        case 'work':
        case 'work-live':
        case 'workflow':
            return outputOf(row.tool);
        case 'work-card': {
            const between = new Map(row.between?.map(({ after, rows }) => [after, rows]));

            const outputs = row.items
                .flatMap((item) => [
                    item.kind === 'tool' ? outputOf(item) : null,
                    // The calls of an open group stand below it as rows too, and the group hands over what they printed.
                    ...(between.get(item.id) ?? []).filter((inner) => !('nested' in inner)).map(messageTextOf)
                ])
                .filter((output) => output !== null);

            return outputs.length > 0 ? outputs.join('\n\n') : null;
        }
        case 'work-group': {
            const outputs = row.tools.map(outputOf).filter((output): output is string => output !== null);

            return outputs.length > 0 ? outputs.join('\n\n') : null;
        }
        case 'todos':
            return row.todos.map((todo) => `[${todo.state === 'done' ? 'x' : ' '}] ${todo.text}`).join('\n');
        case 'subagent':
            return row.item.result ?? row.item.summary ?? null;
        case 'note':
            return row.text;
        case 'limit':
            return [...new Set(row.failures.map((failure) => failure.text))].join('\n');
        case 'message':
            return row.message.text || null;
        case 'sent':
            return row.sent.text || null;
        default:
            return null;
    }
}

/* The markdown an answer was written in; every other row has none to copy. */
export function markdownOf(row: TimelineRow): string | null {
    return row.kind === 'assistant' ? row.item.text || null : row.kind === 'report' ? row.text || null : null;
}
