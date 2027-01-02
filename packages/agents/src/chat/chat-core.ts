import { join } from 'node:path';
import {
    ChatAttachmentUploadsSchema,
    generatedImageAttachment,
    holdsConversation,
    HOST_TASK_ORIGIN,
    taskIdOfRow,
    taskRowId,
    type AgentKind,
    type ChatAttachment,
    type ChatAttachResult,
    type ChatAttachmentUpload,
    type ChatBackgroundOutputResult,
    type ChatBookmark,
    type ChatCheckpointDiff,
    type ChatConfigurePayload,
    type ChatCreatePayload,
    type ChatEvent,
    type ChatHistoryResult,
    type ChatGoalAction,
    type ChatInfo,
    type ChatItem,
    type ChatNoteMessage,
    type ChatQueuedMessage,
    type ChatSecretItem,
    type ChatUiChoicePayload,
    type ChatUiQueryPayload,
    type ChatUiDiffPayload,
    type ChatUiLinkPayload,
    type ChatSkill,
    type ChatSubagentPayload,
    type ChatSubagentResult,
    type ChatTurnItem,
    type ChatVisual,
    type ModelSelection,
    type RuntimeMode,
    type Task
} from '@adecore/agent-contracts';
import { UI_FENCE_LANGUAGE } from '@adecore/intelligent-ui';
import { asError } from '@adecore/utils/errors';
import type { LimitsUpdate } from '../backends/limits.ts';
import type { ThreadProcess } from '../backends/threads.ts';
import { ChatError } from '../chat-error.ts';
import type { SpawnChatProcess } from '../chat-process.ts';
import { ClientSinks } from '../client-sinks.ts';
import { errorText } from '../error-text.ts';
import type { AgentEvent, AgentSink } from '../events.ts';
import { homeFolder } from '../home-folder.ts';
import type { OutboxOutcome } from '../outbox/outbox-worker.ts';
import { cliFolder, type Env } from '../providers/accounts/accounts.ts';
import { AccountError, definedEnv, isDefaultAccountOf, launchEnv, storedAccount, type AccountLaunches } from '../providers/accounts/launch.ts';
import { runsClaudeCode } from '../providers/provider.ts';
import type { ProviderRegistry } from '../providers/registry.ts';
import { readableAssistantText } from '../readable-text.ts';
import { SkillIndex, type SkillListOptions } from '../skills.ts';
import { defaultClaudeProjectsDir } from '../usage/roots.ts';
import type { AttachmentStore } from './attachment-store.ts';
import type { BackendRunner, CarriedBackend } from './backend-runner.ts';
import { commandLabel, isBackgroundWork, runsInBackground, type BackgroundWork } from './background-work.ts';
import type { BookmarkStore } from './bookmark-store.ts';
import { ChatLog, COMPACT_ABOVE_BYTES } from './chat-log.ts';
import {
    ChatSession,
    type ChatReferences,
    type ChatSendExtras,
    type LimitResumeHooks,
    type NoteDelivery,
    type PromptNotes,
    type ResumeDecision,
    type ResumeWords,
    type TurnCheckpoints
} from './chat-session.ts';
import { bookmarkSidecar, visualSidecar, type ChatSidecar, type ForkKept } from './chat-sidecar.ts';
import type { ChatRecord, ChatRecordExtras, ChatStore } from './chat-store.ts';
import { namedByOneShot, type ChatTitleInput } from './chat-title.ts';
import { ChildHolds } from './child-holds.ts';
import { findClaudeSession } from './claude-transcript.ts';
import { ComposerPreferences } from './composer-preferences.ts';
import { DeltaCoalescer } from './delta-coalescer.ts';
import { toldLost, type LostWork } from './lost-work.ts';
import { compactItems } from './payload-store.ts';
import { readSessionCarry } from './session-carry.ts';
import { SubagentReader, type SubagentReaderOptions } from './subagent-reader.ts';
import { clearedTaskIdsOf, clearedTasksExtras, DEFAULT_TASK_REMOVED_REASON, taskRowItems } from './task-rows.ts';
import type { ToolInputListener } from './tool-input-streams.ts';
import { ChatUiQueries, type ChatUiHost } from './ui-queries.ts';
import type { VisualInput, VisualStore } from './visual-store.ts';

/* A turn that was running when the host went down, and the attempt that would take it up again. */
export interface InterruptedRun {
    chatId: string;
    turnId: string;
    attempt: number;
}

type BookmarkableItem = Extract<ChatItem, { kind: 'user' | 'assistant' }>;

function withoutHidden(info: ChatInfo): ChatInfo {
    const { hidden: _hidden, ...rest } = info;

    return rest;
}

/* What keeps the queue of a chat from going on by itself. */
function holdOf(info: ChatInfo): readonly unknown[] {
    return [info.queuePaused === true, info.queueStops === true, info.queueAsked?.turnId ?? null];
}

/*
 * The hold as one value to compare. A turn that opens and ends while the queue is held may leave a limit, an error or a
 * stop as a newer reason under the same flags, so the turn counts, and so does the resume a limit is owed after it.
 */
function holdKey(info: ChatInfo): string {
    return JSON.stringify([...holdOf(info), info.activeTurnId, info.resumeAt ?? null]);
}

/* A message a person or the agent wrote in the chat's own thread; a subagent's words belong to its row. */
function isBookmarkable(item: ChatItem): item is BookmarkableItem {
    return item.kind === 'user' || (item.kind === 'assistant' && (item.parentToolUseId ?? null) === null);
}

/* The start of a message on one line; a message of only attachments is its file names. */
function excerptOf(item: BookmarkableItem): string {
    const files = item.kind === 'user' ? (item.attachments ?? []).map((attachment) => attachment.name).join(', ') : '';
    const text = item.kind === 'assistant' ? readableAssistantText(item) : item.text;

    return (text.trim() === '' ? files : text).replace(/\s+/g, ' ').trim();
}

// One process worked on the turn and one more may take it up after a restart; a loop of resumes could redo a command forever.
const MAX_ATTEMPTS = 2;

// Above this the record is big enough that rewriting it for every small change costs more than it saves.
const DEBOUNCE_ABOVE_BYTES = 256 * 1024;
const DEBOUNCE_MS = 500;

// Sends remembered by their request id, oldest out first; far more than a client repeats across one dropped connection.
const RECENT_SENDS = 512;

const DEFAULT_RESUME_WORDS: ResumeWords = {
    prompt: 'The app restarted while you were working on the previous message. Continue where you left off. Your last step may already have gone through: check that before you repeat one that must not happen twice, such as a push or a migration.',
    note: 'Resumed after a restart',
    preamble: null
};

/*
 * What a host adds to its chats. Every hook may be left out, and does nothing without it; none of them
 * knows the client, so a check of who asks belongs on the wire.
 */
export interface ChatCoreHooks {
    /*
     * Throws for a folder this chat may not start in; asked every time a chat is loaded, from disk too, and for the folder
     * a chat moves to. A new chat it refuses is never made; a stored one opens and refuses every start until it moves.
     */
    admit?(chatId: string, cwd: string): Promise<void>;
    /*
     * Where a stored chat whose folder `admit` refused continues, asked at its first start after that; null keeps the
     * refusal. `during` runs before the chat takes the folder, such as to move what its CLI keeps per folder.
     */
    fallbackFolder?(chatId: string, info: ChatInfo): Promise<{ cwd: string; during?: () => Promise<void> } | null>;
    /* Throws for a client that may not read this chat's UI blocks, asked before a link or a query is resolved. */
    admitUi?(chatId: string, clientId: string): Promise<void>;
    /* The start of a chat as the host wants it, when it planned one before the client asked; the core reads what this returns. */
    opening?(payload: ChatCreatePayload): ChatCreatePayload;
    /* The model a new chat starts on when the host already knows; the explicit one still wins. */
    openingSelection?(chatId: string, kind: AgentKind): ModelSelection | undefined;
    /*
     * The account a new chat starts under, given the one its start named (undefined for none);
     * undefined leaves it to the order of the accounts. Throws an `AccountError` to refuse the start.
     */
    openingAccount?(chatId: string, kind: AgentKind, named: string | undefined): string | undefined;
    /* The mode a chat runs in, which a host may narrow whatever its record or its client says. */
    runtimeModeFor?(chatId: string, mode: RuntimeMode): RuntimeMode;
    /* What the agent is told once at the start of every process of this chat, in place of `instructions`; null for nothing. */
    instructionsFor?(chatId: string): string | null;
    /* What of the instructions a resumed thread hears again in front of its next prompt, for a CLI that ignores them on a resume. */
    resumeNoteFor?(chatId: string): string | null;
    /* Instructions a resumed thread takes in again as a developer message, for a CLI that keeps those its thread started with; null when it holds them. */
    resumeInstructionsFor?(chatId: string): string | null;
    /*
     * Folders outside its working directory a chat's agent may reach without asking, absolute. Asked
     * before every turn, so a host can hand one over for as long as it is needed: a change starts the
     * next turn in a new process that resumes the thread, and never cuts a turn in flight.
     */
    foldersFor?(chatId: string): readonly string[];
    /*
     * Whether this chat's CLI loads the configuration of its working folder; false for a folder whose contents
     * the host does not trust. Asked before every turn, like the folders. A provider with `ignoresProjectConfig`
     * unset refuses the turn with `project-config-unsupported`, so a host can check the flag first.
     */
    projectConfigFor?(chatId: string): boolean;
    /*
     * The folder this chat's agent keeps its memory in, absolute; absent leaves it where the CLI puts it. Asked before
     * every turn, like the folders, and only for a chat on Claude Code.
     */
    memoryFolderFor?(chatId: string): string | undefined;
    /*
     * Whether this chat's CLI predicts the next prompt after each turn, which costs a model request of its own.
     * Asked when a process starts; absent predicts none.
     */
    promptSuggestionsFor?(chatId: string): boolean;
    /* Whether another agent delegated this chat its work, which a CLI may mark its session with. Asked when a process starts; absent is no. */
    subagentFor?(chatId: string): boolean;
    /* Whether no list of chats shows this one, which `ChatInfo.hidden` says to every client. */
    hiddenFor?(chatId: string): boolean;
    /* What the host says in front of a chat's next real prompt, beside what the chat keeps itself. */
    promptNotesFor?(chatId: string): PromptNotes | undefined;
    /*
     * What the agent hears in front of a prompt for what its text says, on every way a prompt is sent: a
     * person's, a steer, a wake. The thread shows none of it, and a slash command hears nothing.
     */
    promptHeardFor?(chatId: string, text: string): readonly string[];
    /*
     * The names of the host's own skills, asked before every prompt. A message picks them like a CLI's and
     * they stay in its text as typed, but no CLI gets one as a skill to run.
     */
    hostSkillsFor?(chatId: string): readonly string[];
    /*
     * Who follows the input of a call of `toolName` while the model still writes it, asked as each call of the main agent
     * begins; undefined keeps nothing of that call. The listener hears the whole text so far with every piece, and
     * `complete` or `broken` last. None of it reaches the thread, the log or a client. Only Claude Code streams inputs.
     */
    toolInputFor?(chatId: string, toolName: string): ToolInputListener | undefined;
    /*
     * A title the chat's CLI gave its session, pushed as an event or read from its transcript, as the host
     * wants it stored. A CLI names a session from the prompt, so a host can read its own words there as a
     * person should see them. Absent, the title stays as the CLI wrote it.
     */
    cliTitleFor?(chatId: string, title: string): string;
    /* How the chats, views and nodes a person attached to a message are named to the agent; without it they are dropped. */
    referencesFor?(chatId: string): ChatReferences | undefined;
    /* The environment of this chat's CLI before its account adds its own. */
    envFor?(chatId: string, base: Record<string, string>): Record<string, string | undefined>;
    /*
     * A chat loaded after a restart lost background work, and no turn of it is taken up again to say so.
     * The note is in the thread already; a host that wants the agent to hear it now owes a turn, which
     * `ChatSession.owesRestartWake` says is still owed. It runs while the chat still loads: owe the
     * turn and return, never await a request on this chat.
     */
    lostWork?(chatId: string, lost: LostWork): Promise<void>;
    /* A chat just loaded or made, its stored turns settled: what the host lays down in it above the task rows. */
    openingNotes?(session: ChatSession, stored: ChatRecord | null): void;
    /* A chat just loaded or made, its task rows laid; whatever else the host lays down in it goes here. */
    opened?(session: ChatSession, stored: ChatRecord | null): Promise<void>;
    recordExtras?(chatId: string): ChatRecordExtras;
    /*
     * The tasks a chat gave. The core lays a row for each in the thread when the chat opens, even when a crash
     * lost the write of one, and a clear hides the rows of these tasks for good; see `syncTaskRow`. While one still owes
     * the chat a wake, a goal's check does not send the agent on to poll for it.
     */
    taskRows?(chatId: string): readonly Task[];
    /*
     * A task by its id, whichever chat gave it, as it stands now. A fork copies the rows of its original and nothing
     * writes those again, so only the task says who gave it and which agent has it. Without it a row counts as it is
     * written: the core follows and stops the child it names, in a fork too.
     */
    taskOf?(taskId: string): Task | undefined;
    /* A clear is about to start; it waits for this. */
    clearing?(chatId: string): Promise<void>;
    /* The chat was cleared; what runs before the first await is in the record written right after. */
    cleared?(chatId: string): Promise<void>;
    /* The chat left memory for good, before its files go. */
    forgotten?(chatId: string): void;
    /* A record nobody had loaded was deleted; what the host keeps of it goes along. */
    deleted?(chatId: string): Promise<void>;
    /* The chat was removed; what the host keeps of it goes along. */
    removed?(chatId: string, chat: { info: ChatInfo; items: ChatItem[] }): Promise<void>;
    /* An event of a chat went out, after the observers and before the clients reading its thread. */
    broadcasted?(chatId: string, event: ChatEvent): void;
    /* When whoever opened this chat stopped it; a turn from before that is never taken up again. */
    endedAt?(chatId: string): number | null;
    /* Why a turn the host went down in stays down when `onInterruptedRun` says no, in the words of the note it ends with. */
    unownedReason?(chatId: string): string;
    /* How a turn the host went down in is taken up in this chat. */
    resumeWords?(chatId: string): Promise<ResumeWords>;
}

