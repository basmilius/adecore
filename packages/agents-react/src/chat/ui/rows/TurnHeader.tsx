import { Icon, Spinner, useTickingText } from '@adecore/ui';
import { formatElapsedShort, formatTokens } from '@adecore/ui/format';
import clsx from 'clsx';
import { ChevronRight, CirclePause } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatThreadTurn } from '../../../chat-sink';
import { useHostTasks } from '../../../host/host-hooks';
import type { TurnCounts } from '../../../host/timeline-row';
import { useChatScope } from '../../../scope';
import { ROW_GUTTER } from '../icons';
import { RowTime } from '../RowTime';
import { LINE_QUIET } from './line-look';

const NO_COUNTS: TurnCounts = { steps: 0, thoughts: 0, questions: 0, subagents: 0, tasks: 0, messages: 0, errors: 0 };

// Errors come last, where their color closes the line.
const COUNTED = ['steps', 'thoughts', 'questions', 'subagents', 'tasks', 'messages', 'errors'] as const;

// The hairline under it is what sets the work of a turn apart from the header over it.
const HEADER = 'group/line flex w-full items-center gap-2 border-b border-border pb-2 text-left text-xs text-text-muted';

interface CountsProps {
    counts: TurnCounts;
    thinkingTokens?: number | undefined;
}

/* What a turn did, or did so far. */
function Counts({ counts, thinkingTokens }: CountsProps) {
    return counts.failedTasks === undefined ? (
        <CountLine counts={counts} thinkingTokens={thinkingTokens} />
    ) : (
        <TaskCounts counts={counts} failedTasks={counts.failedTasks} thinkingTokens={thinkingTokens} />
    );
}

/* A canceled task is no error, which only the host's tasks can say. */
function TaskCounts({ counts, failedTasks, thinkingTokens }: CountsProps & { failedTasks: readonly string[] }) {
    const { id } = useChatScope();
    const tasks = useHostTasks(id);
    const canceled = failedTasks.filter((taskId) => tasks?.[taskId]?.status === 'cancelled').length;

    return <CountLine counts={{ ...counts, errors: counts.errors - canceled }} thinkingTokens={thinkingTokens} />;
}

/* A zero is left out. */
function CountLine({ counts, thinkingTokens }: CountsProps) {
    const { t } = useTranslation('agent-chat');

    const parts: Array<{ key: string; words: ReactNode }> = COUNTED.filter((key) => counts[key] > 0).map((key) => ({
        key,
        words: <span className={clsx(key === 'errors' && 'text-status-error')}>{t(`turn.counts.${key}`, { count: counts[key] })}</span>
    }));

    if (thinkingTokens !== undefined) {
        parts.push({ key: 'thinking', words: t('work.thinkingTokens', { tokens: formatTokens(thinkingTokens) }) });
    }

    return (
        <span className={clsx(LINE_QUIET, 'tabular-nums')}>
            {parts.map(({ key, words }, index) => (
                <Fragment key={key}>
                    {index > 0 && ' · '}
                    {words}
                </Fragment>
            ))}
        </span>
    );
}

interface TurnFoldRowProps {
    turn: ChatThreadTurn;
    label: string;
    counts: TurnCounts;
    expanded: boolean;
    /* False when nothing is folded behind it that a person may see, so it stays a label. */
    expandable: boolean;
    onToggle(): void;
}

/* The header of a settled turn: how long it took and what it did, with the work folded behind it. */
export function TurnFoldRow({ turn, label, counts, expanded, expandable, onToggle }: TurnFoldRowProps) {
    const content = (
        <>
            {expandable && (
                <span className={ROW_GUTTER}>
                    <Icon icon={ChevronRight} size={12} className={clsx('transition-transform', expanded && 'rotate-90')} />
                </span>
            )}
            <span className={clsx('shrink-0', turn.state === 'error' ? 'text-status-error' : 'text-text')}>{label}</span>
            <Counts counts={counts} />
            <span className="grow" />
            <RowTime at={turn.createdAt} />
        </>
    );

    if (!expandable) {
        return <div className={HEADER}>{content}</div>;
    }

    return (
        <button type="button" className={clsx(HEADER, 'hover:text-text')} aria-expanded={expanded} onClick={onToggle}>
            {content}
        </button>
    );
}

interface WorkingRowProps {
    startedAt: number;
    /* What the turn did so far. */
    counts?: TurnCounts;
    /* What the CLI estimates the thinking under way took so far; absent while the model does not think. */
    thinkingTokens?: number | undefined;
    /* Since when the turn waits on an answer of the person; absent while it works. */
    waitingSince?: number | undefined;
}

/* The header of a running turn, in the place its settled one takes: a spinner while it works, and a yellow pause while it waits on the person. */
export function WorkingRow({ startedAt, counts = NO_COUNTS, thinkingTokens, waitingSince }: WorkingRowProps) {
    const { t } = useTranslation('agent-chat');
    const waiting = waitingSince !== undefined;
    const since = waitingSince ?? startedAt;

    const ref = useTickingText(() => {
        const elapsed = formatElapsedShort(Date.now() - since);

        return waiting ? t('turn.waiting', { elapsed }) : t('turn.working', { elapsed });
    });

    return (
        <div className={HEADER}>
            <span className={clsx(ROW_GUTTER, waiting ? 'text-status-needs-you' : 'text-status-running')}>
                {waiting ? <Icon icon={CirclePause} size={14} /> : <Spinner size={12} />}
            </span>
            <span ref={ref} className="shrink-0 text-text tabular-nums" />
            <Counts counts={counts} thinkingTokens={waiting ? undefined : thinkingTokens} />
        </div>
    );
}
