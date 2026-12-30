import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/server';
import { type ToolInputSchema, toolInputSchema } from '../context/tool-schema.ts';
import { parseToolInput, type Tool, type ToolCallBase } from '../context/tool.ts';

/** What a client receives of a tool that ran, such as its text and its pictures. */
export type ToolContent = CallToolResult['content'];

/** One tool as one caller has it: what a client lists of it, and what runs with the input as it came. */
export interface ServedTool {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: ToolInputSchema;
    readonly annotations?: ToolAnnotations;

    /** Hints for one client, listed as they are, such as `anthropic/alwaysLoad`. */
    readonly _meta?: Readonly<Record<string, unknown>>;

    /** Checks the input itself. A `ToolRefusal` it throws reaches the client as a refusal. */
    run(input: Readonly<Record<string, unknown>>): Promise<ToolContent>;
}

/** Serves a tool from `defineTool`: its input is checked first, and `contentOf` turns its output into what the client receives. */
export function servedTool<Call extends ToolCallBase, Output>(
    tool: Tool<Call, Output>,
    call: Call,
    contentOf: (output: Output) => ToolContent | Promise<ToolContent>
): ServedTool {
    return {
        name: tool.name,
        description: tool.description,
        annotations: { readOnlyHint: tool.annotations.readOnly === true, destructiveHint: tool.annotations.destructive === true },
        // Read off only when a client lists the tools, since a caller's tools are made again for every call.
        get inputSchema() {
            return toolInputSchema(tool.input);
        },
        run: async (input) => contentOf(await tool.run(parseToolInput(tool, input), call))
    };
}

/** A refusal as a model reads it: the code and the sentence first, then a line per thing the call would accept. */
export function refusalResult(code: string, message: string, lines: readonly string[] = []): CallToolResult {
    return { isError: true, content: [{ type: 'text', text: [`refused ${code}: ${message}`, ...lines].join('\n') }] };
}