export interface ChatCoreOptions {
    intelligentUi?: ChatUiHost;
    // The info string that marks a UI fence in a reply, for a host that keeps a name of its own. The core compiles replies under it; the host reads it back as `uiFence` to write `uiSessionNote` with the same name.
    uiFenceLanguage?: string;
    providers: ProviderRegistry;
    // Where the threads are kept; without it a chat lives as long as the process.
    store?: ChatStore;
    // Takes a tree per turn; without it a turn has no checkpoint and the card falls back to the CLI's own changes.
    checkpoints?: TurnCheckpoints;
    // The environment every CLI starts in, `cliEnvironment` for one that holds nothing of another host.
    env?: Record<string, string | undefined>;
    // What the agent is told once, at the start of every process, when the host has one note for every chat.
    instructions?: string;
    spawn?: SpawnChatProcess;
    // Runs the backends outside this process, so a running turn goes on while the host is replaced; without it a CLI ends with the host.
    runner?: BackendRunner;
    skills?: SkillIndex;
    attachments: AttachmentStore;
    bookmarks?: BookmarkStore;
    // Pages agents publish in a chat; their files go in the same attachment folders.
    visuals?: VisualStore;
    // What the host keeps per chat beside the bookmarks and visuals, which the core keeps with them: out of the chat list, removed with the chat, copied into a fork.
    sidecars?: readonly ChatSidecar[];
    // Why a canceled task's note says it was canceled when the task has no result of its own.
    taskRemovedReason?: string;
    // What a running turn says about the plan its CLI runs on; the usage monitor takes it from here.
    onLimits?: (update: LimitsUpdate) => void;
    // Where Claude Code's own name for a session is read, in the projects folder of the chat's account; for a provider that runs Claude Code.
    claudeTitles?: { forSession(agentSessionId: string, projectsDir: string, cwd: string): Promise<string | null> };
    // A generated name: asked for a chat whose CLI names nothing itself, and for any provider under the generated title policy.
    // `input.account` and `input.env` are the chat's own; the one-shot run takes that env (`suggestChatTitle` does).
    nameChat?: (provider: AgentKind, input: ChatTitleInput) => Promise<string | null>;
    // Read when a title arrives or is requested, so changing the host's choice also reaches open chats.
    titlePolicy?: (chatId: string, provider: AgentKind) => 'native' | 'generated';
    // Where a subagent's whole conversation is read and how its growth is noticed.
    subagents?: Pick<SubagentReaderOptions, 'seams' | 'now'> & {
        /* Where Claude Code keeps the projects of its default account; empty when it has none on this machine. */
        claudeProjectsDir?: string;
    };
    /*
     * Asked when a chat is loaded with a turn that could be resumed: true once the resume is owed,
     * and the turn stays running. False, or without it, the turn ends aborted with a note that says why.
     */
    onInterruptedRun?: (run: InterruptedRun) => Promise<boolean>;
    // Where a turn that stopped on a limit is owed a resume on a clock, when the host allows it.
    limitResume?: {
        allowed(): boolean;
        now(): number;
        owe(chatId: string, turnId: string, at: number): Promise<void>;
        lapse(chatId: string): Promise<void>;
        owed(chatId: string): boolean;
    };
    // The accounts a chat may run under; without them every chat runs under its CLI's default account.
    accounts?: AccountLaunches;
    hooks?: ChatCoreHooks;
    /*
     * How long a chat stays in memory once nobody reads it and nothing is under way; after that its
     * idle CLI ends and only its info stays, for `list`, until something loads it again. Without it, or
     * without a store, a loaded chat stays until it is removed or the host stops.
     */
    unloadAfterMs?: number;
    /*
     * How long the CLI of a chat stays once the chat said nothing more and nothing is under way, whoever
     * reads it. The chat itself stays, and its next message starts a process that resumes the conversation.
     * Without it an idle CLI lives as long as its chat is in memory.
     */
    releaseProcessAfterMs?: number;
}

/*
 * The chats of one host: a `ChatSession` per chat, its record and its log, and the clients that read
 * them. Everything here holds for any host. What a host adds (notes for the agent, rows of its own,
 * what a clear or a removal takes along) it adds through `ChatCoreOptions.hooks`. A host holds a core and
 * calls its public methods; the state behind them stays here.
 */
export class ChatCore {
    private readonly bookmarks: BookmarkStore | null;
    private readonly visuals: VisualStore | null;
    private readonly providers: ProviderRegistry;
    private readonly store: ChatStore | null;
    private readonly accounts: AccountLaunches | null;
    private readonly attachments: AttachmentStore;
    private readonly env: Record<string, string>;
    private readonly hooks: ChatCoreHooks;
    private readonly chats = new Map<string, ChatSession>();
    private readonly creating = new Map<string, Promise<ChatInfo>>();
    // The relocations under way, settled (never rejected) when each ends.
    private readonly relocations = new Map<string, Promise<void>>();
    private readonly sinks = new ClientSinks<AgentEvent>((clientId) => this.composerPreferences.forget(clientId));
    private readonly attached = new Map<string, Set<string>>();
    // How often a chat's bookmarks or visuals changed, so an attach can tell that its read went stale before it joined.
    private readonly listChanges = new Map<string, number>();
    private readonly coalescers = new Map<string, DeltaCoalescer>();
    // Set for good once the host goes down.
    private closing = false;
    // What is read from the store now. A read may write an old record back in its new form.
    private readonly reading = new Set<Promise<unknown>>();
    private readonly subagents: SubagentReader;
    // A send under a request id, by chat and that id, so its repeat answers the same and sends nothing twice.
    private readonly recentSends = new Map<string, Promise<{ queued: boolean; turnId: string }>>();
    /*
     * A chat a client follows a task from stays loaded, since its row and the events of its tasks say which agent
     * to follow. A client that lets go or disconnects ends its own, and a clear, a removal or a shutdown ends them all.
     */
    private readonly childHolds = new ChildHolds(
        (clientId, chatId, toolUseId) => this.sendTo(clientId, { event: 'chat.subagentChanged', payload: { chatId, toolUseId } }),
        // The unload that came due while it was followed found it in use, and nothing else asks again.
        (chatId) => {
            if (this.chats.has(chatId)) {
                this.scheduleUnload(chatId);
            }
        }
    );
    /* Where Claude Code keeps the projects of its default account on this machine; empty when it has none. */
    readonly claudeProjectsDir: string;
    readonly composerPreferences = new ComposerPreferences();
    private readonly uiQueries: ChatUiQueries | null;
    /* The info string of the UI fences the core compiles replies under, which `uiSessionNote` must be written with. */
    readonly uiFence: string;
    private readonly sidecars: readonly ChatSidecar[];
    private readonly taskRemovedReason: string;
    // The tasks whose rows a clear hid, per chat; the record keeps them as extras.
    private readonly clearedTasks = new Map<string, Set<string>>();
    private readonly checkpoints: TurnCheckpoints | null;
    private readonly instructions: string | null;
    private readonly skillIndex: SkillIndex;
    private readonly onLimits: ((update: LimitsUpdate) => void) | null;
    private readonly spawn: SpawnChatProcess | null;
    private readonly runner: BackendRunner | null;
    // What `chat.status` last said about each chat, so the broadcast is one per change and not one per info event.
    private readonly announced = new Map<string, string>();
    // What holds the queue of each loaded chat, and the seq of the event that last changed it.
    private readonly holds = new Map<string, { held: string; seq: number }>();
    private readonly logs = new Map<string, ChatLog>();
    // How big each record was the last time it went to disk, and the writes waiting for a big one.
    private readonly sizes = new Map<string, number>();
    private readonly waiting = new Map<string, ReturnType<typeof setTimeout>>();
    // What the last record held that no event carries (preambles, an owed history, the host's extras, captured UI access), as its JSON.
    private readonly unlogged = new Map<string, string>();
    // The write in flight per chat, so the next one queues behind it instead of racing it.
    private readonly writes = new Map<string, Promise<void>>();
    // When each chat last said anything, which is what a chat has instead of a hook event.
    private readonly activity = new Map<string, number>();
    private readonly observers = new Set<AgentSink>();
    private readonly claudeTitles: ChatCoreOptions['claudeTitles'] | null;
    private readonly nameChat: ChatCoreOptions['nameChat'] | null;
    private readonly titlePolicy: ChatCoreOptions['titlePolicy'] | null;
    private readonly onInterruptedRun: ChatCoreOptions['onInterruptedRun'] | null;
    private readonly limitResume: ChatCoreOptions['limitResume'] | null;
    private readonly unloadAfterMs: number | null;
    private readonly unloadTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly releaseProcessAfterMs: number | null;
    private readonly releaseTimers = new Map<string, ReturnType<typeof setTimeout>>();
    // The last info of each chat that left memory, so `list` still answers what it was doing.
    private readonly unloadedInfo = new Map<string, ChatInfo>();

    constructor(options: ChatCoreOptions) {
        this.uiQueries = options.intelligentUi ? new ChatUiQueries(options.intelligentUi) : null;
        this.uiFence = options.uiFenceLanguage || UI_FENCE_LANGUAGE;
        this.taskRemovedReason = options.taskRemovedReason ?? DEFAULT_TASK_REMOVED_REASON;
        this.providers = options.providers;
        this.store = options.store ?? null;
        this.bookmarks = options.bookmarks ?? null;
        this.visuals = options.visuals ?? null;
        this.sidecars = [
            ...(options.bookmarks ? [bookmarkSidecar(options.bookmarks)] : []),
            ...(options.visuals ? [visualSidecar(options.visuals)] : []),
            ...(options.sidecars ?? [])
        ];

        for (const sidecar of this.sidecars) {
            this.store?.keepApart((name) => sidecar.owns?.(name) === true);
        }

        this.accounts = options.accounts ?? null;
        this.attachments = options.attachments;
        this.checkpoints = options.checkpoints ?? null;
        this.instructions = options.instructions ?? null;
        this.skillIndex = options.skills ?? new SkillIndex();
        this.onLimits = options.onLimits ?? null;
        this.claudeTitles = options.claudeTitles ?? null;
        this.nameChat = options.nameChat ?? null;
        this.titlePolicy = options.titlePolicy ?? null;
        this.onInterruptedRun = options.onInterruptedRun ?? null;
        this.limitResume = options.limitResume ?? null;
        this.unloadAfterMs = options.store && options.unloadAfterMs !== undefined ? options.unloadAfterMs : null;
        this.releaseProcessAfterMs = options.releaseProcessAfterMs ?? null;
        this.hooks = options.hooks ?? {};

        this.spawn = options.spawn ?? null;
        this.runner = options.runner ?? null;
        this.env = definedEnv(options.env ?? process.env);

        // Only whoever reads the thread has anything to point a bookmark at or to place a visual in, so the lists go where the thread goes.
        this.bookmarks?.listen((chatId, bookmarks) => {
            this.listChanged(chatId);

            for (const clientId of this.attached.get(chatId) ?? []) {
                this.sinks.to(clientId, { event: 'chat.bookmarks', payload: { chatId, bookmarks } });
            }
        });

        this.visuals?.listen((chatId, visuals) => {
            this.listChanged(chatId);

            for (const clientId of this.attached.get(chatId) ?? []) {
                this.sinks.to(clientId, { event: 'chat.visuals', payload: { chatId, visuals } });
            }
        });

        this.claudeProjectsDir = options.subagents?.claudeProjectsDir ?? defaultClaudeProjectsDir(options.env ?? process.env);

        this.subagents = new SubagentReader({
            ...options.subagents,
            claudeProjectsDirOf: (info) => this.claudeProjectsDirOf(info),
            sourceOf: (info) => this.providers.get(info.provider).subagentSource,
            chatInfo: (chatId) => this.readChatInfo(chatId),
            chat: (chatId) => {
                const session = this.chats.get(chatId);

                return session
                    ? {
                          info: session.info,
                          running: session.running,
                          items: () => session.thread.list(),
                          listThreadItems: (params) => session.listThreadItems(params),
                          noteNative: (toolUseId, native) => session.noteSubagentNative(toolUseId, native),
                          runsSubagent: (toolUseId) => session.runsSubagent(toolUseId)
                      }
                    : null;
            },
            threadsOf: (info) => {
                const threads = this.providers.get(info.provider).threads;

                return threads === undefined ? undefined : { threads, process: this.threadProcess(info) };
            },
            notify: (clientId, event) => this.sinks.to(clientId, { event: 'chat.subagentChanged', payload: event })
        });
    }

