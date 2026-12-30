// Public API: exports.test.ts snapshots this list, so a name added or dropped here is an API change.
export {
    type AccountChoice,
    type PlannedAccountChoice,
    useAccountChoice,
    useAccountColorId,
    useNewAccountChoice,
    usePlannedAccountChoice
} from './account-choice';
export { actionsOf, useChatActions } from './actions';
export { backgroundTaskName, backgroundTaskTime, type ChatThreadBackgroundTask } from './activity';
export { type ChatSendExtras, ChatClient } from '../chat-client';
export type { ProjectChat, Referable, ReferableKind, Referables } from '../host/references';
export { REFERENCE_ICONS } from './ui/reference-icons';
export { type ChatSendAnswer, type ChatSendOutcome, failedSendOutcome, sendFromComposer } from './composer-send';
export { stepEffortFromComposer } from './composer-effort';
export {
    EMPTY_DRAFT,
    isEmptyDraft,
    useDrafts,
    readDraft,
    writeDraft,
    setDraft,
    listenDrafts,
    offerDraft,
    joinDrafts,
    packDraft,
    unpackDraft,
    type ChatDraft,
    type PackedDraft
} from './drafts';
export { stripAnsi } from './logic/ansi';

export {
    canForkWith,
    forkRefusal,
    forkTargets,
    summaryRefusal,
    lastSettledTurn,
    forkPointOf,
    forkPointLabel,
    type ForkShape,
    forkShapes,
    type ForkCliChoice,
    forkPayload,
    branchRefusal
} from './logic/fork';

export { matchCommandLook, lookRunOf, sentMessageOf } from './logic/command-looks';
export { type Look } from '../host/timeline-row';
export { mcpCallOf } from './logic/tool-looks';
export { handbackReportOf } from './logic/handback';
export { limitView } from './logic/limit';
export { type ChatState, chatStateOf } from './logic/chat-state';
export { summarizeGroup, deriveTimelineRows, cardRunsOf, taskCallsOf } from './logic/timeline';
export { limitRowsOf } from './logic/limit-run';
export { questionCallsOf } from './logic/question-calls';
export { todoListOf, todosOf } from './logic/todos';
export { type TimelineRow, type SubagentBranch, type TodoItem, type TurnCounts, type TurnStart, type LimitFailure } from '../host/timeline-row';
export { toolLine, toolSummary, type FileChange } from './logic/tools';

export {
    workflowPhases,
    workflowCounts,
    workflowAgentState,
    workflowAgentTime,
    workflowAgentPreview,
    workflowDescription,
    workflowPhaseState,
    workflowPhaseTime,
    liveWorkflowPhase,
    type WorkflowPhaseView,
    type WorkflowAgentView,
    type WorkflowAgentState,
    type WorkflowAgentPreview,
    type WorkflowCounts,
    type WorkflowPhaseStateKind
} from './logic/workflow';

export { MENTION_DRAG_TYPE, LEGACY_MENTION_DRAG_TYPE, carriesMentions, droppedMentions, writeMentionDrag, chipText } from './mentions';

export {
    defaultProvider,
    selectionFor,
    startingSelection,
    accountFor,
    chatPreferencesPayload,
    useChatPreferences,
    readChatPreferences,
    CHAT_PREFERENCES_KEY,
    reloadChatPreferences,
    rememberChatPreferences,
    rememberReadingWidth,
    rememberSendKey,
    rememberChatSelection,
    type ChatPreferences
} from './preferences';

export { CHAT_STASH_KEY, reloadStash } from './stash';
export { CHAT_READING_WIDTHS, readingWidthLabel, readingWidthHint } from './reading-width';
export { recentChatMessages, recentSubagentMessages } from './recent-messages';
export { RUNTIME_MODES, runtimeModeLabel, runtimeModeHint } from './runtime-modes';
export { CHAT_SEND_KEYS, SEND_AND_NEW_SHORTCUT, sendKeyLabel, sendKeyHint } from './send-key';
export { statusWordOf, subagentTitle, summaryWordOf, stopOf, type SubagentStop } from './subagent-list';
export { waitingOnOf, waitingOnLabel, type WaitingChild, type WaitingOn, type WaitingOnInput } from './waiting-on';
export { useSubagentSupport } from './subagent-support';

export {
    crumbOf,
    openFromMain,
    composerWrites,
    canOpenSubagent,
    useSubagentView,
    useSubagentTrail,
    useSubagentItem,
    type SubagentStep,
    type SubagentTrail
} from './subagent-view';

export { stepTimelineMessage, jumpToTimelineItem, type TurnTarget, registerTurnJumper, jumpToTimelineTurn } from './timeline-scroll';
export { type StatusWord, statusLookOf, taskStatusWord } from '../agents/status-look';

export { ChatPromptFeed } from './pending-prompts';
