import { Bot, Eye, FolderSearch, Globe, ListTodo, Search, SquarePen, Terminal, Workflow, Zap, type LucideIcon } from 'lucide-react';

interface ToolEntry {
    /* The mark in the gutter of the call's row. */
    icon: LucideIcon;
    /* The input keys that hold the one line saying what the call is about, best first. */
    summary: readonly string[];
    /*
     * Whether a run of calls of this name reads as a sentence of its own (`agent-chat:group.tools.<name>`).
     * One that changes files without a sentence falls to `agent-chat:group.edited`, which counts files.
     */
    grouped: boolean;
    /* Whether the call writes to a file, which is what a mixed run of calls is named after. */
    changesFiles: boolean;
    /* Whether the call reads a path the thread may draw as an image. */
    readsImage: boolean;
    /* Whether `command` in its input is a shell command, drawn as one. */
    shell: boolean;
    /* The name whose group sentence this call shares, so two shells count as one kind, and so do the ways to search. */
    sentenceOf?: string;
}

function entry(icon: LucideIcon, summary: readonly string[], rest: Partial<ToolEntry> = {}): ToolEntry {
    return {
        icon,
        summary,
        grouped: true,
        changesFiles: false,
        readsImage: false,
        shell: false,
        ...rest
    };
}

/*
 * Every tool the thread has a word for, in one table so a new name is never missing from a lookup. A
 * name that is not here still draws, reads and groups; it falls back to the wrench and to the first
 * string of its input.
 */
export const TOOL_CATALOG: Record<string, ToolEntry> = {
    Read: entry(Eye, ['file_path'], { readsImage: true }),
    // The locales have no group sentence for this name, so a run of these reads as calls.
    NotebookRead: entry(Eye, ['file_path', 'notebook_path'], { grouped: false, readsImage: true }),
    // These read as "3 files edited" through `changesFiles`, so they carry no copy of that sentence.
    Edit: entry(SquarePen, ['file_path'], { grouped: false, changesFiles: true }),
    Write: entry(SquarePen, ['file_path'], { grouped: false, changesFiles: true }),
    MultiEdit: entry(SquarePen, ['file_path'], { grouped: false, changesFiles: true }),
    NotebookEdit: entry(SquarePen, ['file_path', 'notebook_path']),
    // Codex reports a patch as the paths it touches; its own input carries no path of its own.
    ApplyPatch: entry(SquarePen, ['summary'], { grouped: false, changesFiles: true }),
    // Codex's command executions arrive under this name too.
    Bash: entry(Terminal, ['description', 'command'], { shell: true }),
    // Claude Code's Windows shell tool; its input has a `command` like Bash.
    PowerShell: entry(Terminal, ['description', 'command'], { shell: true, sentenceOf: 'Bash' }),
    Grep: entry(Search, ['pattern']),
    Glob: entry(FolderSearch, ['pattern'], { sentenceOf: 'Grep' }),
    WebFetch: entry(Globe, ['url', 'query']),
    WebSearch: entry(Globe, ['url', 'query'], { sentenceOf: 'Grep' }),
    Task: entry(Bot, ['description'], { sentenceOf: 'Agent' }),
    Agent: entry(Bot, ['description']),
    Skill: entry(Zap, ['skill']),
    // A plan is a list of objects, so there is no line to lift out of it.
    TodoWrite: entry(ListTodo, []),
    // Its input is the whole script; the line takes what the CLI says the workflow is about instead.
    Workflow: entry(Workflow, [], { grouped: false })
};

export function toolSentenceKey(name: string): string {
    return `agent-chat:group.tools.${TOOL_CATALOG[name]?.sentenceOf ?? name}`;
}

export function toolEntry(name: string): ToolEntry | undefined {
    return Object.hasOwn(TOOL_CATALOG, name) ? TOOL_CATALOG[name] : undefined;
}