    /*
     * How an app-server is started for a question about a thread of this chat, under its account, apart from any chat's
     * own process. It runs the provider's plain command, without the additions a launch gets.
     */
    threadProcess(info: Pick<ChatInfo, 'cwd' | 'account' | 'provider'>): ThreadProcess {
        return {
            command: this.providers.get(info.provider).command,
            cwd: info.cwd,
            env: definedEnv(launchEnv(this.accounts, info.provider, info.account, this.env)),
            ...(this.spawn ? { spawn: this.spawn } : {})
        };
    }

    /*
     * Where Claude Code keeps the projects of this chat: in the configuration folder of its provider when that has one
     * of its own, else in that of its account. Empty for an account this machine does not have, or a chat on another CLI.
     */
    claudeProjectsDirOf(info: Pick<ChatInfo, 'account' | 'provider'>): string {
        const folder = this.claudeConfigDirOf(info);

        if (folder === undefined) {
            return this.claudeProjectsDir;
        }

        return folder === null ? '' : join(folder, 'projects');
    }

    /* Where the CLI of this provider and account reads its own skills and plugins, when that is not the default place. */
    private skillOptionsOf(info: Pick<ChatInfo, 'account' | 'provider'>): SkillListOptions {
        // The accounts link the skills of this folder into their own, so it holds for every account.
        if (info.provider === 'antigravity') {
            return this.env.GEMINI_HOME ? { geminiHome: cliFolder(this.providers.get(info.provider), this.env) } : {};
        }

        const folder = this.claudeConfigDirOf(info);

        return folder ? { claudeConfigDir: folder } : {};
    }

    /* The configuration folder of Claude Code for this provider and account: undefined for the default one, null where there is none. */
    private claudeConfigDirOf(info: Pick<ChatInfo, 'account' | 'provider'>): string | null | undefined {
        const runtime = this.providers.get(info.provider).claudeCode;

        if (runtime === undefined) {
            return null;
        }

        if (runtime.configDir !== undefined) {
            return runtime.configDir;
        }

        if (isDefaultAccountOf(info.provider, info.account)) {
            return undefined;
        }

        return this.accounts?.transcriptFolder(info.provider, info.account) ?? null;
    }

    canContinue(kind: AgentKind, from: string | undefined, to: string | undefined): boolean {
        if ((from ?? kind) === (to ?? kind)) {
            return true;
        }

        return this.accounts?.canContinue(kind, from, to) ?? false;
    }

    /* The account a start names, after the host had its say; with no account named, the top account of the CLI that is on. */
    openingAccount(chatId: string, kind: AgentKind, named: string | undefined): string | undefined {
        return this.hooks.openingAccount?.(chatId, kind, named) ?? named ?? this.accounts?.defaultFor?.(kind);
    }

    /* Throws for an account a CLI of this kind cannot start under on this machine. */
    requireAccount(kind: AgentKind, account: string | undefined): void {
        launchEnv(this.accounts, kind, account, this.env);
    }

    /*
     * Asks the host for a name under the account the chat runs under, with the environment its own CLI
     * starts with, so a one-shot run never reads the plan of another account. No name for an account
     * this machine cannot start.
     */
    private async askName(
        nameChat: NonNullable<ChatCoreOptions['nameChat']>,
        kind: AgentKind,
        account: string | undefined,
        base: Env,
        input: ChatTitleInput
    ): Promise<string | null> {
        let env: Record<string, string>;

        try {
            env = definedEnv(launchEnv(this.accounts, kind, account, base));
        } catch {
            return null;
        }

        const named = storedAccount(kind, account);

        return nameChat(kind, { ...input, env, ...(named === undefined ? {} : { account: named }) });
    }

    accountLabel(kind: AgentKind, account: string | undefined): string {
        const id = account ?? kind;
        const label = this.accounts?.labelOf(id) ?? id;

        // The default account goes by its CLI's name until a person names it.
        return label === kind ? this.providers.get(kind).name : label;
    }

    /* A chat as it stands: the thread in memory, else the record on disk; null when this host has no such chat. */
    async readChat(chatId: string): Promise<{ info: ChatInfo; items: ChatItem[] } | null> {
        await this.loaded(chatId);
        const session = this.chats.get(chatId);

        if (session) {
            return session.thread.snapshot();
        }

        const stored = await this.trackRead(async () => this.store?.read(chatId));

        return stored ? { info: stored.info, items: stored.items } : null;
    }

    /* The info `readChat` would give, without validating the thread of a chat that is not in memory. */
    async readChatInfo(chatId: string): Promise<ChatInfo | null> {
        await this.loaded(chatId);
        const session = this.chats.get(chatId);

        if (session) {
            return session.info;
        }

        return (await this.trackRead(async () => this.store?.readInfo(chatId))) ?? null;
    }

    /*
     * The agent session a chat goes on in, as `readChat` would say it, from memory or else from the head
     * of the chat's record, so a host asking about many chats it never opened validates no thread. Null
     * when the chat has none or this host has no such chat.
     */
    async agentSessionIdOf(chatId: string): Promise<string | null> {
        await this.loaded(chatId);
        const session = this.chats.get(chatId);

        if (session) {
            return session.info.agentSessionId;
        }

        const cheap = await this.store?.agentSessionId(chatId).catch(() => undefined);

        if (cheap !== undefined) {
            return cheap;
        }

        return (await this.readChat(chatId))?.info.agentSessionId ?? null;
    }

    /* What a chat of this CLI starts with when nobody else says: the model named, else the newest composer pick, in that CLI's catalog. */
    startingPoint(provider: AgentKind, selection?: ModelSelection): { selection: ModelSelection; runtimeMode?: RuntimeMode; contextWindow: number | null } {
        const catalog = this.providers.get(provider).catalog;
        const preference = this.composerPreferences.for(provider);
        const normalized = catalog.normalize(selection ?? preference.selection);

        return {
            selection: normalized,
            ...(preference.runtimeMode ? { runtimeMode: preference.runtimeMode } : {}),
            contextWindow: catalog.contextWindowFor(normalized)
        };
    }

    /*
     * An observer only notes things (a record, a file) and never acts: a turn sent from inside an
     * event runs in the first chat's call stack and is gone in a crash.
     */
    observe(sink: AgentSink): () => void {
        this.observers.add(sink);

        return () => {
            this.observers.delete(sink);
        };
    }

    subscribe(clientId: string, sink: AgentSink): () => void {
        return this.sinks.subscribe(clientId, sink);
    }

    /* Sends one client an event of the host's own, such as a change to something it follows that no chat event carries. */
    sendTo(clientId: string, event: AgentEvent): void {
        this.sinks.to(clientId, event);
    }

    /* Registers a chat; nothing is spawned until the first message. An existing chat answers its current info. */
    create(requested: ChatCreatePayload): Promise<ChatInfo> {
        const payload = this.hooks.opening?.(requested) ?? requested;
        // A create in flight has the chat in the map before its first prompt is sent, so a second caller waits for all of it.
        const inFlight = this.creating.get(payload.chatId);

        if (inFlight) {
            return inFlight;
        }

        const existing = this.chats.get(payload.chatId);

        if (existing) {
            return Promise.resolve(existing.info);
        }

        const created = this.createNow(payload).finally(() => this.creating.delete(payload.chatId));
        this.creating.set(payload.chatId, created);

        return created;
    }

    /* Every chat comes into memory through here, so a refusal here holds for every caller. */
    private async createNow(payload: ChatCreatePayload): Promise<ChatInfo> {
        const runner = this.runner;
        const carried = runner?.carried(payload.chatId) ?? null;

        try {
            return await this.open(payload, carried);
        } catch (e) {
            // Nobody else will ask for it, and a CLI nobody hears must not go on. A host that closes leaves it for the next one.
            const leftForNext = this.closing && runner?.handsOver() === true;

            if (!leftForNext && this.chats.get(payload.chatId)?.running !== true) {
                carried?.drop();
            }

            throw e;
        }
    }

    private async open(payload: ChatCreatePayload, carried: CarriedBackend | null): Promise<ChatInfo> {
        const stored = await this.readToLoad(async () => this.store?.read(payload.chatId));

        if (!stored && (await this.readToLoad(async () => this.store?.unreadable(payload.chatId)))) {
            throw new ChatError('chat-unreadable', `The record of chat ${payload.chatId} cannot be read by this version, so it is left as it is`);
        }

        // A thread on disk keeps its provider; the selection it stored only makes sense in that catalog.
        const kind = stored?.info.provider ?? payload.provider ?? this.providers.kinds()[0];

        if (kind === undefined) {
            throw new ChatError('chat-unsupported', 'This host offers no agent CLI');
        }

        const provider = this.providers.get(kind);
        const catalog = provider.catalog;
        const selection = catalog.normalize(stored?.info.selection ?? this.hooks.openingSelection?.(payload.chatId, kind) ?? payload.selection);
        const cwd = stored?.info.cwd ?? payload.cwd ?? homeFolder(this.env);
        const startRefusal = await this.admitOnLoad(payload.chatId, cwd, stored !== null && stored !== undefined);
        // A thread on disk keeps its account too. One it lost still opens, and says why on its next turn.
        // A new one without an account takes the host's choice, else the top account of this CLI that is on.
        // It is checked as named, before the default account loses its id, so one that is turned off is refused too.
        const requested = stored ? undefined : this.openingAccount(payload.chatId, kind, payload.account);

        if (!stored) {
            this.requireAccount(kind, requested);
        }

        const account = stored ? stored.info.account : storedAccount(kind, requested);

        const narrowed = (mode: RuntimeMode): RuntimeMode => (this.hooks.runtimeModeFor ? this.hooks.runtimeModeFor(payload.chatId, mode) : mode);

        // Asked again for a chat on disk, since the host may have listed it since.
        const hidden = this.hooks.hiddenFor?.(payload.chatId) ? { hidden: true } : {};

        const info: ChatInfo = stored?.info
            ? { ...withoutHidden(stored.info), runtimeMode: narrowed(stored.info.runtimeMode), ...hidden }
            : {
                  ...hidden,
                  chatId: payload.chatId,
                  provider: kind,
                  ...(account === undefined ? {} : { account }),
                  cwd,
                  agentSessionId: payload.resume ?? null,
                  model: null,
                  selection,
                  runtimeMode: narrowed(payload.runtimeMode ?? 'full-access'),
                  status: 'idle',
                  running: false,
                  activeTurnId: null,
                  slashCommands: [],
                  usage: { contextTokens: 0, contextWindow: catalog.contextWindowFor(selection), costUsd: 0, turns: 0 },
                  createdAt: Date.now()
              };

        const carry = stored ? readSessionCarry(carried?.state) : null;

        if (carry === null) {
            carried?.drop();
        }

        const resume: ResumeDecision = stored && carry === null ? await this.owedResume(payload.chatId, stored) : { resumeTurnId: null, reason: null };
        const claudeTitles = this.claudeTitles;
        const nameChat = this.nameChat;
        const titlePolicy = this.titlePolicy;
        const runner = this.runner;
        const base = this.hooks.envFor ? this.hooks.envFor(payload.chatId, this.env) : this.env;
        const log = await this.readToLoad(() => this.openLog(payload.chatId, stored ?? null));
        this.logs.set(payload.chatId, log);
        // Which event before the load set the hold is not kept, so only a client that read the chat since then may lift it.
        this.holds.set(payload.chatId, { held: holdKey(info), seq: log.seq });
        const promptNotes = this.hooks.promptNotesFor?.(payload.chatId);
        const references = this.hooks.referencesFor?.(payload.chatId);

        const session = new ChatSession({
            info,
            uiFenceLanguage: this.uiFence,
            ...(this.uiQueries ? { ui: { schemas: this.uiQueries.schemas, observe: (item, final) => this.uiQueries!.observe(session, item, final) } } : {}),
            items: stored?.items ?? [],
            preambles: stored?.preambles ?? [],
            historyOwed: stored?.historyOwed === true,
            uiAccess: stored?.uiAccess ?? {},
            provider,
            ...(this.spawn ? { spawn: this.spawn } : {}),
            ...(runner ? { createBackend: (launch, host) => runner.create({ chatId: payload.chatId, provider }, launch, host) } : {}),
            env: (chatAccount) => {
                const env = definedEnv(launchEnv(this.accounts, kind, chatAccount, base));
                this.accounts?.launched?.(kind, chatAccount);

                return env;
            },
            accountLabel: (chatAccount) => this.accountLabel(kind, chatAccount),
            saveGeneratedImage: (ref, upload) => this.attachments.saveGenerated(payload.chatId, ref, upload),
            instructions: () => (this.hooks.instructionsFor ? this.hooks.instructionsFor(payload.chatId) : this.instructions),
            resumeNote: () => this.hooks.resumeNoteFor?.(payload.chatId) ?? null,
            resumeInstructions: () => this.hooks.resumeInstructionsFor?.(payload.chatId) ?? null,
            folders: () => this.hooks.foldersFor?.(payload.chatId) ?? [],
            projectConfig: () => this.hooks.projectConfigFor?.(payload.chatId) ?? true,
            memoryFolder: () => this.hooks.memoryFolderFor?.(payload.chatId),
            promptSuggestions: () => this.hooks.promptSuggestionsFor?.(payload.chatId) ?? false,
            subagent: () => this.hooks.subagentFor?.(payload.chatId) ?? false,
            owesWake: () => (this.hooks.taskRows?.(payload.chatId) ?? []).some((task) => task.wake === 'pending'),
            promptHeard: (text) => this.hooks.promptHeardFor?.(payload.chatId, text) ?? [],
            hostSkills: () => this.hooks.hostSkillsFor?.(payload.chatId) ?? [],
            cliTitle: (title) => this.hooks.cliTitleFor?.(payload.chatId, title) ?? title,
            onSuggestion: (suggestion) => {
                for (const clientId of this.attached.get(payload.chatId) ?? []) {
                    this.sinks.to(clientId, { event: 'chat.suggestion', payload: { chatId: payload.chatId, suggestion } });
                }
            },
            ...(this.hooks.toolInputFor ? { toolInput: (toolName: string) => this.hooks.toolInputFor?.(payload.chatId, toolName) } : {}),
            ...(promptNotes ? { promptNotes } : {}),
            ...(references ? { references } : {}),
            ...(this.checkpoints ? { checkpoints: this.checkpoints } : {}),
            emit: (event: ChatEvent) => this.emit(payload.chatId, event),
            ...(this.onLimits ? { onLimits: this.onLimits } : {}),
            persist: () => this.persist(payload.chatId),
            save: () => this.persistNow(payload.chatId),
            persistSoon: () => this.persistSoon(payload.chatId),
            ...(runsClaudeCode(provider) && claudeTitles
                ? { readTitle: (agentSessionId: string) => claudeTitles.forSession(agentSessionId, this.claudeProjectsDirOf(session.info), session.info.cwd) }
                : {}),
            ...(nameChat && (namedByOneShot(provider) || titlePolicy)
                ? {
                      nameThread: (input: ChatTitleInput) => this.askName(nameChat, kind, session.info.account, base, input),
                      ...(namedByOneShot(provider) ? { namedByOneShot: true } : {})
                  }
                : {}),
            ...(titlePolicy ? { titlePolicy: () => titlePolicy(payload.chatId, kind) } : {}),
            ...(runsClaudeCode(provider)
                ? { findTranscript: (agentSessionId: string) => findClaudeSession(this.claudeProjectsDirOf(session.info), agentSessionId, session.info.cwd) }
                : {}),
            ...(runsClaudeCode(provider) ? { subagentSettlement: (toolUseId: string) => this.subagents.claudeSettlement(payload.chatId, toolUseId) } : {}),
            ...(this.limitResume ? { limitResume: limitHooks(this.limitResume, payload.chatId) } : {}),
            ...(this.hooks.fallbackFolder ? { fallbackFolder: () => this.fallbackFolderOf(session) } : {})
        });

        // A shutdown that began since the last read, from a callback of the host for one, found no chat to end.
        if (this.closing) {
            this.logs.get(session.id)?.close();
            this.logs.delete(session.id);
            this.holds.delete(session.id);
        }

        this.refuseOnceClosing();
        this.chats.set(session.id, session);
        this.unloadedInfo.delete(session.id);
        session.refuseStarts(startRefusal);

        if (carry !== null && carried !== null) {
            session.takeUp(carry, carried);
        } else if (stored) {
            session.settleStored(selection, resume);
            session.settleOwedResume();
            const lost = await session.settleOrphanedSubagents();

            // Only tells the host; a host that fails to hear it must not leave the chat half loaded.
            if (lost !== null && !lost.resumed) {
                try {
                    await this.hooks.lostWork?.(session.id, lost);
                } catch (e) {
                    console.error(`Reporting the lost work of chat ${session.id} failed:`, errorText(e));
                }
            }
        }

        this.clearedTasks.set(session.id, new Set(clearedTaskIdsOf(stored?.extras ?? {})));
        this.hooks.openingNotes?.(session, stored ?? null);

        for (const task of this.hooks.taskRows?.(session.id) ?? []) {
            this.upsertTaskRow(session, task);
        }

        await this.hooks.opened?.(session, stored ?? null);
        session.sendHeldByLostWork();
        // A chat loaded for someone who never attaches, such as a host reading it, leaves again on its own.
        this.scheduleUnload(session.id);

        return session.info;
    }

