import { ErrorBoundary } from '@adecore/ui';
import { useTranslation } from 'react-i18next';
import type { ChatThreadTurn } from '../../../chat-sink';
import type { ThreadCard } from '../../../host/host';
import type { TimelineRow } from '../../../host/timeline-row';
import { useChatRow, waitingRequestsOf } from '../../../state/chats';
import { isImageGeneration } from '../../logic/generated-image';
import { opensByItself, wokeOnItsOwn } from '../../logic/timeline';
import type { SubagentStep } from '../../subagent-view';
import { ChangedFilesRow } from './ChangedFilesRow';
import { ForksRow } from './ForksRow';
import { GeneratedImageRow } from './GeneratedImageRow';
import { LimitRunRow } from './LimitRunRow';
import {
    AgentTurnRow,
    ApprovalHistoryRow,
    AssistantRow,
    CompactionRow,
    NoteRow,
    QuestionHistoryRow,
    ReportRow,
    SecretRow,
    SelectionSwitchRow,
    SentByAgentRow,
    SentMessageRow,
    ThinkingRow,
    UnknownRow,
    UserRow
} from './MessageRows';
import { SubagentBranchRow } from './SubagentRow';
import { TodosRow } from './TodosRow';
import { TurnFoldRow, WorkingRow } from './TurnHeader';
import { VisualRow } from './VisualRow';
import { WorkCardRow } from './WorkCardRow';
import { WorkflowRow } from './WorkflowRow';
import { HostToolGroup, WorkGroupRow, WorkLiveRow, WorkRow } from './WorkRows';

export interface RowProps {
    row: TimelineRow;
    chatId: string;
    /* The row of the last run a card draws, for a card that shows more while it is the latest. */
    latestCard: string | null;
    toggleGroup(id: string): void;
    /* `holds` are the group and the card to leave open when this folds the one call that kept them so. */
    toggleCall(id: string, ...holds: string[]): void;
    toggleTurn(id: string): void;
    toggleSubagent(id: string): void;
    openSubagent(toolUseId: string): void;
    /* Opens the whole conversation of a subagent or a workflow's agent in the thread's place; absent where there is nowhere to open it. */
    openConversation?(step: SubagentStep): void;
}

/* Its own component, so a card that throws while it renders is caught by the boundary around it. */
function AppCardBody({ card }: { card: ThreadCard }) {
    return card.render();
}

function AppCardRow({ card }: { card: ThreadCard }) {
    const { t } = useTranslation('agent-chat');

    return (
        <ErrorBoundary label={t('timeline.cardFailed')} resetKeys={[card]} compact className="relative rounded-lg">
            <AppCardBody card={card} />
        </ErrorBoundary>
    );
}

/* Reads the tokens and the requests itself, so a tick draws this line again and not the thread. */
function TurnWorkingRow({ chatId, row, onOpen }: { chatId: string; row: Extract<TimelineRow, { kind: 'working' }>; onOpen?: () => void }) {
    const tokens = useChatRow(chatId, (chat) => chat?.info.thinking?.tokens);
    const waitingSince = useChatRow(chatId, (chat) => waitingRequestsOf(chat)[0]?.createdAt);

    return <WorkingRow startedAt={row.startedAt} counts={row.counts} thinkingTokens={tokens} waitingSince={waitingSince} start={row.start} onOpen={onOpen} />;
}

/* The sub-agent whose work woke a turn, opened from the line that says so. */
function openerOf(turn: ChatThreadTurn | undefined, openSubagent: (toolUseId: string) => void): (() => void) | undefined {
    const toolUseId = turn?.taskToolUseId;

    return toolUseId ? () => openSubagent(toolUseId) : undefined;
}

