import { ErrorBoundary } from '@adecore/ui';
import { useTranslation } from 'react-i18next';
import type { ThreadCard } from '../../../host/host';
import type { TimelineRow } from '../../../host/timeline-row';
import { useChatRow } from '../../../state/chats';
import { isImageGeneration } from '../../logic/generated-image';
import type { SubagentStep } from '../../subagent-view';
import { ForksRow } from './ForksRow';
import { GeneratedImageRow } from './GeneratedImageRow';
import {
    AgentTurnRow,
    ApprovalHistoryRow,
    AssistantRow,
    CompactionRow,
    LiveThoughtRow,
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
import { VisualRow } from './VisualRow';
import { WorkflowRow } from './WorkflowRow';
import { ChangedFilesRow, TurnFoldRow, WorkGroupRow, WorkLiveRow, WorkRow, WorkingRow } from './WorkRows';

export interface RowProps {
    row: TimelineRow;
    chatId: string;
    toggleGroup(id: string): void;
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

/* Reads the count itself, so a tick draws this line again and not the thread. */
function TurnWorkingRow({ chatId, row }: { chatId: string; row: Extract<TimelineRow, { kind: 'working' }> }) {
    const tokens = useChatRow(chatId, (chat) => chat?.info.thinking?.tokens);

    return (
        <WorkingRow
            startedAt={row.startedAt}
            {...(row.tool === undefined ? {} : { tool: row.tool })}
            {...(tokens === undefined ? {} : { thinkingTokens: tokens })}
        />
    );
}

/* One row of a thread, the chat's own or a subagent's read back, drawn the same way in both. */
export function Row({ row, chatId, toggleGroup, toggleTurn, toggleSubagent, openSubagent, openConversation }: RowProps) {
    switch (row.kind) {
        case 'user':
            return <UserRow chatId={chatId} item={row.item} />;
        case 'turn-start': {
            const toolUseId = row.turn.taskToolUseId;

            return <AgentTurnRow label={row.label} wakeup={row.turn.wakeup === true} onOpen={toolUseId ? () => openSubagent(toolUseId) : undefined} />;
        }
        case 'assistant':
            return <AssistantRow chatId={chatId} item={row.item} />;
        case 'report':
            return <ReportRow id={row.id} text={row.text} />;
        case 'thinking':
            return <ThinkingRow chatId={chatId} item={row.item} />;
        case 'live-thought':
            return <LiveThoughtRow chatId={chatId} item={row.item} />;
        case 'work':
            return isImageGeneration(row.tool) ? <GeneratedImageRow chatId={chatId} tool={row.tool} /> : <WorkRow chatId={chatId} tool={row.tool} />;
        case 'work-live':
            return isImageGeneration(row.tool) ? <GeneratedImageRow chatId={chatId} tool={row.tool} /> : <WorkLiveRow chatId={chatId} tool={row.tool} />;
        case 'workflow':
            return <WorkflowRow chatId={chatId} tool={row.tool} workflow={row.workflow} onOpenAgent={openConversation} />;
        case 'work-group':
            return <WorkGroupRow tools={row.tools} summary={row.summary} look={row.look} expanded={row.expanded} onToggle={() => toggleGroup(row.id)} />;
        case 'subagent':
            return <SubagentBranchRow chatId={chatId} branch={row} onToggle={toggleSubagent} onOpenConversation={openConversation} />;
        case 'turn-fold':
            return (
                <TurnFoldRow
                    turn={row.turn}
                    label={row.label}
                    work={row.work}
                    expanded={row.expanded}
                    expandable={row.expandable}
                    onToggle={() => toggleTurn(row.turn.id)}
                />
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
                <NoteRow id={row.id} level={row.level} text={row.text} from={row.from} said={row.said} chatId={chatId} stops={row.stops} signIn={row.signIn} />
            );
        case 'message':
            return <SentMessageRow chatId={chatId} id={row.id} message={row.message} />;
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
            return <TurnWorkingRow chatId={chatId} row={row} />;
        case 'app-card':
            return <AppCardRow card={row.card} />;
        case 'visual':
            return <VisualRow chatId={chatId} visual={row.visual} />;
    }
}
