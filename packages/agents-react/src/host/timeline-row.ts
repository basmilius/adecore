import type {
    ChatApprovalItem,
    ChatAssistantItem,
    ChatCheckpointDiff,
    ChatNoteMessage,
    ChatQuestionItem,
    ChatSecretItem,
    ChatSubagentItem,
    ChatSubagentStatus,
    ChatThinkingItem,
    ChatToolItem,
    ChatTurnLimit,
    ChatUnknownItem,
    ChatUserItem,
    ChatVisual,
    ChatWorkflow,
    ModelSelection
} from '@adecore/agent-contracts';
import type { ChatThreadItem, ChatThreadTurn } from '../chat-sink';
import type { CommandLook, CommandLookSent, ThreadCard, ToolLook, ToolRunCard } from './host';

/* A look of the host's own: a program in a shell call, or an MCP server. */
export type Look = CommandLook | ToolLook;

/* A subagent's row: the work the thread kept of it, and the agents it opened in turn, each a row of its own under it. */
export interface SubagentBranch {
    id: string;
    item: ChatSubagentItem;
    children: ChatThreadItem[];
    nested: SubagentBranch[];
    expanded: boolean;
}

/* A step of the to-do list an agent keeps for itself. */
export interface TodoItem {
    text: string;
    state: 'open' | 'active' | 'done';
}

/* The branch the turn started on was not the one it ended on, so its diff also holds what came in with the move. */
export interface BaseMoved {
    from: string;
    to: string;
}

/* What a turn did, counted for its header; a zero is left out of the line. */
export interface TurnCounts {
    steps: number;
    thoughts: number;
    questions: number;
    subagents: number;
    tasks: number;
    messages: number;
    errors: number;
    /* The tasks among the errors. A canceled one failed on the wire as well, and only the task itself still says which it is. */
    failedTasks?: readonly string[];
}

/* Why the agent went on by itself, on the header of the turn's work when nothing stands between the two lines. */
export interface TurnStart {
    turn: ChatThreadTurn;
    label: string;
}

/* One request a limit refused. */
export interface LimitFailure {
    /* The first note that says so. */
    id: string;
    at: number;
    text: string;

    /* Every item of the thread this says it for, which draws no row of its own. */
    itemIds: string[];

    /* The Agent call of the sub-agent whose request it was. */
    toolUseId?: string;
    /* The chat's own turn the limit stopped. */
    turn?: ChatThreadTurn;
    /* The sub-agent of the request, or the one whose end woke `turn`; absent while the thread does not hold it. */
    agent?: { name: string; startedAt: number; status: ChatSubagentStatus; stopped?: true };
}

/*
 * What the thread shows, row by row. Items are what the host knows; rows are what a reader
 * wants: one line per tool call, runs of tool calls folded into a summary, a header over the work
 * of every turn that folds it once the turn is done, and the file changes of a turn gathered into one card.
 */
