import { clipText, type ChatThinkingItem, type ChatToolItem } from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import type { ToolLook, ToolLookMatch, ToolRunCard, ToolRunStep } from '../../host/host';
import type { CommandLookWord, LookRun } from './command-looks';
import { answeredWell, toolResultText } from './tools';

// A folded value keeps this many characters of what it says.
export const FOLD_LENGTH = 40;

// An ACP agent titles a call of an MCP tool with the server and the tool, each agent with a separator of its own.
const TITLE_SEPARATORS = ['__', '_', '-'];
const TOOL_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
// The name an ACP call of kind `other` gets, which is all a call of an MCP tool is where its agent marks none.
const ACP_TOOL_ROW = 'Tool';

/* A call of a tool on an MCP server, the same whichever CLI made it. */
interface McpCall {
    readonly server: string;
    readonly tool: string;
    readonly input: Readonly<Record<string, unknown>>;
    /* What the tool answered, out of any envelope the CLI wraps it in. */
    readonly output: string | null;
}

/* A call of a look's MCP server read as a tool of its own. */
interface ToolLookRun extends LookRun {
    readonly look: ToolLook;
    readonly call: McpCall;
    /* The tasks the host says the call opened; empty for a call that keeps its line. */
    readonly openedTasks: readonly string[];
}

const caches = new WeakMap<readonly ToolLook[], WeakMap<ChatToolItem, ToolLookRun | null>>();

/* The server and the tool `text` names as `<server><separator><tool>`, on the first of `servers` it starts with. */
function toolOn(text: string, servers: readonly string[], separators: readonly string[]): Pick<McpCall, 'server' | 'tool'> | null {
    for (const server of servers) {
        for (const separator of separators) {
            const prefix = `${server}${separator}`;
            const tool = text.slice(prefix.length);

            if (text.startsWith(prefix) && TOOL_NAME.test(tool)) {
                return { server, tool };
            }
        }
    }

    return null;
}

/*
 * The call as its name says it, whatever its input holds: `mcp__<server>__<tool>`, `<server>/<tool>`, or the tool
 * Grok's `use_tool` names in its input. Undefined where the name says nothing of a server, and null where it names
 * one that is not in `servers`, which no title overrules.
 */
function namedCall(name: string, input: Readonly<Record<string, unknown>>, servers: readonly string[]): Omit<McpCall, 'output'> | null | undefined {
    if (name.startsWith('mcp__')) {
        const named = toolOn(name.slice(5), servers, ['__']);

        return named === null ? null : { ...named, input };
    }

    if (name.includes('/')) {
        const named = toolOn(name, servers, ['/']);

        return named === null ? null : { ...named, input };
    }

    if (name !== ACP_TOOL_ROW || typeof input.tool_name !== 'string') {
        return undefined;
    }

    const used = toolOn(input.tool_name, servers, ['__']);

    return used === null ? null : { ...used, input: isRecord(input.tool_input) ? input.tool_input : {} };
}

/*
 * The call as an ACP agent that marks no server titles it, in the rows `toolRow` of `@adecore/agents` draws: a call
 * of kind `other`, or a `Read` Copilot makes of a tool that only reads. A `Read` of a file is no MCP call.
 */
function titledCall(name: string, input: Readonly<Record<string, unknown>>, servers: readonly string[]): Omit<McpCall, 'output'> | null {
    const titledRow = name === ACP_TOOL_ROW || (name === 'Read' && input.file_path === undefined);
    const title = typeof input.description === 'string' ? input.description : null;
    const titled = !titledRow || title === null ? null : toolOn(title, servers, TITLE_SEPARATORS);

    if (titled === null) {
        return null;
    }

    // Antigravity hands the arguments over as `arguments`, Copilot beside the title.
    return {
        ...titled,
        input: isRecord(input.arguments) ? input.arguments : Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'description'))
    };
}

/*
 * The call of an MCP tool on one of `servers` that `item` is: `mcp__<server>__<tool>` (Claude Code, the API and
 * an ACP agent that marks its server), `<server>/<tool>` (Codex), or an ACP call titled with the server and the
 * tool (Grok's `use_tool`, Copilot, and calls of agents from before they were marked). A name that says which
 * server is read before any title, over every server, the longest name first. Null for any other call.
 */
export function mcpCallOf(item: Pick<ChatToolItem, 'name' | 'input' | 'output'>, servers: readonly string[]): McpCall | null {
    const input = isRecord(item.input) ? item.input : {};
    const longestFirst = [...servers].sort((left, right) => right.length - left.length);
    const named = namedCall(item.name, input, longestFirst);
    const call = named === undefined ? titledCall(item.name, input, longestFirst) : named;

    return call === null || call === undefined ? null : { ...call, output: toolResultText(item.output) };
}

function folded(text: string): string {
    const line = text.replace(/\s+/g, ' ');

    return line.length > FOLD_LENGTH ? `${clipText(line, FOLD_LENGTH)}…` : line;
}