    /* A read of the store that loading a chat needs, which a shutdown waits for and does not let begin. */
    private async readToLoad<Result>(read: () => Promise<Result>): Promise<Result> {
        this.refuseOnceClosing();

        return this.trackRead(read);
    }

    /* A read of the store that a shutdown waits for, so a record it writes back is on disk before another host opens the folder. */
    private async trackRead<Result>(read: () => Promise<Result>): Promise<Result> {
        const reading = read();
        this.reading.add(reading);

        try {
            return await reading;
        } finally {
            this.reading.delete(reading);
        }
    }

    private refuseOnceClosing(): void {
        if (this.closing) {
            throw new ChatError('host-closing', 'The host is shutting down');
        }
    }

    async storedBackground(chatId: string): Promise<{ turnId: string | null; items: BackgroundWork[]; commands: string[]; goal: boolean }> {
        const record = await this.trackRead(async () => this.store?.read(chatId));
        const items = record?.items ?? [];

        const background = items.filter((item): item is BackgroundWork => isBackgroundWork(item) && (runsInBackground(item) || toldLost(items, item.id)));

        const last = items.findLast((item) => item.kind === 'turn');

        return {
            turnId: background.at(-1)?.turnId ?? last?.id ?? null,
            items: background,
            commands: (record?.info.background ?? []).map(commandLabel),
            goal: record?.info.goal?.status === 'active'
        };
    }

    save(chatId: string): Promise<void> {
        return this.persistNow(chatId, true);
    }

    isLoading(chatId: string): boolean {
        return this.creating.has(chatId);
    }

    configure(payload: ChatConfigurePayload): ChatInfo {
        const session = this.require(payload.chatId);

        if (payload.account !== undefined) {
            this.refuseWhileRelocating(payload.chatId);
            this.switchAccount(session, payload.account);
        }

        return session.configure(payload);
    }

    /*
     * Any account of the chat's CLI before its first turn. After it only one that reads the same
     * transcripts, since the CLI would not find the conversation in another folder.
     */
    switchAccount(session: ChatSession, requested: string): void {
        const { provider: kind, account: from } = session.info;
        const to = storedAccount(kind, requested);

        if (to === from) {
            return;
        }

        // As named, so a switch to the default account is refused while it is turned off, and one the host turned off for this chat too.
        this.hooks.openingAccount?.(session.id, kind, requested);
        this.requireAccount(kind, requested);
        if (holdsConversation(session.info) && !this.canContinue(kind, from, to)) {
            const label = this.accountLabel(kind, to);

            throw new AccountError(
                'account-incompatible',
                `This conversation is kept by the account '${this.accountLabel(kind, from)}', which '${label}' cannot read. Fork the chat to continue on '${label}'.`
            );
        }

        session.setAccount(to);
    }

    /*
     * With `since` a client that was here a moment ago gets only what came after it, when the log still
     * holds all of that; otherwise the whole thread, or its newest page with `historyLimit`. A client that
     * takes pages gets one too when it missed more than `COMPACT_ABOVE_BYTES`: a link may refuse a frame that
     * holds it all, and the client would then come back with the same `since` for good.
     */
    attach(chatId: string, clientId: string, historyLimit?: number, since?: number): ChatAttachResult {
        const session = this.require(chatId);
        let clients = this.attached.get(chatId);

        if (!clients) {
            clients = new Set();
            this.attached.set(chatId, clients);
        }

        // The snapshot already holds the text of a delta that is waiting, so it goes out before this
        // client is on the list: the text is either in the snapshot or in the stream, never both.
        this.coalescers.get(chatId)?.flush();
        clients.add(clientId);
        this.cancelUnload(chatId);
        const log = this.logs.get(chatId)!;
        const events = since === undefined ? null : log.after(since, historyLimit === undefined ? undefined : COMPACT_ABOVE_BYTES);

        if (events !== null) {
            return { info: session.info, items: [], events: [...events, ...session.uiPreviews], seq: log.seq };
        }

        if (historyLimit === undefined) {
            const snapshot = session.thread.snapshot();

            return { ...snapshot, info: session.info, items: session.previewItems(snapshot.items), seq: log.seq };
        }

        const page = session.thread.history(historyLimit);

        return {
            ...page,
            info: session.info,
            items: session.previewItems(page.items),
            pending: session.previewItems(session.thread.pending()),
            subagents: session.thread.subagentsBefore(page.history.start),
            workflows: session.thread.workflowsBefore(page.history.start),
            outline: session.thread.outlineBefore(page.history.start),
            seq: log.seq
        };
    }

    /*
     * `attach` with the chat's bookmarks and visuals. They are read before the client joins, and
     * read again when either changed during the read, so a change reaches the client in the answer
     * or as `chat.bookmarks` or `chat.visuals` and never falls between the two. A file that cannot be
     * read leaves its list out rather than the thread. With `create` the chat is made first, as `create` makes it.
     */
    async attachWithBookmarks(
        chatId: string,
        clientId: string,
        historyLimit?: number,
        since?: number,
        create?: Omit<ChatCreatePayload, 'chatId'>
    ): Promise<ChatAttachResult> {
        // A client that only watches a chat sends no create, so a chat on disk nobody loaded since the host started is loaded for it.
        await this.loaded(chatId);

        if (create) {
            await this.create({ ...create, chatId });
        } else if (!this.chats.has(chatId) && (await this.store?.has(chatId)) === true) {
            await this.create({ chatId });
        }

        this.require(chatId);

        const unreadable = (what: string) => (e: unknown) => {
            console.error(`The ${what} of chat ${chatId} could not be read:`, errorText(e));

            return undefined;
        };

        let bookmarks: ChatBookmark[] | undefined;
        let visuals: ChatVisual[] | undefined;
        let changes: number | undefined;

        do {
            changes = this.listChanges.get(chatId);

            [bookmarks, visuals] = await Promise.all([
                this.bookmarks?.read(chatId).catch(unreadable('bookmarks')),
                this.visuals?.list(chatId).catch(unreadable('visuals'))
            ]);
        } while (this.listChanges.get(chatId) !== changes);

        const result = this.attach(chatId, clientId, historyLimit, since);

        // A reply before the page has a tick only while a bookmark is on it, which only this read knows.
        if (result.outline !== undefined && result.history !== undefined && bookmarks !== undefined && bookmarks.length > 0) {
            const marked = new Set(bookmarks.map((bookmark) => bookmark.itemId));
            result.outline = this.require(chatId).thread.outlineBefore(result.history.start, marked);
        }

        const suggestion = this.require(chatId).suggestion;

        return {
            ...result,
            ...(bookmarks === undefined ? {} : { bookmarks }),
            ...(visuals === undefined ? {} : { visuals }),
            ...(suggestion === null ? {} : { suggestion })
        };
    }

    private listChanged(chatId: string): void {
        this.listChanges.set(chatId, (this.listChanges.get(chatId) ?? 0) + 1);
    }

    /* Marks a message of the chat's own thread; a message that already has one keeps it. */
    addBookmark(chatId: string, itemId: string, name?: string): Promise<ChatBookmark[]> {
        const item = this.require(chatId).thread.get(itemId);

        if (!item || !isBookmarkable(item)) {
            throw new ChatError('item-not-found', `Chat ${chatId} has no message ${itemId} to bookmark`);
        }

        return this.requireBookmarks().add(chatId, { itemId, excerpt: excerptOf(item), ...(name === undefined ? {} : { name }) }, Date.now());
    }

    renameBookmark(chatId: string, itemId: string, name: string): Promise<ChatBookmark[]> {
        this.require(chatId);

        return this.requireBookmarks().rename(chatId, itemId, name);
    }

    removeBookmark(chatId: string, itemId: string): Promise<ChatBookmark[]> {
        this.require(chatId);

        return this.requireBookmarks().remove(chatId, itemId);
    }

    private requireBookmarks(): BookmarkStore {
        if (!this.bookmarks) {
            throw new ChatError('chat-unsupported', 'This host keeps no bookmarks');
        }

        return this.bookmarks;
    }

    /*
     * Publishes a page an agent made in a chat, for an app's own agent command. Without a `turnId` it
     * belongs to the turn that is running, if one is. The chat may be one nobody loaded.
     */
    async publishVisual(chatId: string, input: VisualInput): Promise<ChatVisual> {
        const visuals = this.requireVisuals();
        await this.loaded(chatId);

        if (!(await this.hasStored(chatId))) {
            throw new ChatError('chat-not-found', `No chat ${chatId}`);
        }

        const turnId = input.turnId ?? this.chats.get(chatId)?.info.activeTurnId ?? undefined;

        return visuals.publish(chatId, turnId === undefined ? input : { ...input, turnId });
    }

    /* The visuals of a chat in the order they were published. */
    listVisuals(chatId: string): Promise<ChatVisual[]> {
        return this.requireVisuals().list(chatId);
    }

    removeVisual(chatId: string, visualId: string): Promise<ChatVisual[]> {
        this.require(chatId);

        return this.requireVisuals().remove(chatId, visualId);
    }