export type TimelineRow =
    // `delivery` is set while the message is still in the queue under `messageId`, and the thread holds no item for it: the running
    // turn did not take it in yet (`waiting`), or it goes out only when the person sends it (`unsent`, `unsure`).
    | { kind: 'user'; id: string; item: ChatUserItem; delivery?: { messageId: string; state: 'waiting' | 'unsent' | 'unsure' } }
    | { kind: 'turn-start'; id: string; turn: ChatThreadTurn; label: string }
    | { kind: 'assistant'; id: string; item: ChatAssistantItem }
    // A subagent's `SubagentHandback` call, drawn as the report it carries rather than as a tool call.
    | { kind: 'report'; id: string; text: string }
    | { kind: 'thinking'; id: string; item: ChatThinkingItem }
    // `nested` is set for a call listed under the group it belongs to.
    // `open` is set on a call a person opened, which stays so as it moves into a group and once it settles.
    // `holds` is the group that is open only because this call is, so folding the call has to open that one by its own id.
    | { kind: 'work'; id: string; tool: ChatToolItem; nested?: true; open?: true; holds?: string }
    // `look` is set when every call is a run of that look and the summary is its sentence. `thought` led to the calls and is the title. `toggleId` opens or closes it.
    | {
          kind: 'work-group';
          id: string;
          tools: ChatToolItem[];
          summary: string;
          expanded: boolean;
          toggleId: string;
          look?: Look;
          thought?: ChatThinkingItem;
      }
    // `thought` is what led to an image generation, read on the line of that call.
    | { kind: 'work-live'; id: string; tool: ChatToolItem; nested?: true; open?: true; holds?: string; thought?: ChatThinkingItem }
    // A run of calls the host draws as one card, with the thoughts between them (`ToolLook.runCard`). `between` holds what else a card that gathers went on over, and `toggleId` opens or closes it.
    | {
          kind: 'work-card';
          id: string;
          card: ToolRunCard;
          items: Array<ChatToolItem | ChatThinkingItem>;
          expanded: boolean;
          toggleId: string;
          between?: ReadonlyArray<{ /* The id of the item in `items` they follow. */ readonly after: string; readonly rows: readonly TimelineRow[] }>;
      }
    // The agent's own to-do list, one per turn, as its last update left it; `tool` is the call that began it. `toggleId` opens or closes it.
    | { kind: 'todos'; id: string; tool: ChatToolItem; todos: TodoItem[]; running: boolean; expanded: boolean; toggleId: string }
    // A Workflow call the machine reports phases and agents for, drawn with them under it.
    | { kind: 'workflow'; id: string; tool: ChatToolItem; workflow: ChatWorkflow }
    | ({ kind: 'subagent' } & SubagentBranch)
    | { kind: 'approval'; id: string; item: ChatApprovalItem }
    | { kind: 'question'; id: string; item: ChatQuestionItem }
    // `stays` is set for a note that holds beyond its turn, so the fold of that turn leaves it in sight. `createdAt` comes with `said`, and `opens` with one that opened its turn.
    | {
          kind: 'note';
          opens?: true;
          id: string;
          level: 'info' | 'warning' | 'error';
          text: string;
          from?: string;
          said?: true;
          createdAt?: number;
          stops?: string;
          signIn?: { account: string };
          stays?: true;
      }
    // A run of requests a limit refused, gathered on one line. `recovered` is set when the turn went on after its own.
    // `toggleIds` are what opens it, or all that has to close for it to close.
    // A null `limit` is one no item names yet, which only a row on its way through the derivation has.
    | {
          kind: 'limit';
          id: string;
          limit: ChatTurnLimit['kind'] | (string & {}) | null;
          failures: LimitFailure[];
          expanded: boolean;
          toggleIds: string[];
          recovered?: true;
      }
    // A message another node sent the chat, drawn under the name of its sender. `opens` is set for one that opened its turn, and not for one that came in while it ran.
    | { kind: 'message'; id: string; message: ChatNoteMessage; createdAt: number; opens?: true }
    // A message this chat's agent sent another node with a command of a look, drawn as said instead of as its call.
    | { kind: 'sent'; id: string; tool: ChatToolItem; sent: CommandLookSent }
    | { kind: 'compaction'; id: string; preTokens: number | null; postTokens?: number }
    // What became of a request for a secret; the value never reaches the thread.
    | { kind: 'secret'; id: string; item: ChatSecretItem }
    // An item of a newer host this version cannot read, one muted line with nothing to act on; `waits` for a request that still does.
    | { kind: 'unknown'; id: string; item: ChatUnknownItem; waits: boolean }
    // The turn below ran on another model or effort than the turn before it.
    | { kind: 'selection-switch'; id: string; from: ModelSelection; to: ModelSelection }
    | {
          kind: 'changed-files';
          id: string;
          turnId: string;
          tools: ChatToolItem[];
          diff: ChatCheckpointDiff | null;
          checkpoint: boolean;
          baseMoved?: BaseMoved;
          // Set when `diff` holds back the diffs past its first few, which the host answers whole.
          heldBack?: boolean;
      }
    // The header of a settled turn, which folds the work under it. `start` stands in for the `turn-start` it took in.
    // `tools` are the calls among that work, in the order of the thread; a call that stays in sight is none of them.
    | {
          kind: 'turn-fold';
          id: string;
          turn: ChatThreadTurn;
          label: string;
          counts: TurnCounts;
          tools: ChatToolItem[];
          hiddenCount: number;
          expanded: boolean;
          expandable: boolean;
          start?: TurnStart;
      }
    | { kind: 'forks'; id: string; turnId: string }
    // The header of a running turn, in the place its `turn-fold` takes once it is done.
    | { kind: 'working'; id: string; turnId: string; startedAt: number; counts: TurnCounts; start?: TurnStart }
    // A card of the app's own (`thread-cards.ts`), never derived from an item.
    | { kind: 'app-card'; id: string; card: ThreadCard }
    // A page an agent published, placed by when it was published (`thread-cards.ts`), never derived from an item.
    | { kind: 'visual'; id: string; visual: ChatVisual };
