import type { AgentKind, ChatToolItem, ChatWorkflow } from '@adecore/agent-contracts';
import { Button, Icon, Spinner } from '@adecore/ui';
import clsx from 'clsx';
import { Square, Workflow } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentIcon } from '../../../agents/AgentIcon';
import { useChatScope } from '../../../scope';
import { useChats } from '../../../state/chats';
import { threadMenuActions } from '../../logic/thread-menu-actions';
import { hasToolBody, toolFailed } from '../../logic/tools';
import {
    liveWorkflowPhase,
    workflowCounts,
    workflowDescription,
    workflowPhases,
    workflowPhaseState,
    type WorkflowCounts,
    type WorkflowPhaseView
} from '../../logic/workflow';
import { useStopTask } from '../../stop-task';
import { useSubagentSupport } from '../../subagent-support';
import type { SubagentStep } from '../../subagent-view';
import { WorkflowAgentLine } from '../WorkflowAgentLine';
import { Line } from './Line';
import { LINE_CHILDREN, LINE_NAME, LINE_QUIET, LINE_SIDE } from './line-look';
import { ToolBody } from './WorkRows';

function PhaseBlock({ phase, provider, onOpen }: { phase: WorkflowPhaseView; provider: AgentKind | undefined; onOpen?(step: SubagentStep): void }) {
    const { t } = useTranslation('agent-chat');
    const { settled, total } = workflowPhaseState(phase);

    const agents = phase.agents.map((view) => <WorkflowAgentLine key={view.agent.index} view={view} provider={provider} onOpen={onOpen} />);

    if (phase.title === null) {
        return agents;
    }

    return (
        <>
            <Line
                icon={<Icon icon={Workflow} size={12} />}
                side={<span className={LINE_SIDE}>{total === 0 ? t('rows.workflow.notStarted') : t('rows.workflow.settled', { done: settled, total })}</span>}
            >
                <span className="min-w-0 truncate">{phase.title}</span>
            </Line>
            {agents.length > 0 && <div className={LINE_CHILDREN}>{agents}</div>}
        </>
    );
}

/* At the right edge: that nothing moves any more, that it failed or was cut off, and otherwise how many agents it has. */
function WorkflowSide({ counts, stalled, failed, stopped }: { counts: WorkflowCounts; stalled: boolean; failed: boolean; stopped: boolean }) {
    const { t } = useTranslation('agent-chat');

    if (stalled) {
        return <span className="shrink-0 text-status-needs-you">{t('rows.workflow.stalled')}</span>;
    }

    if (failed) {
        return <span className="shrink-0 text-status-error">{t('work.failed')}</span>;
    }

    if (stopped) {
        return <span className={LINE_SIDE}>{t('work.interrupted')}</span>;
    }

    if (counts.total === 0) {
        return null;
    }

    return (
        <span className={LINE_SIDE}>
            {t('rows.workflow.agents', { count: counts.total })}
            {counts.failed > 0 && <span className="text-status-error"> · {t('group.failed', { count: counts.failed })}</span>}
        </span>
    );
}

/*
 * A workflow on one line, with the phase it is in; opening it lists its agents under their phase. It stays
 * in sight after the turn that launched it ended. In the flyout over the composer it starts open and is no
 * place in the thread a search jumps to.
 */
export function WorkflowRow({
    tool,
    workflow,
    chatId,
    onOpenAgent,
    place = 'thread'
}: {
    tool: ChatToolItem;
    workflow: ChatWorkflow;
    chatId?: string;
    onOpenAgent?(step: SubagentStep): void;
    place?: 'thread' | 'flyout';
}) {
    const { t } = useTranslation('agent-chat');
    const { id, keyOf } = useChatScope();
    const [open, setOpen] = useState(place === 'flyout');
    // A host that does not answer `chat.subagent` has no conversation to open for anyone.
    const refused = useSubagentSupport((s) => s.unsupported[id] === true);
    const provider = useChats((s) => (chatId === undefined ? undefined : s.statusByKey[keyOf(chatId)]?.info?.provider));
    const running = tool.state === 'running';
    const failed = toolFailed(tool);
    const stalled = running && workflow.stalledAt !== undefined;
    const phases = workflowPhases(workflow, running);
    const description = workflowDescription(tool.input);
    const liveKey = liveWorkflowPhase(phases, running);
    const live = phases.find((phase) => phase.key === liveKey);
    const onOpen = refused ? undefined : onOpenAgent;
    const stopTask = useStopTask(chatId ?? '');

    const stop = (): void => {
        if (workflow.taskId) {
            stopTask(workflow.taskId);
        }
    };

    const stoppable = running && Boolean(chatId) && Boolean(workflow.taskId);
    const mark = failed || provider === undefined ? <Icon icon={Workflow} size={12} /> : <AgentIcon kind={provider} size={12} />;
    let aside = description;

    if (live !== undefined && live.title !== null) {
        const { settled, total } = workflowPhaseState(live);
        aside = total === 0 ? live.title : t('rows.workflow.phase', { phase: live.title, done: settled, total });
    } else if (open) {
        // Open, the description stands under the line.
        aside = null;
    }

    return (
        <div
            ref={threadMenuActions([stoppable && { id: 'workflow.stop', group: 'danger', label: t('activity.stop'), icon: Square, run: stop }])}
            data-find-item={place === 'thread' ? tool.id : undefined}
        >
            <Line
                icon={running ? <Spinner size={12} className="text-status-running" /> : mark}
                tone={failed ? 'failed' : undefined}
                side={<WorkflowSide counts={workflowCounts(phases)} stalled={stalled} failed={failed} stopped={tool.stopped === true} />}
                open={open}
                onToggle={() => setOpen((was) => !was)}
            >
                <span className={LINE_NAME}>{workflow.name ?? t('rows.workflow.title')}</span>
                {aside !== null && <span className={clsx(LINE_QUIET, 'tabular-nums')}>{aside}</span>}
            </Line>
            {open && (
                <div className={clsx(LINE_CHILDREN, 'mb-1')}>
                    {description !== null && <p className="py-1 text-xs text-text-muted">{description}</p>}
                    {stalled && (
                        <p role="status" className="py-1 text-xs text-text-muted">
                            {t('rows.workflow.stalledHint')}
                        </p>
                    )}
                    {phases.map((phase) => (
                        <PhaseBlock key={phase.key} phase={phase} provider={provider} onOpen={onOpen} />
                    ))}
                    {/* Only a failure has more to say than its agents do. */}
                    {failed && place === 'thread' && hasToolBody(tool) && <ToolBody tool={tool} chatId={chatId} />}
                    {stoppable && (
                        <Button size="xs" variant="secondary" className="my-1" onClick={stop}>
                            {t('activity.stop')}
                        </Button>
                    )}
                </div>
            )}
        </div>
    );
}