    private requireVisuals(): VisualStore {
        if (!this.visuals) {
            throw new ChatError('chat-unsupported', 'This host keeps no visuals');
        }

        return this.visuals;
    }

    /* The page of a chat's thread before `cursor`, or its newest page without one. */
    history(chatId: string, cursor?: string, limit?: number): ChatHistoryResult {
        const session = this.require(chatId);
        this.coalescers.get(chatId)?.flush();

        return session.thread.history(limit, cursor);
    }

    detach(chatId: string, clientId: string): void {
        this.coalescers.get(chatId)?.flush();
        this.attached.get(chatId)?.delete(clientId);
        this.scheduleUnload(chatId);
    }

    detachAll(clientId: string): void {
        for (const [chatId, clients] of this.attached) {
            if (clients.has(clientId)) {
                this.coalescers.get(chatId)?.flush();
                clients.delete(clientId);
                this.scheduleUnload(chatId);
            }
        }

        this.subagents.releaseClient(clientId);

        this.childHolds.releaseClient(clientId);
    }

    /* The node that has the task of a row of this chat, or null for a subagent of the CLI's own. */
    private taskChildOf(chatId: string, toolUseId: string): string | null {
        const row = this.get(chatId)?.thread.find('subagent', (item) => item.toolUseId === toolUseId);

        if (row?.origin !== HOST_TASK_ORIGIN) {
            return null;
        }

        return this.taskOfRow(row)?.childId ?? row.childId ?? null;
    }

    private taskOfRow(row: { id: string; origin?: string }): Task | undefined {
        const taskId = taskIdOfRow(row);

        return taskId === null ? undefined : this.hooks.taskOf?.(taskId);
    }

    /*
     * Hands `read` the chat of the agent that has the task of a row. Loading takes a while, and the task may go to
     * another agent meanwhile, also when the one before has no chat or fails to load. `read` runs at once after the
     * last look, so no handover falls in between.
     */
    private async readTaskChild<Result>(chatId: string, toolUseId: string, childId: string, read: (child: ChatSession) => Result): Promise<Result> {
        const loaded = await this.loadStored(childId).then(
            (child) => ({ child }),
            (error: unknown) => ({ error })
        );
        const current = this.taskChildOf(chatId, toolUseId);

        if (current !== null && current !== childId) {
            return this.readTaskChild(chatId, toolUseId, current, read);
        }

        if ('error' in loaded) {
            throw loaded.error;
        }

        if (!loaded.child) {
            throw new ChatError('chat-unsupported', 'This task runs in a terminal or has not started; its node shows what it does');
        }

        return read(loaded.child);
    }

    /*
     * A row a task opened reads the child's own thread, a page at a time like the chat's history, and
     * holding it tells the client whenever an item of that thread lands; a delta alone does not.
     */
    private async childConversation(clientId: string, payload: ChatSubagentPayload, childId: string): Promise<ChatSubagentResult> {
        const { chatId, toolUseId } = payload;
        const opening = payload.watch === true ? this.childHolds.open({ clientId, parentId: chatId, toolUseId }) : null;

        try {
            return await this.readTaskChild(chatId, toolUseId, childId, (child) => {
                const page = this.history(child.id, payload.cursor, payload.limit ?? 60);

                if (opening !== null) {
                    this.childHolds.acquire(opening, child.id);
                }

                return {
                    items: page.items,
                    history: page.history,
                    pending: child.thread.pending(),
                    // The closed set a result carries; the child's thread is that CLI's conversation.
                    source: this.providers.get(child.info.provider).subagentSource ?? 'claude-transcript',
                    context: { provider: child.info.provider, cwd: child.info.cwd, chatId: child.id },
                    live: child.info.activeTurnId !== null
                };
            });
        } finally {
            if (opening !== null) {
                this.childHolds.cancel(opening);
            }
        }
    }

    /*
     * A page of a subagent's own conversation. Letting go comes before the read, so a panel that closes
     * on a conversation that is gone still lets go; holding comes after it, so a hold is only ever on
     * something that was found.
     */
    async subagent(clientId: string, payload: ChatSubagentPayload): Promise<ChatSubagentResult> {
        if (payload.watch === false) {
            this.childHolds.release(clientId, payload.chatId, payload.toolUseId);
        }

        const childId = this.taskChildOf(payload.chatId, payload.toolUseId);

        if (childId !== null) {
            return this.childConversation(clientId, payload, childId);
        }

        if (payload.watch === false) {
            this.subagents.release(clientId, payload.chatId, payload.toolUseId);
        }

        const result = await this.subagents.read(payload.chatId, payload.toolUseId, payload.cursor, payload.limit);
        await this.chats.get(payload.chatId)?.recheckOrphan(payload.toolUseId);

        if (payload.watch === true) {
            this.subagents.hold(clientId, payload.chatId, payload.toolUseId);
        }

        return result;
    }

    /*
     * Stops a running subagent, through `stopNode` for a host task, on the agent that has the task now.
     * With the `taskOf` hook a task this chat did not give is refused, since a fork copies the rows of
     * its original. The CLI that started its own subagent ends it with `stop_task` and the parent keeps
     * working. Without such a process the row is only marked, and only while no turn runs, since stopping
     * that turn is the composer's Stop.
     */
    async stopSubagent(chatId: string, toolUseId: string, stopNode?: (nodeId: string, reason: string) => Promise<void>): Promise<void> {
        await this.loaded(chatId);
        const session = this.require(chatId);
        const row = session.thread.find('subagent', (item) => item.toolUseId === toolUseId);

        if (!row) {
            throw new ChatError('subagent-not-found', 'This chat has no such sub-agent');
        }

        if (row.status !== 'running') {
            return;
        }

        if (row.origin === HOST_TASK_ORIGIN) {
            const task = this.taskOfRow(row);

            if (this.hooks.taskOf && !task) {
                throw new ChatError('task-not-found', 'This task no longer exists');
            }

            if (task && task.parentId !== chatId) {
                throw new ChatError('task-of-other-chat', 'This chat did not give this task. Stop it in the chat that did');
            }

            if (task && task.status !== 'open') {
                return;
            }

            const childId = task?.childId ?? row.childId;

            if (childId === undefined || !stopNode) {
                throw new ChatError('chat-unsupported', 'This task cannot be stopped from here; stop its node instead');
            }

            await stopNode(childId, 'a person stopped it');

            return;
        }

        session.stopSubagent(toolUseId);
    }

    /* Ends a command or a monitor a chat's CLI runs in the background, for a person who pressed Stop on it. */
    async stopTask(chatId: string, taskId: string): Promise<void> {
        await this.loaded(chatId);
        await this.require(chatId).stopTask(taskId);
    }

    /* The end of what a background command of a chat wrote, for a person who follows it. */
    async backgroundOutput(chatId: string, taskId: string): Promise<ChatBackgroundOutputResult> {
        await this.loaded(chatId);

        return await this.require(chatId).backgroundOutput(taskId, (itemId) => this.toolOutput(chatId, itemId));
    }

    async goal(chatId: string, action: ChatGoalAction): Promise<void> {
        await this.loaded(chatId);
        await this.require(chatId).goal(action);
    }

    /* The whole conversation of a host child or CLI subagent, for an agent that reads it as text. */
    async subagentItems(chatId: string, toolUseId: string): Promise<ChatItem[]> {
        const childId = this.taskChildOf(chatId, toolUseId);

        if (childId !== null) {
            return this.readTaskChild(chatId, toolUseId, childId, (child) => child.thread.list());
        }

        return this.subagents.readAll(chatId, toolUseId);
    }

    /* Whether a chat has a thread on disk, for work that must not make an empty chat of an id it only remembers. */
    async hasStored(chatId: string): Promise<boolean> {
        return this.chats.has(chatId) || (await this.store?.has(chatId)) === true;
    }

    /*
     * Writes the whole record of a chat nobody has loaded, such as a fork's thread before anyone opens it.
     * The files its messages and generated images point at are copied into its own folder, so removing
     * the chat they came from leaves them. `historyOwed` says the preambles hand the CLI the earlier
     * conversation as text, as a fork to another CLI does, so the chat has nothing to compact until it went out.
     */
    async writeRecord(chatId: string, info: ChatInfo, items: ChatItem[], preambles: string[] = [], options: { historyOwed?: boolean } = {}): Promise<void> {
        if (!this.store) {
            throw new ChatError('chat-unsupported', 'This host keeps no chat records');
        }

        if (this.chats.has(chatId) || this.creating.has(chatId)) {
            throw new ChatError('chat-busy', `Chat ${chatId} is already loaded`);
        }

        const copies = new Map<string, Promise<ChatAttachment>>();

        const copy = (attachment: ChatAttachment): Promise<ChatAttachment> => {
            let pending = copies.get(attachment.id);

            if (!pending) {
                pending = this.attachments.copy(chatId, attachment);
                copies.set(attachment.id, pending);
            }

            return pending;
        };

        const copied = await Promise.all(
            items.map(async (item): Promise<ChatItem> => {
                if (item.kind === 'user' && item.attachments?.length) {
                    return { ...item, attachments: await Promise.all(item.attachments.map(copy)) };
                }

                const generated = generatedImageAttachment(item);

                if (item.kind === 'tool' && generated) {
                    return { ...item, input: { ...(item.input as Record<string, unknown>), attachment: await copy(generated) } };
                }

                return item;
            })
        );

        await this.store.write(chatId, info, copied, { seq: 0, resetSeq: 0 }, preambles, {}, {}, options.historyOwed === true);
    }

    /*
     * Removes what a chat nobody loaded keeps on disk: its record and log, attachments and sidecars.
     * False, with nothing removed, for a chat that is loaded or loading; `kill` removes that one.
     */
    async deleteRecord(chatId: string): Promise<boolean> {
        if (this.chats.has(chatId) || this.creating.has(chatId)) {
            return false;
        }

        this.unloadedInfo.delete(chatId);

        await Promise.all([this.store?.delete(chatId), this.attachments.removeAll(chatId), this.removeSidecars(chatId)]);
        await this.hooks.deleted?.(chatId);

        return true;
    }

    /* The turn a chat took last, read off the record without loading a chat nobody has; null before its first. */
    async lastTurn(chatId: string): Promise<ChatTurnItem | null> {
        const session = this.chats.get(chatId);

        if (session) {
            return session.thread.find('turn', () => true) ?? null;
        }

        const stored = await this.trackRead(async () => this.store?.read(chatId));

        return stored?.items.findLast((item): item is ChatTurnItem => item.kind === 'turn') ?? null;
    }

    /* What became of messages shown as waiting in a chat. One nobody has loaded catches up when it next takes a turn. */
    settleMessages(chatId: string, messages: ReadonlyArray<{ from: string; text: string }>, state: 'heard' | 'dropped'): void {
        this.chats.get(chatId)?.settleMessages(messages, state);
    }

    /* Lets messages join a chat's running turn; false when it holds none that can take them. */
    steerMessages(chatId: string, steer: { text: string; preamble: string }): Promise<boolean> {
        return this.chats.get(chatId)?.steerMessages(steer) ?? Promise.resolve(false);
    }

    /* A line from the host in a chat's thread, loading the chat when nobody has; nothing for a chat that is gone. */
    async addNote(chatId: string, level: 'info' | 'warning' | 'error', text: string, message?: ChatNoteMessage): Promise<void> {
        const session = await this.loadStored(chatId);
        session?.addNote(level, text, message);
    }

    /* The record of a request for a secret in a chat's thread, loading the chat when nobody has; nothing for a chat that is gone. */
    async addSecret(chatId: string, secret: Pick<ChatSecretItem, 'label' | 'outcome' | 'fields'>): Promise<void> {
        const session = await this.loadStored(chatId);
        session?.addSecret(secret);
    }

    /*
     * Leaves a note and its preamble in a chat, loading that chat when nobody has; false when it was
     * there already, or when the id has no chat at all (a terminal), which never gets one made for it.
     */
    async deliverNote(chatId: string, delivery: NoteDelivery): Promise<boolean> {
        const session = await this.loadStored(chatId);

        return session?.deliverNote(delivery) ?? false;
    }

    /*
     * Answers whether the message went into the chat's queue because a turn was still running. The
     * uploads become files first, so a queued message carries paths and never its own bytes.
     */
    async send(
        chatId: string,
        text: string,
        extras: ChatSendExtras = {},
        uploads: ChatAttachmentUpload[] = [],
        requestId?: string
    ): Promise<{ queued: boolean; turnId: string }> {
        if (requestId === undefined) {
            return this.sendOnce(chatId, text, extras, uploads);
        }

        const key = `${chatId}\u0000${requestId}`;
        const earlier = this.recentSends.get(key);

        if (earlier !== undefined) {
            return earlier;
        }

        // Taken by the host before a restart, which the thread remembers and `recentSends` does not.
        const taken = this.chats.get(chatId)?.sentUnder(requestId) ?? null;

        if (taken !== null) {
            return taken;
        }

        const sending = this.sendOnce(chatId, text, { ...extras, requestId }, uploads);
        this.recentSends.set(key, sending);

        if (this.recentSends.size > RECENT_SENDS) {
            this.recentSends.delete(this.recentSends.keys().next().value!);
        }

        // A send that failed sent nothing, so its repeat goes out as a new one.
        sending.catch(() => this.recentSends.delete(key));

        return sending;
    }

