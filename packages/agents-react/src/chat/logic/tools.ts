import { toolFileEdit, type ChatFileChange, type ChatToolItem } from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import { patchCounts } from './patch-counts';
import { toolEntry } from './tool-catalog';

export interface FileChange {
    path: string;
    before: string;
    after: string;
    // A piece of the file (an Edit's `old_string` and `new_string`), whose line numbers and last line say nothing about the file.
    fragment?: boolean;
}

/* The texts a diff draws: a fragment ends where its edit does, not where its file ends, so it gets no "no final newline" mark. */
export function diffTexts(change: FileChange): { before: string; after: string } {
    if (change.fragment !== true || change.before.endsWith('\n') || change.after.endsWith('\n')) {
        return { before: change.before, after: change.after };
    }

    return { before: `${change.before}\n`, after: `${change.after}\n` };
}

function str(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

/* The one line that says what a tool call is about: the command, the file, the pattern. */
export function toolSummary(name: string, input: unknown): string {
    if (!isRecord(input)) {
        return '';
    }

    const known = toolEntry(name);

    if (known === undefined) {
        // A tool nobody wrote down, an MCP one above all, gets its best guess from the first string it was given.
        const first = Object.values(input).find((value) => typeof value === 'string');

        return typeof first === 'string' ? first : '';
    }

    for (const key of known.summary) {
        const value = str(input[key]);

        if (value !== null) {
            return value;
        }
    }

    return '';
}

/*
 * What the row of a call says after its icon: its command rather than what the agent called it, since the command is
 * what ran. A command that went to the background keeps its description, which is what its end is announced with.
 */
export function toolLine(name: string, input: unknown): string {
    const command = isRecord(input) && input.run_in_background === true ? null : shellCommand(name, input);

    return command ?? toolSummary(name, input);
}

/* The server and the tool of an MCP call, or null for any other. */
export function mcpToolOf(name: string): { server: string; tool: string } | null {
    const match = /^mcp__(.+?)__(.+)$/.exec(name);

    return match === null ? null : { server: match[1]!, tool: match[2]! };
}

const PATH_KEYS = new Set(['file_path', 'notebook_path']);

/* Whether the one line of a call is the path of a file, which a row cuts in the middle so the name stays. */
export function toolSummaryIsPath(name: string, input: unknown): boolean {
    const known = toolEntry(name);

    if (known === undefined || !isRecord(input)) {
        return false;
    }

    const key = known.summary.find((candidate) => str(input[candidate]) !== null);

    return key !== undefined && PATH_KEYS.has(key);
}

export function shellCommand(name: string, input: unknown): string | null {
    if (toolEntry(name)?.shell !== true || !isRecord(input)) {
        return null;
    }

    const command = str(input.command);

    return command === null || command.trim() === '' ? null : command;
}

/* What a call was asked to do, as the lines its opened row shows. */
interface ToolCallLines {
    readonly command: string | null;
    /* The rest of the input as key and value: a string as it is, anything else as compact JSON. */
    readonly args: ReadonlyArray<readonly [key: string, value: string]>;
    /* An input that is not an object, as text. */
    readonly text: string | null;
}

// A shell call's description is already the detail of its row.
const SHELL_SHOWN = new Set(['command', 'description']);

function valueText(value: unknown): string {
    // An empty string can be the point of a call (clearing a field), so it shows as one.
    return typeof value === 'string' && value !== '' ? value : (JSON.stringify(value) ?? String(value));
}

/* The input of a call as lines: a shell command as itself, every other key as `key value`, null included. */
export function toolCallLines(name: string, input: unknown): ToolCallLines {
    if (!isRecord(input)) {
        const text = input === null || input === undefined || input === '' ? null : valueText(input);

        return { command: null, args: [], text };
    }

    const command = shellCommand(name, input);

    const args = Object.entries(input)
        .filter(([key, value]) => value !== undefined && !(command !== null && SHELL_SHOWN.has(key)))
        .map(([key, value]) => [key, valueText(value)] as const);

    return { command, args, text: null };
}

/* A failed call's output with the exit code its tool put on the first line ("Exit code 1"), as Claude Code's shell does. */
export function exitCodeOf(output: string): { code: number | null; rest: string } {
    const match = /^Exit code (-?\d+)[ \t]*(?:\r?\n|$)/.exec(output);

    if (match === null || Number(match[1]) === 0) {
        return { code: null, rest: output };
    }

    return { code: Number(match[1]), rest: output.slice(match[0].length) };
}

/* A call a person stopped ended in error without failing, so it reads as neutral. */
export function toolFailed(tool: ChatToolItem): boolean {
    return tool.state === 'error' && tool.stopped !== true;
}

/* Whether a call only started a command that goes on in the background, so its own end says nothing of the command's. */
export function runsInBackground(tool: ChatToolItem): boolean {
    return isRecord(tool.input) && tool.input.run_in_background === true;
}

function jsonObjectOf(output: string | null): Record<string, unknown> | null {
    if (output === null || !output.trimStart().startsWith('{')) {
        return null;
    }

    try {
        const parsed: unknown = JSON.parse(output);

        return isRecord(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/*
 * Whether the envelope around an answer says the call failed, which an agent may do on a call it reports as
 * completed. `toolResultText` leaves that out. Any outcome of Grok's envelope but `OkayOutput` counts as failed.
 */
export function answerFailed(output: string | null): boolean {
    const answer = jsonObjectOf(output);

    return answer !== null && (answer.isError === true || (answer.type === 'MCP' && isRecord(answer.output) && !('OkayOutput' in answer.output)));
}

const MCP_RESULT_KEYS = new Set(['content', 'structuredContent', '_meta', 'isError']);

/*
 * The text of an MCP `CallToolResult`, which carries its data as text and often again as
 * `structuredContent`: the text blocks, or the structured data when there is no text. `_meta` is for
 * clients and never shown. Null for anything that is no such result.
 */
function mcpResultText(result: Record<string, unknown>): string | null {
    const content: unknown = result.content;

    if (!Array.isArray(content) || Object.keys(result).some((key) => !MCP_RESULT_KEYS.has(key))) {
        return null;
    }

    const blocks = content.filter(isRecord);

    if (blocks.length < content.length || blocks.some((block) => typeof block.type !== 'string')) {
        return null;
    }

    const text = blocks.flatMap((block) => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])).join('\n');

    if (text !== '') {
        return text;
    }

    return result.structuredContent === undefined ? null : JSON.stringify(result.structuredContent, null, 2);
}

/*
 * What a call answered, out of the envelope around it: the one Grok puts around an MCP answer
 * (`{"type":"MCP",...,"output":{"OkayOutput":"..."}}`), or a whole MCP result an agent hands over as
 * JSON. Any other output stays as it is.
 */
export function toolResultText(output: string | null): string | null {
    const parsed = jsonObjectOf(output);

    if (parsed === null) {
        return output;
    }

    if (parsed.type === 'MCP' && isRecord(parsed.output)) {
        const inner = Object.values(parsed.output);

        return inner.length === 1 && typeof inner[0] === 'string' ? inner[0] : output;
    }

    return mcpResultText(parsed) ?? output;
}

export function hasOutput(output: string | null): output is string {
    return output !== null && output.trim() !== '';
}

export function hasToolBody(tool: ChatToolItem): boolean {
    if (hasFileChanges(tool) || hasOutput(tool.output)) {
        return true;
    }

    const lines = toolCallLines(tool.name, tool.input);

    return lines.command !== null || lines.args.length > 0 || lines.text !== null;
}

// The formats every browser draws; a path with another suffix is not worth asking the host about.
const IMAGE_SUFFIXES = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'];

export function readImagePath(name: string, input: unknown): string | null {
    if (toolEntry(name)?.readsImage !== true) {
        return null;
    }

    const path = isRecord(input) ? str(input.file_path) : null;

    if (path === null) {
        return null;
    }

    const lowered = path.toLowerCase();

    return IMAGE_SUFFIXES.some((suffix) => lowered.endsWith(suffix)) ? path : null;
}

export function fileChanges(name: string, input: unknown): FileChange[] {
    const edit = toolFileEdit(name, input);

    if (edit === null) {
        return [];
    }

    return edit.pieces.map((piece) => (edit.write ? { path: edit.path, ...piece } : { path: edit.path, ...piece, fragment: true }));
}

export function isFileChange(name: string): boolean {
    return toolEntry(name)?.changesFiles === true;
}

/* The unified diffs a provider put next to a tool call; empty for one that reports before and after. */
export function unifiedChanges(tool: ChatToolItem): ChatFileChange[] {
    return (tool.changes ?? []).filter((change) => change.diff !== '');
}

/* The same, for the copy an approval carries so the person can read what they are approving. */
export function approvalChanges(input: unknown): ChatFileChange[] {
    const changes = isRecord(input) ? input.changes : null;

    if (!Array.isArray(changes)) {
        return [];
    }

    return changes.filter(
        (change): change is ChatFileChange => isRecord(change) && typeof change.path === 'string' && typeof change.diff === 'string' && change.diff !== ''
    );
}

/* Whether a settled call is worth a row in the turn's changed files card. */
export function hasFileChanges(tool: ChatToolItem): boolean {
    return unifiedChanges(tool).length > 0 || fileChanges(tool.name, tool.input).length > 0;
}

// Past this many lines a side, counting is not worth the time it takes a row to draw.
const COUNTED_LINES = 400;

function linesOf(text: string): string[] {
    return text === '' ? [] : text.replace(/\n$/, '').split('\n');
}

/* How many lines the two texts have in common, in order. */
function commonLines(before: readonly string[], after: readonly string[]): number {
    let row = new Array<number>(after.length + 1).fill(0);

    for (const line of before) {
        const next = [0];

        for (let index = 0; index < after.length; index++) {
            next.push(line === after[index] ? row[index]! + 1 : Math.max(row[index + 1]!, next[index]!));
        }

        row = next;
    }

    return row.at(-1)!;
}

/* How many lines a call added and removed, or null for one that changed no file or too much to count. */
export function changedLines(tool: ChatToolItem): { added: number; removed: number } | null {
    const patches = unifiedChanges(tool);

    if (patches.length > 0) {
        const counts = patches.map((patch) => patchCounts(patch.diff));

        return { added: counts.reduce((sum, { added }) => sum + added, 0), removed: counts.reduce((sum, { removed }) => sum + removed, 0) };
    }

    const changes = fileChanges(tool.name, tool.input).map((change) => ({ before: linesOf(change.before), after: linesOf(change.after) }));

    if (changes.length === 0 || changes.some(({ before, after }) => before.length > 0 && Math.max(before.length, after.length) > COUNTED_LINES)) {
        return null;
    }

    return changes.reduce(
        (sum, { before, after }) => {
            const common = before.length === 0 ? 0 : commonLines(before, after);

            return { added: sum.added + after.length - common, removed: sum.removed + before.length - common };
        },
        { added: 0, removed: 0 }
    );
}

/* When a running call started: what the CLI reported, or the moment the call appeared. */
export function toolStartedAt(tool: ChatToolItem): number {
    return tool.progress?.startedAt ?? tool.createdAt;
}

// Keep the full buffer so the renderer can carry ANSI state into the visible tail.
export function liveOutput(tool: ChatToolItem): string | null {
    return tool.progress?.output || null;
}
