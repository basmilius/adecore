import { Icon, IconButton, Spinner, useTickingText } from '@adecore/ui';
import { formatElapsedShort, formatTokens } from '@adecore/ui/format';
import clsx from 'clsx';
import { ArrowUpRight, Bot, ChevronRight, CirclePause, Clock } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatThreadTurn } from '../../../chat-sink';
import { useHostTasks } from '../../../host/host-hooks';
import type { TurnCounts, TurnStart } from '../../../host/timeline-row';
import { useChatScope } from '../../../scope';
import { wokeOnItsOwn } from '../../logic/timeline';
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
    /* What goes before the counts, such as how long the turn took on a header that took in why it started. */
    lead?: ReactNode;
}

/* What a turn did, or did so far. */
function Counts({ counts, thinkingTokens, lead }: CountsProps) {
    return counts.failedTasks === undefined ? (
        <CountLine counts={counts} thinkingTokens={thinkingTokens} lead={lead} />
    ) : (
        <TaskCounts counts={counts} failedTasks={counts.failedTasks} thinkingTokens={thinkingTokens} lead={lead} />
    );
}

/* A canceled task is no error, which only the host's tasks can say. */
function TaskCounts({ counts, failedTasks, thinkingTokens, lead }: CountsProps & { failedTasks: readonly string[] }) {
    const { id } = useChatScope();
    const tasks = useHostTasks(id);
    const canceled = failedTasks.filter((taskId) => tasks?.[taskId]?.status === 'cancelled').length;

    return <CountLine counts={{ ...counts, errors: counts.errors - canceled }} thinkingTokens={thinkingTokens} lead={lead} />;
}

/* A zero is left out. */
function CountLine({ counts, thinkingTokens, lead }: CountsProps) {
    const { t } = useTranslation('agent-chat');

    const parts: Array<{ key: string; words: ReactNode }> = COUNTED.filter((key) => counts[key] > 0).map((key) => ({
        key,
        words: <span className={clsx(key === 'errors' && 'text-status-error')}>{t(`turn.counts.${key}`, { count: counts[key] })}</span>
    }));

    if (lead !== undefined) {
        parts.unshift({ key: 'lead', words: lead });
    }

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

interface StartLineProps {
    start: TurnStart;
    /* The mark in the gutter, which on a header that folds turns into its chevron on hover and while open. */
    mark: ReactNode;
    status: ReactNode;
    expanded?: boolean;
    onToggle?: () => void;
    /* Opens the sub-agent whose work woke the turn. */
    onOpen?: () => void;
}

/*
 * A turn the agent opened by itself, on one line: why it went on, then how its work went. The line
 * folds the work like any header, so opening the sub-agent behind it is a button of its own.
 */
function StartLine({ start, mark, status, expanded = false, onToggle, onOpen }: StartLineProps) {
    const { t } = useTranslation('agent-chat');

    const content = (
        <>
            <span className={ROW_GUTTER}>{mark}</span>
            <span className="min-w-0 shrink truncate text-text">{start.label}</span>
            {status}
        </>
    );

    return (
        <div className={HEADER}>
            {onToggle === undefined ? (
                <span className="flex min-w-0 grow items-center gap-2">{content}</span>
            ) : (
                <button type="button" className="flex min-w-0 grow items-center gap-2 text-left hover:text-text" aria-expanded={expanded} onClick={onToggle}>
                    {content}
                </button>
            )}
            {onOpen !== undefined && (
                <IconButton
                    icon={ArrowUpRight}
                    size="2xs"
                    label={t('common.action.open')}
                    className="opacity-0 group-hover/line:opacity-100 group-has-focus-visible/line:opacity-100"
                    onClick={onOpen}
                />
            )}
            <RowTime at={start.turn.createdAt} />
        </div>
    );
}

function StartMark({ turn }: { turn: ChatThreadTurn }) {
    return <Icon icon={wokeOnItsOwn(turn) ? Clock : Bot} size={12} />;
}

/* The agent's mark at rest; the chevron takes its place while a person points at the line, and while the work is open. */
function FoldingStartMark({ turn, expanded }: { turn: ChatThreadTurn; expanded: boolean }) {
    if (expanded) {
        return <Icon icon={ChevronRight} size={12} className="rotate-90 transition-transform" />;
    }

    return (
        <>
            <span className="contents group-hover/line:hidden group-has-focus-visible/line:hidden">
                <StartMark turn={turn} />
            </span>
            <span className="hidden group-hover/line:contents group-has-focus-visible/line:contents">
                <Icon icon={ChevronRight} size={12} />
            </span>
        </>
    );
}

interface TurnFoldRowProps {
    turn: ChatThreadTurn;
    label: string;
    counts: TurnCounts;
    expanded: boolean;
    /* False when nothing is folded behind it that a person may see, so it stays a label. */
    expandable: boolean;
    start?: TurnStart;
    onToggle(): void;
    onOpen?: () => void;
}

/* The header of a settled turn: how long it took and what it did, with the work folded behind it. */
export function TurnFoldRow({ turn, label, counts, expanded, expandable, start, onToggle, onOpen }: TurnFoldRowProps) {
    if (start !== undefined) {
        // Why it went on already leads the line, so a turn that went well says only how long it took.
        const took =
            turn.state === 'done' ? (
                formatElapsedShort((turn.endedAt ?? turn.createdAt) - turn.createdAt)
            ) : (
                <span className={clsx(turn.state === 'error' && 'text-status-error')}>{label}</span>
            );

        return (
            <StartLine
                start={start}
                mark={expandable ? <FoldingStartMark turn={start.turn} expanded={expanded} /> : <StartMark turn={start.turn} />}
                status={<Counts counts={counts} lead={took} />}
                expanded={expanded}
                onToggle={expandable ? onToggle : undefined}
                onOpen={onOpen}
            />
        );
    }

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
    /* Why the agent went on, for a turn it opened by itself; the line then leads with it. */
    start?: TurnStart;
    onOpen?: () => void;
}

/* The header of a running turn, in the place its settled one takes: a spinner while it works, and a yellow pause while it waits on the person. */
export function WorkingRow({ startedAt, counts = NO_COUNTS, thinkingTokens, waitingSince, start, onOpen }: WorkingRowProps) {
    const { t } = useTranslation('agent-chat');
    const waiting = waitingSince !== undefined;
    const since = waitingSince ?? startedAt;

    const ref = useTickingText(() => {
        const elapsed = formatElapsedShort(Date.now() - since);

        // The spinner already says it works, and why it went on leads the line.
        if (start !== undefined && !waiting) {
            return elapsed;
        }

        return waiting ? t('turn.waiting', { elapsed }) : t('turn.working', { elapsed });
    });

    if (start !== undefined) {
        return (
            <StartLine
                start={start}
                mark={
                    <span className={clsx('grid', waiting ? 'text-status-needs-you' : 'text-status-running')}>
                        {waiting ? <Icon icon={CirclePause} size={14} /> : <Spinner size={12} />}
                    </span>
                }
                status={<Counts counts={counts} thinkingTokens={waiting ? undefined : thinkingTokens} lead={<span ref={ref} />} />}
                onOpen={onOpen}
            />
        );
    }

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