function scalarText(value: unknown): string | null {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : null;
}

/* The lead and the fields of a call as `field=value`, each value a word a host may name; a value that is no text reads as `{…}` or `[…]`. */
function detailOf(match: ToolLookMatch, input: Readonly<Record<string, unknown>>): Pick<LookRun, 'detail' | 'words'> {
    let detail = match.lead ?? '';
    const words: CommandLookWord[] = [];

    for (const field of match.fields ?? Object.keys(input)) {
        const value = input[field];

        if (value === undefined || value === null) {
            continue;
        }

        detail += `${detail === '' ? '' : ' '}${field}=`;
        const values: unknown[] = Array.isArray(value) ? value : [value];
        const texts = values.map(scalarText).filter((text) => text !== null);

        if (texts.length < values.length) {
            detail += Array.isArray(value) ? '[…]' : '{…}';

            continue;
        }

        texts.forEach((text, index) => {
            const quoted = text === '' || /[\s",]/.test(text);
            detail += `${index === 0 ? '' : ','}${quoted ? '"' : ''}`;
            const start = detail.length;
            detail += folded(text);
            words.push({ start, end: detail.length, text, option: field });
            detail += quoted ? '"' : '';
        });
    }

    return { detail, words };
}

/*
 * An answer that is cut off may leave out a task or a warning, and the host gets the text of an answer without the
 * envelope that says how it ended, so it is asked about neither.
 */
function openedTasksOf(item: ChatToolItem, look: ToolLook, call: McpCall): readonly string[] {
    if (item.state !== 'done' || item.outputRef !== undefined || item.outcomeUnknown === true || !answeredWell(item.output)) {
        return [];
    }

    return look.openedTasks?.({ tool: call.tool, input: call.input, state: item.state, output: call.output }) ?? [];
}

function read(item: ChatToolItem, looks: readonly ToolLook[]): ToolLookRun | null {
    const call = mcpCallOf(
        item,
        looks.map(({ server }) => server)
    );
    const look = call === null ? undefined : looks.find(({ server }) => server === call.server);
    const match = call === null || look === undefined ? null : look.describe(call.tool, call.input);

    if (call === null || look === undefined || match === null) {
        return null;
    }

    return {
        look,
        call,
        openedTasks: openedTasksOf(item, look, call),
        label: match.label,
        leadEnd: match.lead?.length ?? 0,
        group: match.group,
        ...detailOf(match, call.input),
        code: [],
        others: [],
        more: 0,
        heredoc: false,
        shell: false
    };
}

/* The call of a look's MCP server that `item` is, read as that look's tool; null for any other call and one the look does not describe. */
export function matchToolLook(item: ChatToolItem, looks: readonly ToolLook[] | undefined): ToolLookRun | null {
    if (looks === undefined || looks.length === 0) {
        return null;
    }

    let cache = caches.get(looks);

    if (cache === undefined) {
        cache = new WeakMap();
        caches.set(looks, cache);
    }

    const known = cache.get(item);

    if (known !== undefined) {
        return known;
    }

    const run = read(item, looks);
    cache.set(item, run);

    return run;
}

// The cards whose `takes` threw, so one that throws on every call is logged once.
const failedCards = new WeakSet<ToolRunCard>();

/* `takes` is the host's code and runs while the rows are derived, where no boundary catches it. */
function takesCall(card: ToolRunCard, tool: string): boolean {
    try {
        return card.takes(tool);
    } catch (error) {
        if (!failedCards.has(card)) {
            failedCards.add(card);
            console.error(`The card of a run failed to say whether it takes ${tool}:`, error);
        }

        return false;
    }
}

/* The card that draws a call as part of a run, or null for a call that is a line of its own. */
export function runCardOf(item: ChatToolItem, looks: readonly ToolLook[] | undefined): ToolRunCard | null {
    const run = matchToolLook(item, looks);
    const card = run?.look.runCard;

    return run === null || card === undefined || !takesCall(card, run.call.tool) ? null : card;
}

function stepOf(item: ChatToolItem | ChatThinkingItem, looks: readonly ToolLook[] | undefined): ToolRunStep | null {
    if (item.kind === 'thinking') {
        return { kind: 'thought', id: item.id, text: item.text, createdAt: item.createdAt };
    }

    const call = matchToolLook(item, looks)?.call;

    return call === undefined
        ? null
        : { kind: 'call', id: item.id, tool: call.tool, input: call.input, state: item.state, output: call.output, createdAt: item.createdAt };
}

/* What the card of a run gets for the items of that run. */
export function cardStepsOf(items: ReadonlyArray<ChatToolItem | ChatThinkingItem>, looks: readonly ToolLook[] | undefined): ToolRunStep[] {
    return items.map((item) => stepOf(item, looks)).filter((step) => step !== null);
}
