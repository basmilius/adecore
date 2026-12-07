import { CopyButton, Icon, IconButton, useNow } from '@adecore/ui';
import { formatBytes } from '@adecore/ui/format';
import clsx from 'clsx';
import { Activity, ChevronLeft, SquareTerminal } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../host/host';
import { backgroundTaskName, backgroundTaskTime, type ChatThreadBackgroundTask } from '../activity';
import { useBackgroundOutput } from '../background-output';
import { settleCarriageReturns } from '../logic/carriage-returns';
import { AnsiOutput } from './AnsiOutput';

// How close to the end a person may scroll and still follow new output.
const FOLLOW_SLACK_PX = 8;

/*
 * A background command opened: its whole command, how long it runs and the end of what it wrote, read again every
 * second while it runs. `running` says it is still on the chat's background list. Without `header` a frame of the
 * app's own names the command; with `fill` the output takes the height that is left.
 */
export function BackgroundCommand({
    chatId,
    task,
    running,
    onBack,
    header = true,
    fill = false,
    className
}: {
    chatId: string;
    task: ChatThreadBackgroundTask;
    running: boolean;
    onBack?: () => void;
    header?: boolean;
    fill?: boolean;
    className?: string;
}) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const now = useNow(1000, running);
    const state = useBackgroundOutput(chatId, task.id, running);
    const answer = state?.answer ?? null;
    const ended = !running || answer?.ended === true;
    const Slot = host.BackgroundCommandSlot ?? null;

    return (
        <div className={clsx('flex min-w-0 flex-col gap-2', fill && 'min-h-0', className)}>
            {header && (
                <div className="flex min-w-0 items-center gap-1.5">
                    {onBack && <IconButton icon={ChevronLeft} size="xs" label={t('backgroundCommand.back')} onClick={onBack} />}
                    <Icon icon={task.kind === 'shell' ? SquareTerminal : Activity} size={14} className="shrink-0 text-text-faint" />
                    <span className="min-w-0 grow truncate text-sm text-text">{backgroundTaskName(task)}</span>
                    <span className="shrink-0 text-xs text-text-faint tabular-nums">
                        {ended ? t('backgroundCommand.ended') : backgroundTaskTime(task, now)}
                    </span>
                    {Slot && <Slot chatId={chatId} task={task} />}
                </div>
            )}
            {task.command && (
                <div className="flex items-start gap-1 rounded-md bg-surface-sunken py-1 pr-1 pl-2">
                    <code className="min-w-0 grow py-0.5 font-mono text-xs break-all whitespace-pre-wrap text-text-muted">{task.command}</code>
                    <CopyButton text={task.command} size="xs" label={t('backgroundCommand.copy')} />
                </div>
            )}
            {answer?.truncated && (
                <span className="text-xs text-text-faint">
                    {t('backgroundCommand.tail', { shown: formatBytes(new TextEncoder().encode(answer.output).length), total: formatBytes(answer.size) })}
                </span>
            )}
            <OutputBlock output={answer?.output ?? null} fill={fill} />
            {state?.error && <span className="text-xs text-status-error">{state.error}</span>}
        </div>
    );
}

/* The output, kept at its end while a person has not scrolled up. */
function OutputBlock({ output, fill }: { output: string | null; fill: boolean }) {
    const { t } = useTranslation('agent-chat');
    const block = useRef<HTMLPreElement>(null);
    const following = useRef(true);

    useLayoutEffect(() => {
        const element = block.current;

        if (element !== null && following.current) {
            element.scrollTop = element.scrollHeight;
        }
    }, [output]);

    const onScroll = (): void => {
        const element = block.current;

        if (element !== null) {
            following.current = element.scrollHeight - element.scrollTop - element.clientHeight <= FOLLOW_SLACK_PX;
        }
    };

    return (
        <pre
            ref={block}
            onScroll={onScroll}
            className={clsx(
                'min-h-12 overflow-auto rounded-md border border-border bg-surface-sunken px-2 py-1.5 font-mono text-xs whitespace-pre-wrap text-text',
                fill ? 'grow' : 'max-h-80'
            )}
        >
            {output === null ? null : output === '' ? (
                <span className="text-text-faint">{t('backgroundCommand.empty')}</span>
            ) : (
                <AnsiOutput text={settleCarriageReturns(output)} />
            )}
        </pre>
    );
}
