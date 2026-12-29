import type { ChatOutputSchema, RuntimeMode } from '@adecore/agent-contracts';

/*
 * What a print mode is: one run of an agent's command line that answers a prompt in a JSON Schema. A mode turns a request
 * in ACP's words into that run, and what the run says back into ACP's words. It starts no process itself.
 */

/* A part of the prompt. A file goes by its path, which the text names as well. */
export type AcpPrintBlock = { type: 'text'; text: string } | { type: 'resource_link'; uri: string; name: string };

/* What one run is asked, in the words of ACP's own requests. */
export interface AcpPrintRequest {
    cwd: string;
    additionalDirectories: readonly string[];
    // The session the run continues; null starts a new one.
    sessionId: string | null;
    prompt: readonly AcpPrintBlock[];
    responseFormat: { type: 'jsonSchema'; schema: ChatOutputSchema };
    // The agent's own model id; null leaves the choice to the agent.
    model: string | null;
    // The reasoning effort picked for it, as the host's catalog names it.
    effort: string | null;
    // What the run may do. Nobody can be asked during one, so a call that would ask has to be denied.
    runtimeMode: RuntimeMode;
}

export interface AcpPrintText {
    type: 'content';
    content: { type: 'text'; text: string };
}

/* The ACP session updates a run can give. */
export type AcpPrintUpdate =
    | { sessionUpdate: 'agent_message_chunk'; content: { type: 'text'; text: string } }
    | { sessionUpdate: 'tool_call'; toolCallId: string; title: string; name: string; kind: 'other'; status: 'in_progress'; rawInput?: unknown }
    | { sessionUpdate: 'tool_call_update'; toolCallId: string; status: 'completed' | 'failed'; content: AcpPrintText[] };

/* What a line of a run's output says. */
export interface AcpPrintLine {
    // The session the run is in, from the first line that names it, so a run that never comes to its end is still continued.
    session?: string;
    updates?: readonly AcpPrintUpdate[];
}

/* The tokens of the run alone, without what an earlier run of the session spent. */
export interface AcpPrintUsage {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cachedReadTokens?: number;
    thoughtTokens?: number;
}

export type AcpPrintStop = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal';

/*
 * How a run ended: with ACP's stop reason and the answer, where it gave one, or with why it failed. Signed out and a lost
 * session carry no words of the agent: the first may hold a link to sign in with, and the host has words for both.
 */
export type AcpPrintEnd = {
    // Also of a run that failed, which spent it all the same.
    usage?: AcpPrintUsage;
} & (
    | { stopReason: AcpPrintStop; output?: unknown }
    // `schemaRefused` for a schema the agent turned down.
    | { error: string; schemaRefused?: true }
    | { signedOut: true }
    // The session the run had to continue is gone.
    | { sessionLost: true }
);

export interface AcpPrintExit {
    // Null when the run ended on a signal.
    exitCode: number | null;
    stderr: string | null;
}

/* One run of the print mode. */
export interface AcpPrintRun {
    // The arguments after the executable and the launch's own.
    args: readonly string[];
    // Written to the run's stdin, which is closed after it.
    stdin?: string;
    env?: Readonly<Record<string, string>>;
    // What a person has to know of this run, such as rights it is narrower in than the chat.
    notes?: readonly string[];
    line(line: string): AcpPrintLine;
    // A line of its stderr; true ends the run now, for one that waits for something nobody can give it.
    waits?(line: string): boolean;
    end(exit: AcpPrintExit): AcpPrintEnd;
}

/* The print mode of one agent. */
export interface AcpPrintMode {
    // The oldest version of the agent it was checked on. An older one, or one that names no version, takes no schema.
    since?: string;
    // The arguments that start the agent as an ACP server. A run goes without them and keeps every other of the launch.
    acpArgs: readonly string[];
    run(request: AcpPrintRequest): AcpPrintRun;
}

/* The text of a prompt's blocks. A file goes by its path, which the backend already put in the text. */
export function promptText(prompt: readonly AcpPrintBlock[]): string {
    return prompt.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n\n');
}

export function textUpdate(text: string): AcpPrintUpdate {
    return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } };
}

export function toolStarted(toolCallId: string, name: string, input: unknown): AcpPrintUpdate {
    return { sessionUpdate: 'tool_call', toolCallId, title: name, name, kind: 'other', status: 'in_progress', rawInput: input };
}

/* `output` is what the tool said, null where it said nothing. */
export function toolEnded(toolCallId: string, failed: boolean, output: string | null): AcpPrintUpdate {
    return {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: failed ? 'failed' : 'completed',
        content: output === null ? [] : [{ type: 'content', content: { type: 'text', text: output } }]
    };
}

/*
 * A run that ended before it had a result, which only says why on stderr. A link is left out, since an agent that wants a
 * sign-in prints one there and an error stays in the thread.
 */
export function endedWithoutResult(name: string, { exitCode, stderr }: AcpPrintExit, refusesSchema: (said: string) => boolean): AcpPrintEnd {
    const said = stderr?.replace(/\bhttps?:\/\/\S+/gi, '(link left out)');
    const error = said ?? `${name} ended with ${exitCode === null ? 'a signal' : `code ${exitCode}`} and no answer`;

    return { error, ...(refusesSchema(error) ? { schemaRefused: true } : {}) };
}

/* The note of a run that denies what the chat would ask. */
export function deniedNote(name: string, what: string): string {
    return `Ran without the ${what} that need approval. ${name} cannot ask for it when it answers in a schema.`;
}

/* The note of a run that cannot apply the effort picked in the chat. */
export function effortNote(name: string, effort: string): string {
    return `Ran without the effort "${effort}". ${name} does not take it when it answers in a schema.`;
}