    private async sendOnce(
        chatId: string,
        text: string,
        extras: ChatSendExtras,
        uploads: ChatAttachmentUpload[]
    ): Promise<{ queued: boolean; turnId: string }> {
        const attachments = await this.saveUploads(chatId, uploads);

        return this.require(chatId).sendInput(text, { ...extras, ...(attachments.length > 0 ? { attachments } : {}) });
    }

    /*
     * Writes the uploads of a message to files. The chat may leave memory meanwhile and is loaded again then, or be
     * removed, so the caller asks for its session only after this.
     */
    private async saveUploads(chatId: string, uploads: ChatAttachmentUpload[]): Promise<ChatAttachment[]> {
        this.require(chatId);
        const checked = ChatAttachmentUploadsSchema.safeParse(uploads);

        if (!checked.success) {
            throw new ChatError('invalid-attachments', checked.error.issues[0]!.message);
        }

        const attachments = await Promise.all(uploads.map((upload) => this.attachments.save(chatId, upload)));

        if (this.unloadedInfo.has(chatId)) {
            await this.create({ chatId });
        }

        return attachments;
    }

    async linkUi(payload: ChatUiLinkPayload, clientId: string) {
        const uiQueries = await this.uiQueriesFor(payload.chatId, clientId, 'resolving its UI links');

        return uiQueries.link(this.require(payload.chatId), payload);
    }

    async diffUi(payload: ChatUiDiffPayload, clientId: string) {
        const uiQueries = await this.uiQueriesFor(payload.chatId, clientId, 'reading its UI diffs');

        return uiQueries.diff(this.require(payload.chatId), payload);
    }

    async queryUi(payload: ChatUiQueryPayload, clientId: string) {
        const uiQueries = await this.uiQueriesFor(payload.chatId, clientId, 'reading its UI queries');

        return uiQueries.query(this.require(payload.chatId), payload);
    }

    private async uiQueriesFor(chatId: string, clientId: string, doing: string): Promise<ChatUiQueries> {
        await this.hooks.admitUi?.(chatId, clientId);

        if (!this.attached.get(chatId)?.has(clientId)) {
            throw new ChatError('refused-query', `Attach to the chat before ${doing}.`);
        }

        if (!this.uiQueries) {
            throw new ChatError('refused-query', 'This host does not provide UI query sources.');
        }

        return this.uiQueries;
    }

    async choose(payload: ChatUiChoicePayload, clientId: string): Promise<{ queued: boolean; turnId: string }> {
        if (!this.attached.get(payload.chatId)?.has(clientId)) {
            throw new ChatError('refused-query', 'Attach to the chat before answering its UI.');
        }

        const queries = await this.uiQueries?.choiceValues(this.require(payload.chatId), payload);
        const result = this.require(payload.chatId).choose(payload, queries);
        await this.persisted(payload.chatId);

        return result;
    }

    /* The file behind an attachment id: what this chat's thread or queue says it is, or a visual's page. */
    attachment(chatId: string, id: string): ChatAttachment | null {
        const session = this.chats.get(chatId);

        if (!session) {
            return null;
        }

        for (const item of session.thread.list()) {
            const generated = generatedImageAttachment(item);
            const found = item.kind === 'user' ? item.attachments?.find((attachment) => attachment.id === id) : generated?.id === id ? generated : null;

            if (found) {
                return found;
            }
        }

        for (const message of session.info.queue ?? []) {
            const found = message.attachments?.find((attachment) => attachment.id === id);

            if (found) {
                return found;
            }
        }

        return this.visuals?.attachment(chatId, id) ?? null;
    }

    /*
     * The file behind an attachment id, also of a chat nobody loaded since the host started: a visual's page is known
     * to the store only once it read that chat's list.
     */
    async findAttachment(chatId: string, id: string): Promise<ChatAttachment | null> {
        const found = this.attachment(chatId, id);

        if (found !== null || !this.visuals) {
            return found;
        }

        await this.visuals.list(chatId).catch((e: unknown) => console.error(`The visuals of chat ${chatId} could not be read:`, errorText(e)));

        return this.visuals.attachment(chatId, id);
    }

    /* Gives a fork what every sidecar keeps of the original, one after the other; `deleteRecord` takes it back. */
    async copySidecars(fromChatId: string, toChatId: string, kept: ForkKept): Promise<void> {
        for (const sidecar of this.sidecars) {
            await sidecar.copyChat?.(fromChatId, toChatId, kept);
        }
    }

    private removeSidecars(chatId: string): Promise<unknown> {
        return Promise.all(this.sidecars.map((sidecar) => sidecar.removeChat?.(chatId)));
    }

    /*
     * Writes the row of a task into the chat that gave it, when that chat is loaded; opening a chat lays every row down
     * anyway. Whoever follows the task's conversation goes along to the agent that has it now.
     */
    syncTaskRow(task: Task): void {
        const session = this.chats.get(task.parentId);

        if (session) {
            this.upsertTaskRow(session, task);
        }

        const toolUseId = taskRowId(task.id);
        this.childHolds.follow(toolUseId, (chatId) => this.taskChildOf(chatId, toolUseId));
    }

    private upsertTaskRow(session: ChatSession, task: Task): void {
        if (this.clearedTasks.get(session.id)?.has(task.id)) {
            return;
        }

        session.upsertItems(taskRowItems(session, task, this.taskRemovedReason));
    }

    private extrasOf(chatId: string): ChatRecordExtras {
        return { ...this.hooks.recordExtras?.(chatId), ...clearedTasksExtras(this.clearedTasks.get(chatId)) };
    }

    /* As `send`, the uploads become files first, so the message in the queue carries paths and never its own bytes. */
    async editQueued(
        chatId: string,
        messageId: string,
        text: string,
        extras: ChatSendExtras = {},
        uploads: ChatAttachmentUpload[] = []
    ): Promise<ChatQueuedMessage | null> {
        const attachments = await this.saveUploads(chatId, uploads);

        return this.require(chatId).editQueued(messageId, text, { ...extras, ...(attachments.length > 0 ? { attachments } : {}) });
    }

    unqueue(chatId: string, messageId: string): ChatQueuedMessage {
        const message = this.require(chatId).unqueue(messageId);

        if (!message) {
            throw new ChatError('request-not-found', `No queued message ${messageId} in chat ${chatId}`);
        }

        return message;
    }

    /* Puts a queued message behind the one `after` names, or first; false when nothing waits under that id. */
    moveQueued(chatId: string, messageId: string, after: string | null): boolean {
        return this.require(chatId).moveQueued(messageId, after);
    }

    /*
     * A person's own pause of the queue after the task that runs, or its end. With `seq` the end is refused once
     * something else holds the queue than at that seq, so a late press never lifts a hold the person did not see. A seq
     * the log did not reach was read before the chat was made again under its id.
     */
    stopQueue(chatId: string, stops: boolean, seq?: number): void {
        const session = this.require(chatId);

        if (!stops && seq !== undefined && (seq < (this.holds.get(chatId)?.seq ?? 0) || seq > (this.logs.get(chatId)?.seq ?? 0))) {
            throw new ChatError('request-not-found', `What holds the queue of chat ${chatId} is not what it was at ${seq}`);
        }

        session.stopQueue(stops);
    }

    sendNow(chatId: string, messageId: string): void {
        if (!this.require(chatId).sendNow(messageId)) {
            throw new ChatError('request-not-found', `No queued message ${messageId} in chat ${chatId}`);
        }
    }

    async skills(chatId: string): Promise<ChatSkill[]> {
        const session = this.require(chatId);

        if (!this.runsSkills(session.info.provider)) {
            return [];
        }

        return session.skills(() => this.skillIndex.list(session.info.provider, session.info.cwd, this.skillOptionsOf(session.info)));
    }

    /*
     * What a CLI would run as a skill in a folder before any chat of it exists there, such as for a prompt saved to send later.
     * Without an account, the default one's.
     */
    async skillsIn(provider: AgentKind, cwd: string, account?: string): Promise<ChatSkill[]> {
        return this.runsSkills(provider) ? this.skillIndex.list(provider, cwd, this.skillOptionsOf({ provider, account })) : [];
    }

    private runsSkills(provider: AgentKind): boolean {
        return this.providers.get(provider).capabilities.skills !== false;
    }

    /* Ends the chat's CLI and keeps its conversation; the next message resumes it in a process that reads its skills and plugins again. */
    async restart(chatId: string): Promise<void> {
        const session = this.require(chatId);
        this.refuseWhileRelocating(chatId);
        const ended = session.restart();
        this.skillIndex.forget(session.info.provider, session.info.cwd, this.skillOptionsOf(session.info));
        await ended;
    }

    compact(chatId: string): void {
        const session = this.require(chatId);
        this.refuseWhileRelocating(chatId);

        if (session.busy) {
            throw new ChatError('chat-busy', `Chat ${chatId} is still working on the previous message`);
        }

        session.compact();
    }

    /* Empties the thread and drops the CLI's session and the chat's sidecars; `force` stops a turn that is in the way. The rows of the tasks the chat gave stay hidden for good. */
    async clear(chatId: string, force = false): Promise<void> {
        const session = this.require(chatId);
        this.refuseWhileRelocating(chatId);

        if (session.busy && !force) {
            throw new ChatError('chat-busy', `Chat ${chatId} is still working on the previous message`);
        }

        await this.hooks.clearing?.(chatId);
        const ended = session.clear(force);
        this.childHolds.releaseParent(chatId);
        const hidden = this.clearedTasks.get(chatId) ?? new Set<string>();

        for (const task of this.hooks.taskRows?.(chatId) ?? []) {
            hidden.add(task.id);
        }

        this.clearedTasks.set(chatId, hidden);
        // Before the record is written, so what it takes along from the record is gone from the write as well.
        const cleared = this.hooks.cleared?.(chatId);
        // A debounced write still waiting holds the old thread and must not land after the empty one.
        this.cancelWaiting(chatId);

        // Folded right away: every line before the reset describes a thread that is gone.
        await Promise.all([this.persistNow(chatId, true), ended.then(() => this.attachments.removeAll(chatId)), this.removeSidecars(chatId), cleared]);
    }

    /*
     * Stops the running turn; with `subagents` also marks the CLI's own subagents stopped, which that turn no longer
     * waits on. `byPerson` is set only where a person pressed Stop, never for an agent or a clock.
     */
    cancel(chatId: string, subagents = false, byPerson = false): void {
        const session = this.require(chatId);
        session.cancel(false, byPerson);

        if (subagents) {
            session.markSubagentsStopped();
        }
    }

    /* What a turn changed against the tree it started from, whole also where the thread keeps only its first diffs; null when it has no checkpoint. */
    async turnDiff(chatId: string, turnId: string): Promise<ChatCheckpointDiff | null> {
        const session = this.require(chatId);
        const turn = session.thread.get(turnId);

        if (turn?.kind === 'turn' && turn.checkpointDiffRef && this.store) {
            return await this.store.readDiff(chatId, turn.checkpointDiffRef.id);
        }

        return await session.turnDiff(turnId);
    }

    /* The whole of what a tool call answered, also where the thread keeps only its beginning. */
    async toolOutput(chatId: string, itemId: string): Promise<string | null> {
        const tool = this.require(chatId).thread.get(itemId);

        if (tool?.kind !== 'tool') {
            throw new ChatError('item-not-found', `No tool call ${itemId} in chat ${chatId}`);
        }

        if (!tool.outputRef || !this.store) {
            return tool.output;
        }

        return await this.store.readPayload(chatId, tool.outputRef.id);
    }

    approve(chatId: string, requestId: string, decision: 'allow' | 'allow-always' | 'deny', message?: string): void {
        if (!this.require(chatId).approve(requestId, decision, message)) {
            throw new ChatError('request-not-found', `Nothing waits for approval ${requestId}`);
        }
    }

    answer(chatId: string, requestId: string, answers: Record<string, string>): void {
        if (!this.require(chatId).answer(requestId, answers)) {
            throw new ChatError('request-not-found', `No question waits under ${requestId}`);
        }
    }

    dismiss(chatId: string, itemId: string): void {
        if (!this.require(chatId).dismiss(itemId)) {
            throw new ChatError('request-not-found', `No question to dismiss under ${itemId}`);
        }
    }

    /* Holds a chat at `needs-you` for what the host asks a person; false for a chat that is not here. */
    holdForPerson(chatId: string, key: string): boolean {
        const session = this.chats.get(chatId);
        session?.holdForPerson(key);

        return session !== undefined;
    }

    releaseHold(chatId: string, key: string): void {
        this.chats.get(chatId)?.releaseHold(key);
    }

    /*
     * Moves a loaded chat to another working folder. `during` is the host's own work and runs with the CLI
     * already ended; messages sent meanwhile queue and go out in the new folder. Any throw keeps the old folder.
     */
    async relocate(chatId: string, cwd: string, during?: () => Promise<void>): Promise<ChatInfo> {
        const session = this.require(chatId);
        this.refuseUnlessRelocatable(session);
        const running = this.relocateNow(session, cwd, during);

        const tracked = running.then(
            () => undefined,
            () => undefined
        );

        this.relocations.set(chatId, tracked);

        try {
            return await running;
        } finally {
            this.relocations.delete(chatId);
        }
    }

