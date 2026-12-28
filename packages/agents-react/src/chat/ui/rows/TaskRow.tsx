import type { ChatSubagentItem } from '@adecore/agent-contracts';
import { Icon, Spinner, useNow } from '@adecore/ui';
import { formatElapsedShort, formatMoment } from '@adecore/ui/format';
import { Bot } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { AgentIcon } from '../../../agents/AgentIcon';
import { modelName, shortModelName } from '../../../agents/model-name';
import type { SubagentTask, TaskRowState } from '../../../host/host';
import { useHostTaskRow } from '../../../host/host-hooks';
import { useChatScope } from '../../../scope';
import { useProviders } from '../../../state/providers';
import { taskRowStateOf } from '../../subagent-list';
import { Elapsed } from '../WorkflowAgentLine';
import { Line } from './Line';
import { LINE_NAME, LINE_QUIET, LINE_SIDE } from './line-look';
import { useTaskChild } from './use-task-child';

/* Where the task stands, at the right edge: the time while all is well, words once it is held up or went wrong. */
function TaskSide({ state, item, task }: { state: TaskRowState; item: ChatSubagentItem; task: SubagentTask | null }) {
    const { t } = useTranslation('agent-chat');
    const until = state === 'paused' ? task?.paused?.until : undefined;
    const now = useNow(60_000, until !== undefined);
    const startedAt = task?.createdAt ?? item.startedAt;
    const finishedAt = task === null ? item.finishedAt : (task.settledAt ?? item.finishedAt);
    const duration = startedAt > 0 && finishedAt !== null && finishedAt >= startedAt ? formatElapsedShort(finishedAt - startedAt) : null;

    switch (state) {
        case 'running':
            return startedAt > 0 ? <Elapsed startedAt={startedAt} /> : null;
        case 'waiting':
            return <span className="shrink-0 text-status-needs-you">{t('rows.task.waiting')}</span>;
        case 'paused':
            return (
                <span className={LINE_SIDE}>
                    {until === undefined ? t('rows.task.paused') : t('rows.task.pausedUntil', { time: formatMoment(until, now) })}
                </span>
            );
        case 'failed':
            return (
                <span className="shrink-0 text-status-error tabular-nums">
                    {duration === null ? t('common.status.failed') : t('rows.subagent.failedIn', { duration })}
                </span>
            );
        case 'cancelled':
            return <span className={LINE_SIDE}>{t('rows.task.cancelled')}</span>;
        case 'done':
            return <span className={LINE_SIDE}>{duration ?? t('common.status.done')}</span>;
    }
}

interface TaskRowProps {
    /* The chat whose thread holds the row. */
    chatId: string;
    item: ChatSubagentItem;
    task: SubagentTask | null;
    open: boolean;
    onPress(): void;
}

/*
 * The row of a task given to another node: that agent's mark and model, what the task is about and
 * where it stands, read from the status every client gets of the child's chat. A child without one,
 * a terminal or a node that is gone, keeps the task's own words. A host may draw the row itself
 * (`useTaskRow`).
 */
export function TaskRow({ chatId, item, task, open, onPress }: TaskRowProps) {
    const { id } = useChatScope();
    const state = taskRowStateOf(item, task, useTaskChild(item));
    const drawn = useHostTaskRow({ scopeId: id, chatId, item, task, state, open, onPress });

    if (drawn !== null && drawn !== undefined) {
        return drawn;
    }

    return <TaskRowHead item={item} task={task} open={open} onPress={onPress} />;
}

interface TaskRowHeadProps extends Omit<TaskRowProps, 'chatId'> {
    line?: string;
}

/*
 * The line of a task's row on its own: the agent's mark, the task, its model and how it goes. `line`
 * takes the place of the model, for a host that knows what the agent does now.
 */
export function TaskRowHead({ item, task, open, onPress, line }: TaskRowHeadProps) {
    const { t } = useTranslation('agent-chat');
    const child = useTaskChild(item);
    const provider = child?.provider;
    const slug = child?.model ?? child?.selection.model ?? null;

    const model = useProviders((s) => {
        if (slug === null) {
            return null;
        }

        const models = s.providers.find((entry) => entry.kind === provider)?.models;

        return shortModelName(modelName(slug, models), models);
    });

    const state = taskRowStateOf(item, task, child);
    const aside = line ?? model;
    const mark = provider === undefined ? <Icon icon={Bot} size={12} /> : <AgentIcon kind={provider} size={12} />;

    return (
        <Line
            icon={state === 'running' ? <Spinner size={12} className="text-status-running" /> : mark}
            tone={state === 'failed' ? 'failed' : undefined}
            side={<TaskSide state={state} item={item} task={task} />}
            open={open}
            onToggle={onPress}
        >
            <span data-find-field="summary" className={LINE_NAME}>
                {item.description || t('rows.subagent.task')}
            </span>
            {aside !== null && <span className={LINE_QUIET}>{aside}</span>}
        </Line>
    );
}
