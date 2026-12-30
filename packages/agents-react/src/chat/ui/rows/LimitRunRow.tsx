import { Icon } from '@adecore/ui';
import { formatClock, formatDateTime, formatElapsedShort, useFormatLocale } from '@adecore/ui/format';
import clsx from 'clsx';
import { Bot, Hourglass, MessageSquare, RotateCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LimitFailure, TimelineRow } from '../../../host/timeline-row';
import { agentsRefused } from '../../logic/limit-run';
import { agentTurnLabel } from '../../logic/timeline';
import { Line } from './Line';
import { LINE_CHILDREN, LINE_NAME, LINE_OUTPUT, LINE_QUIET, LINE_SIDE } from './line-look';

type LimitRow = Extract<TimelineRow, { kind: 'limit' }>;

// Failures of one run can lie within the same minute.
const TO_THE_SECOND: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', second: '2-digit' };

function useFailureWords(): (failure: LimitFailure) => { name: string; detail: string } {
    const { t } = useTranslation('agent-chat');

    return ({ at, turn, retried, toolUseId, agent }) => {
        if (turn !== undefined) {
            const duration = formatElapsedShort((turn.endedAt ?? at) - turn.createdAt);
            const label = agent?.name ?? (turn.taskIds === undefined ? undefined : turn.label);

            return {
                // The turn draws no line of why the agent went on, so this one says it.
                name: label === undefined && turn.origin === 'agent' && retried !== true ? agentTurnLabel(turn) : t('limit.run.chat'),
                detail: label === undefined ? t('limit.run.failedAfter', { duration }) : t('limit.run.wentOnFor', { label, duration })
            };
        }

        const requestOnly = toolUseId !== undefined && agent?.status !== 'failed';

        return {
            name: agent?.name ?? t(toolUseId === undefined ? 'limit.run.request' : 'limit.run.agent'),
            detail:
                agent === undefined
                    ? t(requestOnly ? 'limit.run.requestFailed' : 'limit.run.failed')
                    : t(requestOnly ? 'limit.run.requestFailedAfter' : 'limit.run.failedAfter', { duration: formatElapsedShort(at - agent.startedAt) })
        };
    };
}

function FailureLine({ failure, onOpenAgent }: { failure: LimitFailure; onOpenAgent(toolUseId: string): void }) {
    const wordsOf = useFailureWords();
    const { name, detail } = wordsOf(failure);
    const { toolUseId, agent } = failure;

    return (
        <Line
            icon={<Icon icon={failure.turn === undefined ? Bot : MessageSquare} size={12} />}
            side={
                <time dateTime={new Date(failure.at).toISOString()} className={LINE_SIDE}>
                    {formatDateTime(failure.at, TO_THE_SECOND)}
                </time>
            }
            onToggle={toolUseId === undefined || agent === undefined ? undefined : () => onOpenAgent(toolUseId)}
        >
            <span className={LINE_NAME}>{name}</span>
            <span className={LINE_QUIET}>{detail}</span>
        </Line>
    );
}

interface LimitRunRowProps {
    row: LimitRow;
    onToggle(): void;
    onOpenAgent(toolUseId: string): void;
}

/*
 * The requests a limit refused, on one line where it happened. The composer says what comes next; opened, the line
 * lists which sub-agents and turns failed, when, and in what words.
 */
export function LimitRunRow({ row, onToggle, onOpenAgent }: LimitRunRowProps) {
    const { t } = useTranslation('agent-chat');
    useFormatLocale();

    const { failures, limit, recovered, expanded } = row;
    const known = limit === 'usage' || limit === 'overload' ? limit : 'other';
    const agents = agentsRefused(failures);
    const texts = [...new Set(failures.map((failure) => failure.text))];
    let count: string | null = null;

    if (recovered === true) {
        count = t(`limit.run.${known}`);
    } else if (agents !== null) {
        count = t('limit.run.agents', { count: agents });
    } else if (failures.length > 1) {
        count = t(failures.every((failure) => failure.turn !== undefined) ? 'limit.run.tries' : 'limit.run.requests', { count: failures.length });
    }

    return (
        <div data-find-item={row.id}>
            <Line
                icon={<Icon icon={known === 'overload' ? RotateCw : Hourglass} size={12} />}
                side={
                    <time dateTime={new Date(failures[0]!.at).toISOString()} className={LINE_SIDE}>
                        {formatClock(failures[0]!.at)}
                    </time>
                }
                open={expanded}
                onToggle={onToggle}
            >
                <span data-find-field="summary" className="min-w-0 truncate">
                    {recovered === true ? t('limit.run.recovered', { count: failures.length }) : t(`limit.run.${known}`)}
                </span>
                {count !== null && <span className={clsx(LINE_QUIET, 'tabular-nums')}>{count}</span>}
            </Line>
            {expanded && (
                <div className={clsx(LINE_CHILDREN, 'mb-1')}>
                    {failures.map((failure) => (
                        <FailureLine key={failure.id} failure={failure} onOpenAgent={onOpenAgent} />
                    ))}
                    <div data-find-field="output" className={clsx(LINE_OUTPUT, 'my-1 wrap-anywhere whitespace-pre-wrap text-text select-text')}>
                        {texts.join('\n')}
                    </div>
                </div>
            )}
        </div>
    );
}