    /* Whether a relocation of the chat is under way, which a host that forks or copies the chat has to refuse. */
    isRelocating(chatId: string): boolean {
        return this.relocations.has(chatId);
    }

    /*
     * Asks the host about the folder of a chat being loaded. A new chat in a refused folder is never made; a stored one
     * still opens, since reading its thread starts nothing, and keeps the refusal for every start until it moves.
     */
    private async admitOnLoad(chatId: string, cwd: string, stored: boolean): Promise<Error | null> {
        try {
            await this.hooks.admit?.(chatId, cwd);

            return null;
        } catch (e) {
            if (!stored) {
                throw e;
            }

            return asError(e);
        }
    }

    private async fallbackFolderOf(session: ChatSession): Promise<string | null> {
        const fallback = await this.hooks.fallbackFolder?.(session.id, session.info);

        if (!fallback) {
            return null;
        }

        await this.hooks.admit?.(session.id, fallback.cwd);
        await fallback.during?.();
        this.skillIndex.forget(session.info.provider, session.info.cwd, this.skillOptionsOf(session.info));

        return fallback.cwd;
    }

    private async relocateNow(session: ChatSession, cwd: string, during: (() => Promise<void>) | undefined): Promise<ChatInfo> {
        const chatId = session.id;
        await this.hooks.admit?.(chatId, cwd);

        // A message sent while the folder was asked about may have opened a turn.
        if (!session.relocatable) {
            throw this.busyRelocating(chatId);
        }

        const previous = session.info.cwd;
        session.beginRelocate();

        try {
            await session.dropProcess();
            await during?.();
            session.setCwd(cwd);
            await this.persistNow(chatId, true);
            session.refuseStarts(null);
        } catch (e) {
            session.setCwd(previous);

            throw e;
        } finally {
            session.endRelocate();
        }

        this.skillIndex.forget(session.info.provider, previous, this.skillOptionsOf(session.info));

        return session.info;
    }

    private refuseUnlessRelocatable(session: ChatSession): void {
        if (this.relocations.has(session.id) || !session.relocatable) {
            throw this.busyRelocating(session.id);
        }
    }

    private busyRelocating(chatId: string): ChatError {
        return new ChatError('chat-busy', `Chat ${chatId} is still working; stop it before moving it to another folder`);
    }

    private refuseWhileRelocating(chatId: string): void {
        if (this.relocations.has(chatId)) {
            throw new ChatError('chat-busy', `Chat ${chatId} is being moved to another folder`);
        }
    }

    /* Removes a chat: its CLI, its record, its log, its attachments and its sidecars. */
    async kill(chatId: string): Promise<void> {
        await this.loaded(chatId);
        const moving = this.relocations.get(chatId);

        if (moving) {
            await moving;
        }

        const session = this.require(chatId);
        // A write already out would put the record back after the delete.
        const writing = this.writes.get(chatId);
        const ended = session.dispose();
        this.forgetLoaded(chatId);
        this.attached.delete(chatId);
        this.unloadedInfo.delete(chatId);
        const snapshot = session.thread.snapshot();
        this.hooks.forgotten?.(chatId);
        this.clearedTasks.delete(chatId);

        await writing;
        await ended;

        await Promise.all([
            this.store?.delete(chatId),
            this.attachments.removeAll(chatId),
            this.removeSidecars(chatId),
            this.hooks.removed?.(chatId, snapshot)
        ]);
    }

    /*
     * Ends the CLI of a chat and keeps its thread. A chat nobody loaded has no CLI to end, and a host
     * that must not resume its turn later says so through `endedAt`. `keepResume` leaves a resume owed
     * after a limit standing, for a host that puts the chat away and holds that work until it is back.
     */
    async stop(chatId: string, reason: string, options: { keepResume?: boolean } = {}): Promise<void> {
        await this.loaded(chatId);
        this.chats.get(chatId)?.end(reason, options);
    }

    /* The chats with a CLI process, for a process monitor. */
    /* `quietNoted` is set once the open turn told the person its CLI went quiet. */
    processTargets(): { id: string; pid: number; provider: AgentKind; status: ChatInfo['status']; updatedAt: number; quietNoted: boolean }[] {
        const targets = [];

        for (const [id, session] of this.chats) {
            const pid = session.pid;

            if (pid !== null) {
                targets.push({
                    id,
                    pid,
                    provider: session.info.provider,
                    status: session.info.status,
                    updatedAt: this.activity.get(id) ?? 0,
                    quietNoted: session.quietNoted
                });
            }
        }

        return targets;
    }

    list(): ChatInfo[] {
        return [...[...this.chats.values()].map((session) => session.info), ...this.unloadedInfo.values()];
    }

    /*
     * Ends the CLI of a chat that has no use for it now and keeps its conversation: no turn, request, hold
     * or move is under way, and the process holds no background work or goal. Answers whether a process
     * ended. The next message starts one that resumes the conversation, as after `restart`.
     */
    async releaseProcess(chatId: string): Promise<boolean> {
        const session = this.chats.get(chatId);

        if (!session || session.pid === null || !session.relocatable || this.relocations.has(chatId) || this.creating.has(chatId)) {
            return false;
        }

        await session.dropProcess();

        return true;
    }

    /*
     * Leaves a chat on disk alone once memory has no use for it: nobody reads it or follows the
     * conversation of one of its tasks, nothing is under way or owed, its CLI holds no work, and it
     * holds no preamble that is asked again before it is said (`NoteDelivery.holds`). A CLI left idle
     * ends with it, or every chat nobody reads would keep a process for good. Answers whether it left.
     * The next create, attach or note loads it again from its record, as after a restart.
     */
    async unloadIdle(chatId: string): Promise<boolean> {
        this.cancelUnload(chatId);

        if (!this.unloadable(chatId)) {
            return false;
        }

        // Before the record is written, so the info that stays listed says no process runs.
        if (this.chats.get(chatId)?.pid != null) {
            await this.releaseProcess(chatId);
            // Letting go said so in the thread, which counts the chat's time again.
            this.cancelUnload(chatId);
        }

        await this.persistNow(chatId, true);
        const session = this.chats.get(chatId);

        // Someone may have attached or sent while the record was written.
        if (!session || !this.unloadable(chatId)) {
            return false;
        }

        this.forgetLoaded(chatId);
        this.attached.delete(chatId);
        this.unloadedInfo.set(chatId, session.info);
        await session.dispose();

        return true;
    }

    private unloadable(chatId: string): boolean {
        const session = this.chats.get(chatId);

        return (
            session !== undefined &&
            this.store !== null &&
            (this.attached.get(chatId)?.size ?? 0) === 0 &&
            !this.childHolds.holdsParent(chatId) &&
            !this.creating.has(chatId) &&
            !this.relocations.has(chatId) &&
            session.relocatable &&
            session.info.resumeAt === undefined &&
            (session.info.requests?.length ?? 0) === 0 &&
            !session.holdsPreamble
        );
    }

    private scheduleUnload(chatId: string): void {
        if (this.closing || this.unloadAfterMs === null || (this.attached.get(chatId)?.size ?? 0) > 0) {
            return;
        }

        this.cancelUnload(chatId);

        const timer = setTimeout(() => {
            this.unloadTimers.delete(chatId);
            void this.unloadIdle(chatId).catch((e) => console.error(`Unloading chat ${chatId} failed:`, errorText(e)));
        }, this.unloadAfterMs);

        timer.unref?.();
        this.unloadTimers.set(chatId, timer);
    }

    private cancelUnload(chatId: string): void {
        clearTimeout(this.unloadTimers.get(chatId));
        this.unloadTimers.delete(chatId);
    }

    /* Counted from what the chat said last. A CLI that still holds work then is asked again after the next thing it says. */
    private scheduleRelease(chatId: string): void {
        if (this.releaseProcessAfterMs === null) {
            return;
        }

        this.cancelRelease(chatId);

        const timer = setTimeout(() => {
            this.releaseTimers.delete(chatId);
            void this.releaseProcess(chatId).catch((e) => console.error(`Ending the idle CLI of chat ${chatId} failed:`, errorText(e)));
        }, this.releaseProcessAfterMs);

        timer.unref?.();
        this.releaseTimers.set(chatId, timer);
    }

    private cancelRelease(chatId: string): void {
        clearTimeout(this.releaseTimers.get(chatId));
        this.releaseTimers.delete(chatId);
    }

    /* Drops what the core keeps of a loaded chat beside its session, which a kill and an unload share. */
    private forgetLoaded(chatId: string): void {
        this.subagents.releaseChat(chatId);
        this.childHolds.releaseParent(chatId);
        this.uiQueries?.forget(chatId);
        this.coalescers.get(chatId)?.dispose();
        this.coalescers.delete(chatId);
        this.logs.get(chatId)?.close();
        this.logs.delete(chatId);
        this.cancelWaiting(chatId);
        this.cancelUnload(chatId);
        this.cancelRelease(chatId);
        this.sizes.delete(chatId);
        this.unlogged.delete(chatId);
        this.writes.delete(chatId);
        this.activity.delete(chatId);
        this.chats.delete(chatId);
        this.listChanges.delete(chatId);
        this.announced.delete(chatId);
        this.holds.delete(chatId);
    }

    get(chatId: string): ChatSession | undefined {
        return this.chats.get(chatId);
    }

    /*
     * Takes up a turn the host went down in, under the same turn with the next attempt. Loads the
     * chat when nobody has yet, which asks `onInterruptedRun` again and finds the resume already owed.
     * Throws when the CLI will not start, so whoever owes it tries again.
     */
    async resumeRun(chatId: string, turnId: string, attempt: number): Promise<void> {
        const session = await this.loadStored(chatId);
        await session?.resume(turnId, attempt, (await this.hooks.resumeWords?.(chatId)) ?? DEFAULT_RESUME_WORDS);
    }

    /*
     * Takes up a turn that stopped on a limit, once its reset or its retry came. Loads the chat when
     * nobody has; a chat whose opener was stopped since that turn is left as it is.
     */
    async takeUpAfterLimit(chatId: string, turnId: string): Promise<OutboxOutcome> {
        const session = await this.loadStored(chatId);

        if (!session) {
            return;
        }

        const turn = session.thread.get(turnId);
        const ended = this.hooks.endedAt?.(chatId) ?? null;

        if (turn !== undefined && ended !== null && ended >= turn.createdAt) {
            session.lapseResume();

            return;
        }

        return session.takeUpAfterLimit(turnId) === 'wait' ? 'wait' : undefined;
    }

    /* The host's switch for resuming after a limit changed; every chat loaded here looks again. */
    resumeSettingChanged(): void {
        for (const session of this.chats.values()) {
            session.resumeSettingChanged();
        }
    }

    /* A resume that never came about: the turn ends as aborted, with the reason in the thread. */
    abandonRun(chatId: string, turnId: string, reason: string): void {
        this.chats.get(chatId)?.abandon(turnId, reason);
    }

    /*
     * Loads every stored chat whose turn was running when the host went down, that ran commands in
     * the background then, whose queue waited for work of its process, or that shows a resume after a limit
     * nobody owes, so `create` decides what becomes of it without waiting for a client to open it. One file
     * at a time: it runs beside the host answering, not in front of it.
     */
    async recoverInterrupted(): Promise<void> {
        if (!this.store) {
            return;
        }

        await this.takeUpCarried();

        for (const chatId of await this.store.list()) {
            if (this.closing) {
                return;
            }

            if (this.chats.has(chatId) || this.creating.has(chatId)) {
                continue;
            }

            // Parsing the whole thread of every settled chat was most of the cost of a start.
            if (await this.store.settled(chatId).catch(() => false)) {
                continue;
            }

            // The host may have gone down during that check, and a shutdown that is done waits for no read.
            if (this.closing) {
                return;
            }

            const record = await this.trackRead(async () => (await this.store?.read(chatId)) ?? null).catch((e: unknown) => {
                console.error(`The record of chat ${chatId} could not be read:`, errorText(e));

                return null;
            });

            const unowed = record?.info.resumeAt !== undefined && this.limitResume?.owed(chatId) === false;
            // Commands that ran in the background went down with the host, which the chat tells its agent once loaded.
            const lostCommands = (record?.info.background?.length ?? 0) > 0;
            const heldQueue = record?.info.queueHeld !== undefined;

            if (record !== null && (interruptedTurn(record) !== null || unowed || lostCommands || heldQueue)) {
                await this.create({ chatId }).catch((e: unknown) => console.error(`Loading chat ${chatId} after a restart failed:`, errorText(e)));
            }
        }
    }

    /* Loads every chat whose CLI an earlier process left with the `runner`, so what it says is heard again. */
    async takeUpCarried(): Promise<void> {
        for (const chatId of this.runner?.carriedChats() ?? []) {
            if (this.closing) {
                return;
            }

            if (this.creating.has(chatId) || this.chats.has(chatId)) {
                continue;
            }

            if ((await this.store?.has(chatId)) !== true) {
                this.runner?.carried(chatId)?.drop();
                continue;
            }

            await this.create({ chatId }).catch((e: unknown) => console.error(`Taking up chat ${chatId} failed:`, errorText(e)));
        }
    }