/* One row of a thread, the chat's own or a subagent's read back, drawn the same way in both. */
export function Row({ row, chatId, latestCard, toggleGroup, toggleCall, toggleTurn, toggleSubagent, openSubagent, openConversation }: RowProps) {
    switch (row.kind) {
        case 'user':
            return <UserRow chatId={chatId} item={row.item} pending={row.delivery !== undefined} />;
        case 'turn-start':
            return <AgentTurnRow label={row.label} wakeup={wokeOnItsOwn(row.turn)} at={row.turn.createdAt} onOpen={openerOf(row.turn, openSubagent)} />;
        case 'assistant':
            return <AssistantRow chatId={chatId} item={row.item} />;
        case 'report':
            return <ReportRow id={row.id} text={row.text} />;
        case 'thinking':
            return <ThinkingRow chatId={chatId} item={row.item} />;
        case 'work':
            return isImageGeneration(row.tool) ? (
                <GeneratedImageRow chatId={chatId} tool={row.tool} />
            ) : (
                <WorkRow
                    chatId={chatId}
                    tool={row.tool}
                    nested={row.nested === true}
                    fold={{ open: row.open === true, onToggle: () => toggleCall(row.tool.id, ...(row.holds === undefined ? [] : [row.holds])) }}
                />
            );
        case 'work-live':
            return isImageGeneration(row.tool) ? (
                <GeneratedImageRow chatId={chatId} tool={row.tool} thought={row.thought} />
            ) : (
                <WorkLiveRow
                    chatId={chatId}
                    tool={row.tool}
                    nested={row.nested === true}
                    fold={{ open: row.open === true, onToggle: () => toggleCall(row.tool.id, ...(row.holds === undefined ? [] : [row.holds])) }}
                />
            );
        case 'workflow':
            return <WorkflowRow chatId={chatId} tool={row.tool} workflow={row.workflow} onOpenAgent={openConversation} />;
        case 'work-card':
            return (
                <WorkCardRow
                    chatId={chatId}
                    card={row.card}
                    items={row.items}
                    between={row.between}
                    latest={row.id === latestCard}
                    expanded={row.expanded}
                    onToggle={() => toggleGroup(row.toggleId)}
                    draw={(inner) => (
                        <Row
                            row={inner}
                            chatId={chatId}
                            latestCard={latestCard}
                            toggleGroup={toggleGroup}
                            toggleCall={(id, ...holds) => toggleCall(id, ...holds, ...(opensByItself(row.toggleId) ? [row.id] : []))}
                            toggleTurn={toggleTurn}
                            toggleSubagent={toggleSubagent}
                            openSubagent={openSubagent}
                            openConversation={openConversation}
                        />
                    )}
                />
            );
        case 'work-group':
            return (
                <WorkGroupRow
                    chatId={chatId}
                    tools={row.tools}
                    summary={row.summary}
                    look={row.look}
                    thought={row.thought}
                    expanded={row.expanded}
                    onToggle={() => toggleGroup(row.toggleId)}
                />
            );
        case 'limit':
            return <LimitRunRow row={row} onToggle={() => row.toggleIds.forEach(toggleGroup)} onOpenAgent={openSubagent} />;
        case 'todos':
            return <TodosRow id={row.id} todos={row.todos} running={row.running} expanded={row.expanded} onToggle={() => toggleGroup(row.toggleId)} />;
        case 'subagent':
            return <SubagentBranchRow chatId={chatId} branch={row} onToggle={toggleSubagent} onOpenConversation={openConversation} />;
        case 'turn-fold':
            return (
                <>
                    <TurnFoldRow
                        turn={row.turn}
                        label={row.label}
                        counts={row.counts}
                        expanded={row.expanded}
                        expandable={row.expandable}
                        start={row.start}
                        onToggle={() => toggleTurn(row.turn.id)}
                        onOpen={openerOf(row.start?.turn, openSubagent)}
                    />
                    {!row.expanded && <HostToolGroup tools={row.tools} chatId={chatId} />}
                </>
            );
        case 'forks':
            return <ForksRow chatId={chatId} turnId={row.turnId} />;
        case 'changed-files':
            return (
                <ChangedFilesRow
                    chatId={chatId}
                    turnId={row.turnId}
                    tools={row.tools}
                    diff={row.diff}
                    checkpoint={row.checkpoint}
                    baseMoved={row.baseMoved}
                    heldBack={row.heldBack === true}
                />
            );
        case 'approval':
            return <ApprovalHistoryRow item={row.item} />;
        case 'question':
            return <QuestionHistoryRow item={row.item} />;
        case 'note':
            return (
                <NoteRow
                    id={row.id}
                    level={row.level}
                    text={row.text}
                    from={row.from}
                    said={row.said}
                    at={row.createdAt}
                    chatId={chatId}
                    stops={row.stops}
                    signIn={row.signIn}
                />
            );
        case 'message':
            return <SentMessageRow chatId={chatId} id={row.id} message={row.message} at={row.createdAt} />;
        case 'sent':
            return <SentByAgentRow chatId={chatId} id={row.id} tool={row.tool} sent={row.sent} />;
        case 'compaction':
            return <CompactionRow preTokens={row.preTokens} postTokens={row.postTokens} />;
        case 'secret':
            return <SecretRow item={row.item} />;
        case 'unknown':
            return <UnknownRow id={row.id} waits={row.waits} />;
        case 'selection-switch':
            return <SelectionSwitchRow chatId={chatId} from={row.from} to={row.to} />;
        case 'working':
            return <TurnWorkingRow chatId={chatId} row={row} onOpen={openerOf(row.start?.turn, openSubagent)} />;
        case 'app-card':
            return <AppCardRow card={row.card} />;
        case 'visual':
            return <VisualRow chatId={chatId} visual={row.visual} />;
    }
}
