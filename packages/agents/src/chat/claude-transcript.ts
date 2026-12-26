import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ChatHistoryResult, ChatItem } from '@adecore/agent-contracts';
import { fileExists } from '@adecore/utils/fs';
import { isRecord } from '@adecore/utils/record';
import { ClaudeProtocol } from '../backends/claude-protocol.ts';
import { filledStr as str } from '../fields.ts';
import { readLines } from '../title-file.ts';
import type { ThreadProjector } from './projector.ts';
import { readingThread, settledReading } from './subagent-projection.ts';
import type { ChatThread } from './thread.ts';

const CHUNK_BYTES = 4 * 1024 * 1024;

/* The words of a user line that somebody said, or null for a line that carries tool results. */
export function spokenText(content: unknown): string | null {
    if (typeof content === 'string') {
        return content;
    }

    if (!Array.isArray(content) || content.some((block) => isRecord(block) && block.type === 'tool_result')) {
        return null;
    }

    const texts = content.filter((block) => isRecord(block) && block.type === 'text').map((block) => String((block as { text?: unknown }).text ?? ''));

    return texts.length === 0 ? null : texts.join('\n');
}

// The tags Claude Code wraps around what it writes on a user line for a background task, another agent or session, or a slash command.
const WRAPPED =
    /^\s*<(?:task-notification|agent-message|teammate-message|cross-session-message|channel|system-reminder|command-[a-z]+|local-command-[a-z]+)[\s>]/;

/*
 * Whether a user line that says `said` is somebody talking to the agent, and not something Claude Code wrote there.
 * Claude Code 2.1.319 marks its own lines with `isMeta`, `isCompactSummary`, `promptSource: 'system'` or an `origin`
 * such as `{ kind: 'task-notification' }`, and an older version only wraps them in a tag.
 */
export function spokenLine(entry: Record<string, unknown>, said: string): boolean {
    if (entry.isMeta === true || entry.isCompactSummary === true || entry.promptSource === 'system') {
        return false;
    }

    if (isRecord(entry.origin) && typeof entry.origin.kind === 'string') {
        return false;
    }

    return said.trim() !== '' && !WRAPPED.test(said);
}

// What Claude Code 2.1.354 puts around such a message once it lands on a user line; an attachment holds the bare words.
const COORDINATOR_FRAME = /^The coordinator sent a message while you were working:\n([\s\S]*)\n\nAddress this before completing your current task\.$/;

/*
 * A message the agent that opened this one sent it while it worked. Claude Code writes it as a `queued_command`
 * attachment or on a user line, and marks both `isMeta` like its own notices, so only the origin tells it apart.
 */
function coordinatorText(entry: Record<string, unknown>): string | null {
    const attachment = entry.type === 'attachment' && isRecord(entry.attachment) && entry.attachment.type === 'queued_command' ? entry.attachment : null;
    const origin = attachment === null ? entry.origin : attachment.origin;

    if (!isRecord(origin) || origin.kind !== 'coordinator') {
        return null;
    }

    const said = spokenText(attachment === null ? (isRecord(entry.message) ? entry.message.content : null) : attachment.prompt);

    if (said === null || said.trim() === '') {
        return null;
    }

    return COORDINATOR_FRAME.exec(said)?.[1] ?? said;
}

/* What Claude Code writes beside a subagent's transcript. Pinned on 2.1.273, where only the agent's own id is always there. */
export interface SubagentMeta {
    agentId: string;
    toolUseId: string | null;
    // Set for an agent a subagent opened, which gets a file of its own in the same folder.
    parentAgentId: string | null;
    description: string | null;
    transcript: string;
}

