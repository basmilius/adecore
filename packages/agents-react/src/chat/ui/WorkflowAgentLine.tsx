import { workflowAgentRef, type AgentKind } from '@adecore/agent-contracts';
import { Icon, Spinner, useTickingText } from '@adecore/ui';
import { formatElapsedShort } from '@adecore/ui/format';
import clsx from 'clsx';
import { Bot } from 'lucide-react';
import type { Ref } from 'react';
import { AgentIcon } from '../../agents/AgentIcon';
import { workflowAgentPreview, workflowAgentTime, type WorkflowAgentView } from '../logic/workflow';
import type { SubagentStep } from '../subagent-view';
import { ROW_GUTTER } from './icons';
import { LineChevron } from './rows/Line';
import { LINE_NAME, LINE_QUIET, LINE_SIDE } from './rows/line-look';

/* The running time at the right of an agent's row. */
export function Elapsed({ startedAt }: { startedAt: number }) {
    const ref = useTickingText(() => formatElapsedShort(Date.now() - startedAt));

    return <span ref={ref} className={LINE_SIDE} />;
}

/*
 * One agent of a workflow: its label, what it does or did, and its time. It opens the agent's
 * conversation when `onOpen` is given and the agent started; one still waiting has no transcript yet
 * and, like a line without `onOpen`, draws no arrow. `selected` marks the agent whose conversation is open beside it.
 */
export function WorkflowAgentLine({
    view,
    provider,
    onOpen,
    selected,
    className,
    ref
}: {
    view: WorkflowAgentView;
    provider: AgentKind | undefined;
    onOpen?(step: SubagentStep): void;
    selected?: boolean;
    className?: string;
    ref?: Ref<HTMLButtonElement>;
}) {
    const { agent, state } = view;
    const failed = state === 'failed';
    const time = workflowAgentTime(view);
    const preview = workflowAgentPreview(view);
    const agentId = agent.agentId;
    const open = onOpen !== undefined && agentId !== null ? () => onOpen({ toolUseId: workflowAgentRef(agentId), description: agent.label }) : undefined;
    const mark = provider === undefined ? <Icon icon={Bot} size={12} /> : <AgentIcon kind={provider} size={12} />;

    return (
        <button
            ref={ref}
            type="button"
            data-workflow-agent={agent.index}
            aria-pressed={selected}
            className={clsx(
                'group/line -mx-2 flex w-[calc(100%+16px)] items-start gap-2 rounded-lg px-2 py-1 text-left text-xs text-text-muted enabled:hover:bg-surface-hover',
                selected === true && 'bg-surface-active',
                className
            )}
            disabled={open === undefined}
            onClick={open}
        >
            <span className={clsx(ROW_GUTTER, failed && 'text-status-error')}>
                {state === 'running' ? <Spinner size={12} className="text-status-running" /> : mark}
            </span>
            <span className="flex min-w-0 grow items-baseline gap-2">
                <span data-find-field="summary" className={LINE_NAME}>
                    {agent.label}
                </span>
                {(preview.tool !== null || preview.text !== null) && (
                    <span className={LINE_QUIET}>
                        {preview.tool}
                        {preview.tool !== null && preview.text !== null && ' '}
                        {preview.text}
                    </span>
                )}
            </span>
            {state === 'running' && agent.startedAt !== null ? (
                <Elapsed startedAt={agent.startedAt} />
            ) : (
                time !== null && <span className={failed ? 'shrink-0 text-status-error tabular-nums' : LINE_SIDE}>{time}</span>
            )}
            {open !== undefined && <LineChevron open={false} />}
        </button>
    );
}