    /* Whether the CLI of this chat goes on with its work when the host is replaced now. */
    outlivesHost(chatId: string): boolean {
        return this.chats.get(chatId)?.handsOver === true;
    }

    /*
     * Refuses every chat that is not loaded from here on, for good. `shutdown` begins with it; a host that has
     * something to finish before that calls it first.
     */
    stopLoading(): void {
        this.closing = true;
        this.childHolds.releaseAll();
    }

    /*
     * Writes every thread and ends every CLI, waiting for them as long as the grace of a SIGKILL. A
     * turn that was running is taken up after the restart, never finished by a CLI nobody hears; one whose
     * CLI the `runner` keeps goes on.
     * A read of a record is waited for, whoever asked for it. Of a chat that is loading nothing else is,
     * never a callback of the host, which may itself wait for this.
     */
    async shutdown(): Promise<void> {
        this.stopLoading();
        const handOver = this.runner?.handsOver() === true;

        for (const session of this.chats.values()) {
            session.freeze(handOver);
        }

        for (const chatId of this.chats.keys()) {
            this.cancelWaiting(chatId);
            this.cancelUnload(chatId);
            this.cancelRelease(chatId);
        }

        // A thread that cannot be written still ends its CLI, whose process group would otherwise outlive the host.
        const written = await Promise.allSettled([...this.chats.keys()].map((chatId) => this.persistNow(chatId, true)));
        await Promise.allSettled([...this.chats.values()].map((session) => session.dispose()));
        await Promise.allSettled(this.reading);
        const failed = written.find((result) => result.status === 'rejected');

        if (failed) {
            throw failed.reason;
        }
    }

    /*
     * Every thread to disk without awaiting anything. A `bun --watch` reload restarts the module while
     * the signal handler is still on its first await, so the threads go down before that first await.
     */
    persistAllSync(): void {
        if (!this.store) {
            return;
        }

        const handOver = this.runner?.handsOver() === true;

        for (const session of this.chats.values()) {
            session.freeze(handOver);
        }

        for (const [chatId, session] of this.chats) {
            this.cancelWaiting(chatId);
            this.coalescers.get(chatId)?.flush();
            const { info, items } = session.thread.snapshot();
            const log = this.logs.get(chatId);

            // Not folded here: an older write still in flight may land after this one, and the log is what covers for it.
            try {
                this.store.writeSync(
                    chatId,
                    info,
                    items,
                    { seq: log?.seq ?? 0, resetSeq: log?.resetSeq ?? 0 },
                    session.preambles,
                    this.extrasOf(chatId),
                    session.uiAccessRecord,
                    session.historyOwed
                );
            } catch (e) {
                console.error(`Chat record for ${chatId} failed:`, errorText(e));
            }
        }
    }

    /* Resolves once every write of the chat's record asked for so far has landed or was found unneeded. */
    async persisted(chatId: string): Promise<void> {
        await this.writes.get(chatId);
    }

    /* Waits for a create of this chat that is under way, whatever came of it. */
    async loaded(chatId: string): Promise<void> {
        await this.creating.get(chatId)?.catch(() => undefined);
    }

    /* The chat, taken from its record when nobody has it loaded; null for an id without one, such as a terminal's. */
    private async loadStored(chatId: string): Promise<ChatSession | null> {
        await this.loaded(chatId);

        if (!(await this.hasStored(chatId))) {
            return null;
        }

        if (!this.chats.has(chatId)) {
            await this.create({ chatId });
        }

        return this.require(chatId);
    }

    require(chatId: string): ChatSession {
        const session = this.chats.get(chatId);

        if (!session) {
            throw new ChatError('chat-not-found', `No chat ${chatId}`);
        }

        return session;
    }

    private persist(chatId: string): void {
        this.cancelWaiting(chatId);
        void this.persistNow(chatId).catch((e) => console.error(`Chat record for ${chatId} failed:`, errorText(e)));
    }

    /* A write that may wait: a long thread is not rewritten for every small change. */
    private persistSoon(chatId: string): void {
        if ((this.sizes.get(chatId) ?? 0) < DEBOUNCE_ABOVE_BYTES) {
            this.persist(chatId);

            return;
        }

        if (this.waiting.has(chatId)) {
            return;
        }

        const timer = setTimeout(() => {
            this.waiting.delete(chatId);
            this.persist(chatId);
        }, DEBOUNCE_MS);

        // A pending write must never be the reason the process stays up.
        timer.unref?.();
        this.waiting.set(chatId, timer);
    }

    private cancelWaiting(chatId: string): void {
        const timer = this.waiting.get(chatId);

        if (timer) {
            clearTimeout(timer);
            this.waiting.delete(chatId);
        }
    }

    /*
     * One write at a time per chat. Two records in flight together rename in whichever order the
     * file system finishes them, so an older snapshot could land last and undo what just happened.
     */
    private persistNow(chatId: string, fold = false): Promise<void> {
        const next = (this.writes.get(chatId) ?? Promise.resolve()).then(async () => {
            const session = this.chats.get(chatId);
            const log = this.logs.get(chatId);

            if (!session || !this.store || !log) {
                return;
            }

            // A delta held back is already in the thread, so it gets its seq before the snapshot says where it ends.
            this.coalescers.get(chatId)?.flush();
            const extras = this.extrasOf(chatId);
            const uiAccess = session.uiAccessRecord;
            const historyOwed = session.historyOwed;
            const unlogged = JSON.stringify([session.preambles, historyOwed, extras, uiAccess]);
            const folds = fold || log.size > COMPACT_ABOVE_BYTES || !log.onDisk;

            // The log already holds every change to the thread, so the whole record is rewritten only to fold
            // the log, on a chat's first write, or for what no event carries.
            if (!folds && this.sizes.has(chatId) && this.unlogged.get(chatId) === unlogged) {
                return;
            }

            const { info, items } = session.thread.snapshot();
            const at = { seq: log.seq, resetSeq: log.resetSeq };
            this.sizes.set(chatId, await this.store.write(chatId, info, items, at, session.preambles, extras, uiAccess, historyOwed));
            this.unlogged.set(chatId, unlogged);
            session.thread.keepStored(items, compactItems(items).items);

            // A chat killed while the write was out has no log left to fold.
            if (this.logs.get(chatId) === log && folds) {
                log.compact(at.seq);
                // With the log folded, the record alone says which payloads the thread still needs.
                await this.store.prunePayloads(chatId);
            }
        });

        this.writes.set(
            chatId,
            next.catch(() => undefined)
        );

        return next;
    }

    private emit(chatId: string, event: ChatEvent): void {
        if (event.type === 'delta' && event.ui !== undefined) {
            this.sendUnlogged(chatId, event);

            return;
        }

        this.activity.set(chatId, Date.now());

        if (event.type === 'info' && event.transient === true) {
            this.sendUnlogged(chatId, event);

            return;
        }

        let coalescer = this.coalescers.get(chatId);

        if (!coalescer) {
            coalescer = new DeltaCoalescer((coalesced) => this.broadcast(chatId, coalesced));
            this.coalescers.set(chatId, coalescer);
        }

        coalescer.push(event);
    }

    /* Follows all pending text to the attached clients, without a log position or observer side effects. */
    private sendUnlogged(chatId: string, event: ChatEvent): void {
        this.coalescers.get(chatId)?.flush();

        for (const clientId of this.attached.get(chatId) ?? []) {
            this.sinks.to(clientId, { event: 'chat.event', payload: { chatId, event } });
        }
    }

    /* Written down before anyone hears it, so no client holds a seq the log does not. */
    private broadcast(chatId: string, event: ChatEvent): void {
        const seq = this.logs.get(chatId)?.append(event, Date.now());
        const payload = seq === undefined ? { chatId, event } : { chatId, event, seq };

        if (seq !== undefined && (event.type === 'info' || event.type === 'reset')) {
            const held = holdKey(event.info);

            if (this.holds.get(chatId)?.held !== held) {
                this.holds.set(chatId, { held, seq });
            }
        }

        for (const sink of this.observers) {
            sink({ event: 'chat.event', payload });
        }

        this.hooks.broadcasted?.(chatId, event);

        if (event.type !== 'delta') {
            this.childHolds.changed(chatId);
        }

        for (const clientId of this.attached.get(chatId) ?? []) {
            this.sinks.to(clientId, { event: 'chat.event', payload });
        }

        // A chat nobody reads counts its time from what it said last, such as its CLI going down.
        this.scheduleUnload(chatId);
        this.scheduleRelease(chatId);

        // After the thread, so a client reading it has already had this info and the status is a no-op there.
        if (event.type === 'info' || event.type === 'reset') {
            this.announceStatus(chatId, event.info);
        } else if (event.type === 'item' && (event.item.kind === 'approval' || event.item.kind === 'question')) {
            const session = this.chats.get(chatId);

            if (session) {
                this.announceStatus(chatId, session.info);
            }
        }
    }

    /*
     * What a chat is doing goes to every client of this host, not only to the ones reading its thread:
     * a chat waiting on a person has to say so where nobody has it open. The thread itself stays with
     * whoever attached, since it streams word by word. Only a change is sent; `chat.list` hands out the
     * rest on connect.
     */
    private announceStatus(chatId: string, info: ChatInfo): void {
        // An idle chat still shows its limit, failure, resume, subagents, commands, goal and queue, so the status alone misses a change. The request
        // ids are here because a second request may open or settle while the chat stays at `needs-you`.
        const said = JSON.stringify([
            info.status,
            info.limit ?? null,
            info.failure ?? null,
            info.resumeAt ?? null,
            info.resumeAtReset ?? null,
            info.delegating ?? false,
            info.subagents ?? [],
            info.background?.map((task) => task.id) ?? [],
            info.requests?.map((request) => request.requestId) ?? [],
            info.goal === undefined ? null : [info.goal.status, info.goal.objective],
            // A turn ends before its question or its error holds the queue, so without these nobody else hears of the hold.
            ...holdOf(info),
            info.queueHeld ?? null,
            info.queue ?? []
        ]);

        if (this.announced.get(chatId) === said) {
            return;
        }

        this.announced.set(chatId, said);
        this.sinks.emit({ event: 'chat.status', payload: { chatId, info } });
    }

    /*
     * The stream of a chat as its files left it. A chat with no record starts its stream over, after
     * whatever seq a log left behind by a life that never wrote a snapshot handed out, with a reset
     * marked just past it: a client still holding one of those seqs gets the whole thread.
     */
    private async openLog(chatId: string, stored: ChatRecord | null): Promise<ChatLog> {
        if (!this.store) {
            return new ChatLog(null);
        }

        const path = this.store.logPath(chatId);

        if (stored) {
            return new ChatLog(path, stored);
        }

        const left = await this.store.discardLog(chatId);

        return new ChatLog(path, { seq: left, resetSeq: left === 0 ? 0 : left + 1, lines: [] });
    }

    /* Every reason says why in the words of the note the turn ends with, so a person can tell a skip from a failure. */
    private async owedResume(chatId: string, stored: ChatRecord): Promise<ResumeDecision> {
        const turn = interruptedTurn(stored);

        const skip = (reason: string): ResumeDecision => ({ resumeTurnId: null, reason });

        if (turn === null) {
            return { resumeTurnId: null, reason: null };
        }

        if (turn.deliveryPending && turn.origin === 'agent') {
            return skip('the wake prompt was not acknowledged; its result waits for your next message');
        }

        if (!this.onInterruptedRun) {
            return skip('this machine does not resume turns');
        }

        // A prompt the CLI never took goes out again as it was, which needs no session.
        if (stored.info.agentSessionId === null && !turn.deliveryPending) {
            return skip('the agent had not started a session to resume yet');
        }

        const ended = this.hooks.endedAt?.(chatId) ?? null;

        if (ended !== null && ended >= turn.createdAt) {
            return skip('the agent that opened it was stopped');
        }

        if ((turn.attempt ?? 1) >= MAX_ATTEMPTS && !turn.resumePending) {
            return skip('it was already resumed after an earlier restart');
        }

        try {
            const owed = await this.onInterruptedRun({ chatId, turnId: turn.id, attempt: (turn.attempt ?? 1) + (turn.resumePending ? 0 : 1) });

            return owed ? { resumeTurnId: turn.id, reason: null } : skip(this.hooks.unownedReason?.(chatId) ?? 'nothing holds this chat any more');
        } catch (e) {
            console.error(`Owing a resume for chat ${chatId} failed:`, errorText(e));

            return skip(errorText(e));
        }
    }
}

function limitHooks(hooks: NonNullable<ChatCoreOptions['limitResume']>, chatId: string): LimitResumeHooks {
    return {
        allowed: () => hooks.allowed(),
        now: () => hooks.now(),
        owe: (turnId, at) => hooks.owe(chatId, turnId, at),
        lapse: () => hooks.lapse(chatId),
        owed: () => hooks.owed(chatId)
    };
}

/* The turn a stored chat was in when the host went down; null when none was running. */
function interruptedTurn(record: { info: ChatInfo; items: ChatItem[] }): Extract<ChatItem, { kind: 'turn' }> | null {
    const turnId = record.info.activeTurnId;
    const turn = turnId === null ? undefined : record.items.find((item) => item.id === turnId);

    return turn?.kind === 'turn' && turn.state === 'running' ? turn : null;
}