/* The folder name Claude Code gives a working directory: every character that is not a letter or a digit becomes a dash. */
export function claudeProjectSlug(cwd: string): string {
    return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

// Where each session was found last, by projects folder and session id; a path whose file went is searched for again.
const sessionPaths = new Map<string, string>();

/*
 * The transcript Claude Code keeps of a session, found by its id: in the folder of `cwd` first, then
 * where it was found before, then in every project folder, since the id is unique across all of them
 * and a slug the CLI wrote differently (or a session resumed from elsewhere) sits in another folder.
 * Null when no folder holds it, and for an id that would reach outside the projects folder.
 */
export async function findClaudeSession(projectsDir: string, sessionId: string, cwd?: string): Promise<string | null> {
    if (projectsDir === '' || sessionId === '' || /[/\\]|\.\./.test(sessionId)) {
        return null;
    }

    const file = `${sessionId}.jsonl`;
    const key = `${projectsDir}\n${sessionId}`;
    const own = cwd === undefined ? null : join(projectsDir, claudeProjectSlug(cwd), file);

    if (own !== null && (await fileExists(own))) {
        sessionPaths.set(key, own);

        return own;
    }

    const known = sessionPaths.get(key);

    if (known !== undefined && known !== own && (await fileExists(known))) {
        return known;
    }

    sessionPaths.delete(key);
    let dirs: string[];

    try {
        dirs = await readdir(projectsDir);
    } catch {
        return null;
    }

    const candidates = dirs.map((dir) => join(projectsDir, dir, file)).filter((candidate) => candidate !== own);
    const present = await Promise.all(candidates.map(fileExists));
    const found = candidates.find((_candidate, i) => present[i]) ?? null;

    if (found !== null) {
        sessionPaths.set(key, found);
    }

    return found;
}

/* How far a look at a transcript read, and the size and time it found, so a look that finds both the same reads nothing. */
export interface TranscriptMark {
    readonly path: string;
    readonly offset: number;
    readonly size: number;
    readonly mtimeMs: number;
}

// What a first look at a transcript reads of its end for the last reply.
const TAIL_BYTES = 256 * 1024;

/*
 * The uuid of the last main-chain assistant line written after `mark`, null when none was, with the mark for the next
 * look. Without a mark only the tail of the file is read. Null when the file is not there.
 */
export async function lastReplySince(path: string, mark: TranscriptMark | null): Promise<{ uuid: string | null; mark: TranscriptMark } | null> {
    let info: { size: number; mtimeMs: number };

    try {
        info = await stat(path);
    } catch {
        return null;
    }

    const known = mark !== null && mark.path === path && mark.offset <= info.size ? mark : null;

    if (known !== null && known.size === info.size && known.mtimeMs === info.mtimeMs) {
        return { uuid: null, mark: known };
    }

    // A look that starts halfway into a line finds a piece that does not parse, and skips it.
    const from = known?.offset ?? Math.max(0, info.size - TAIL_BYTES);
    const last: { uuid: string | null } = { uuid: null };

    const offset = await readLines(path, from, info.size, CHUNK_BYTES, (line) => {
        last.uuid = replyUuid(line) ?? last.uuid;
    });

    return { uuid: last.uuid, mark: { path, offset, size: info.size, mtimeMs: info.mtimeMs } };
}

function replyUuid(line: string): string | null {
    let entry: unknown;

    try {
        entry = JSON.parse(line);
    } catch {
        return null;
    }

    if (!isRecord(entry) || entry.type !== 'assistant' || entry.isSidechain === true) {
        return null;
    }

    return str(entry.uuid);
}

/* Where the subagents of a session keep their transcripts: the folder beside its own transcript, once the CLI made it. */
export async function findSubagentsDir(projectsDir: string, cwd: string, sessionId: string): Promise<string | null> {
    const transcript = await findClaudeSession(projectsDir, sessionId, cwd);

    if (transcript === null) {
        return null;
    }

    const dir = join(dirname(transcript), sessionId, 'subagents');

    return (await fileExists(dir)) ? dir : null;
}

/* Every meta file in a subagents folder that says which agent it is about; one that does not parse is left out. */
export async function readSubagentMetas(dir: string): Promise<SubagentMeta[]> {
    let names: string[];

    try {
        names = await readdir(dir);
    } catch {
        return [];
    }

    const metas: SubagentMeta[] = [];

    for (const name of names) {
        const match = /^agent-(.+)\.meta\.json$/.exec(name);

        if (!match) {
            continue;
        }

        let parsed: unknown;

        try {
            parsed = JSON.parse(await readFile(join(dir, name), 'utf8'));
        } catch {
            continue;
        }

        if (!isRecord(parsed)) {
            continue;
        }

        const agentId = match[1]!;

        metas.push({
            agentId,
            toolUseId: str(parsed.toolUseId),
            parentAgentId: str(parsed.parentAgentId),
            description: str(parsed.description),
            transcript: join(dir, `agent-${agentId}.jsonl`)
        });
    }

    return metas;
}

/*
 * The transcript of one agent a workflow started. Claude Code 2.1.282 keeps a folder per run under
 * `workflows` in the subagents folder, and nothing but the agent id ties an agent to its run.
 */
export async function findWorkflowAgent(subagentsDir: string, agentId: string): Promise<SubagentMeta | null> {
    if (!/^[\w-]+$/.test(agentId)) {
        return null;
    }

    const workflowsDir = join(subagentsDir, 'workflows');
    let runs: string[];

    try {
        runs = await readdir(workflowsDir);
    } catch {
        return null;
    }

    for (const run of runs) {
        const dir = join(workflowsDir, run);
        const transcript = join(dir, `agent-${agentId}.jsonl`);

        if (existsSync(transcript)) {
            return { agentId, toolUseId: null, parentAgentId: null, description: null, transcript };
        }
    }

    return null;
}

/*
 * One subagent transcript as thread items, read on from where the last read stopped: a transcript only
 * grows, and a panel that follows a working agent asks again every time a line lands. The lines have
 * the envelope of the main transcript, so an assistant or a tool result goes through the same mapping
 * the live stream does. A file that shrank or was rewritten is read again from the start under a new
 * thread, whose cursors then no longer match, so a client holding one is told the history expired.
 */
export class TranscriptProjection {
    readonly path: string;
    private thread!: ChatThread;
    private projector!: ThreadProjector;
    private protocol!: ClaudeProtocol;
    private offset = 0;
    private size = 0;
    private mtimeMs = 0;
    private lineTime = 0;
    private refreshing: Promise<unknown> = Promise.resolve();

    constructor(path: string) {
        this.path = path;
        this.reset();
    }

    /*
     * Reads what was added since the last call; false when the file is not there. One after another, since two at
     * once would start at the same offset, and never shared, since the one under way may miss the newest line.
     */
    refresh(): Promise<boolean> {
        const read = () => this.readAdded();
        const refreshed = this.refreshing.then(read, read);
        this.refreshing = refreshed;

        return refreshed;
    }

    private async readAdded(): Promise<boolean> {
        let info: { size: number; mtimeMs: number };

        try {
            info = await stat(this.path);
        } catch {
            return false;
        }

        if (info.size < this.size || info.mtimeMs < this.mtimeMs) {
            this.reset();
        }

        this.size = info.size;
        this.mtimeMs = info.mtimeMs;

        if (info.size > this.offset) {
            this.offset = await readLines(this.path, this.offset, info.size, CHUNK_BYTES, (line) => this.take(line));
        }

        return true;
    }

    items(): ChatItem[] {
        return this.thread.list().map(settledReading);
    }

    /* The page before `cursor`, or the newest page without one; the cursors are the thread's own. */
    page(limit: number, cursor?: string): ChatHistoryResult {
        const page = this.thread.history(limit, cursor);

        return { items: page.items.map(settledReading), history: page.history };
    }

    private reset(): void {
        const reading = readingThread('Claude', () => this.lineTime);
        this.thread = reading.thread;
        this.projector = reading.projector;
        this.protocol = new ClaudeProtocol();
        this.offset = 0;
        this.size = 0;
        this.mtimeMs = 0;
    }

    private take(line: string): void {
        if (line.trim() === '') {
            return;
        }

        let entry: unknown;

        try {
            entry = JSON.parse(line);
        } catch {
            return;
        }

        if (!isRecord(entry) || (entry.type !== 'user' && entry.type !== 'assistant' && entry.type !== 'attachment')) {
            return;
        }

        const time = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : Number.NaN;

        if (Number.isFinite(time)) {
            this.lineTime = time;
        }

        const steered = coordinatorText(entry);

        if (steered !== null) {
            this.addSpoken(entry, steered);

            return;
        }

        if (entry.type === 'attachment') {
            return;
        }

        const message = isRecord(entry.message) ? entry.message : {};
        const said = entry.type === 'user' ? spokenText(message.content) : null;

        if (said !== null) {
            // The prompt it was given, or a message sent to it later; a reminder or a notice the CLI slipped in is not somebody talking.
            if (spokenLine(entry, said)) {
                this.addSpoken(entry, said);
            }

            return;
        }

        for (const event of this.protocol.handle({ type: entry.type, message })) {
            this.projector.project(0, event);
        }
    }

    private addSpoken(entry: Record<string, unknown>, text: string): void {
        this.thread.upsert({
            id: `user-${str(entry.uuid) ?? this.thread.list().length}`,
            kind: 'user',
            createdAt: this.lineTime,
            turnId: null,
            text
        });
    }
}
