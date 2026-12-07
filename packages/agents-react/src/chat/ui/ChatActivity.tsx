import { scheduledWakeupAt, taskIdOfRow, type ChatSubagentItem } from '@adecore/agent-contracts';
import { Icon, IconButton, Popover, ScrollArea, Surface, useNow } from '@adecore/ui';
import clsx from 'clsx';
import { Activity, Clock, MessageCircleQuestionMark, Square, SquareTerminal, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/shallow';
import { statusLookOf, type StatusWord } from '../../agents/status-look';
import { useChatHost } from '../../host/host';
import { useHostTask, useHostTasks } from '../../host/host-hooks';
import { useChatScope } from '../../scope';
import { useChatRow, useChats } from '../../state/chats';
import { useChatActions } from '../actions';
import { backgroundCounts, backgroundTaskName, backgroundTaskTime, type ChatThreadBackgroundTask } from '../activity';
import { useStopTask } from '../stop-task';
import { badgeCountOf, entryTimeOf, flyoutSubagents, progressOf, statusWordOf, subagentTitle, summaryWordOf, taskRowStateOf } from '../subagent-list';
import { useSubagentSupport } from '../subagent-support';
import { canOpenSubagent, crumbOf, openFromMain, useSubagentTrail, type SubagentStep } from '../subagent-view';
import { flyoutWorkflows, workflowPillOf, type WorkflowCall, type WorkflowWord } from '../workflow-list';
import { BackgroundCommand } from './BackgroundCommand';
import { WorkflowRow } from './rows/WorkflowRow';
import { SubagentStopButton } from './SubagentStopButton';

const NO_TASKS: readonly ChatThreadBackgroundTask[] = [];

const NO_ITEMS: readonly string[] = [];

const ROW_BODY = 'flex min-h-9 min-w-0 grow items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left';

/*
 * What the chat keeps working on beside the thread, in one small line over the composer: its sub-agents,
 * its workflows and what runs in the background. Without `workflows` an app shows them somewhere else.
 */
export function ChatActivity({ chatId, workflows: showsWorkflows = true }: { chatId: string; workflows?: boolean }) {
    const host = useChatHost();
    const { t } = useTranslation('agent-chat');
    const order = useChatRow(chatId, (row) => row?.order) ?? NO_ITEMS;
    const before = useChatRow(chatId, (row) => row?.subagentsBefore) ?? NO_ITEMS;
    const workflowsBefore = useChatRow(chatId, (row) => row?.workflowsBefore) ?? NO_ITEMS;
    const structure = useChatRow(chatId, (row) => row?.structure);
    const subagents = structure === undefined ? [] : flyoutSubagents([...before, ...order], structure);
    const workflows = structure === undefined || !showsWorkflows ? [] : flyoutWorkflows([...workflowsBefore, ...order], structure);
    const { id, keyOf } = useChatScope();
    const tasks = useHostTasks(id);
    // The infos of these sub-agents' own chats, so the info of any other chat changing does not draw this again.
    const children = useChats(useShallow((s) => subagents.map((item) => (item.childId === undefined ? undefined : s.statusByKey[keyOf(item.childId)]?.info))));

    const progress = progressOf(
        subagents.map((item, index) => {
            const taskId = taskIdOfRow(item);

            return taskRowStateOf(item, taskId === null ? null : (tasks?.[taskId] ?? null), children[index]);
        })
    );

    const words = subagents.map((item) => {
        const taskId = taskIdOfRow(item);

        return statusWordOf(item, taskId === null ? null : (tasks?.[taskId] ?? null));
    });

    const background = useChatRow(chatId, (row) => row?.info.background) ?? NO_TASKS;

    if (subagents.length === 0 && workflows.length === 0 && background.length === 0) {
        return null;
    }

    const { shells, monitors, wakeups, others } = backgroundCounts(background);
    const Slot = host.SubagentSlot;
    const counting = progress.active > 0 && progress.total > 1;

    const label = counting
        ? [t('activity.progress', { done: progress.done, total: progress.total }), progress.waiting > 0 && t('activity.needsYou', { count: progress.waiting })]
              .filter(Boolean)
              .join(', ')
        : t('activity.subagents', { count: badgeCountOf(words) });

    return (
        <div className="mb-3 flex flex-wrap items-center gap-2">
            {subagents.length > 0 &&
                (Slot === null ? (
                    <Flyout
                        icon={
                            progress.waiting > 0 ? (
                                <Icon icon={MessageCircleQuestionMark} size={14} className="shrink-0 text-status-needs-you" />
                            ) : (
                                <StatusIcon word={summaryWordOf(words)} />
                            )
                        }
                        label={label}
                        heading={t('activity.subagents', { count: subagents.length })}
                    >
                        <SubagentRows chatId={chatId} items={subagents} />
                    </Flyout>
                ) : (
                    <Slot chatId={chatId} items={subagents} />
                ))}
            {workflows.length > 0 && <WorkflowFlyout chatId={chatId} calls={workflows} />}
            {background.length > 0 && (
                <BackgroundFlyout
                    chatId={chatId}
                    tasks={background}
                    icon={<Icon icon={shells > 0 ? SquareTerminal : wakeups === background.length ? Clock : Activity} size={14} />}
                    label={[
                        shells > 0 && t('activity.shells', { count: shells }),
                        monitors > 0 && t('activity.monitors', { count: monitors }),
                        wakeups > 0 && t('activity.wakeups', { count: wakeups }),
                        others > 0 && t('activity.others', { count: others })
                    ]
                        .filter(Boolean)
                        .join(' · ')}
                />
            )}
        </div>
    );
}

export function StatusIcon({ word }: { word: StatusWord }) {
    const look = statusLookOf(word);

    return <Icon icon={look.icon} size={14} className={clsx('shrink-0', look.tone, look.spins && 'animate-spin')} />;
}

/* A chip that opens a list over it, headed by what the chip says unless the list counts more than the chip does. */
function Flyout({ icon, label, heading = label, children }: { icon: ReactNode; label: ReactNode; heading?: ReactNode; children: ReactNode }) {
    return (
        <Popover.Root>
            <Surface
                render={<Popover.Trigger />}
                className="pointer-events-auto inline-flex h-7.5 max-w-full min-w-0 items-center gap-1.5 rounded-full px-3 text-xs text-text-muted tabular-nums hover:text-text"
            >
                {icon}
                {label}
            </Surface>
            <Popover.Popup side="top" className="w-80">
                <div className="px-2.5 pt-1.5 pb-1 text-xs text-text-faint">{heading}</div>
                {children}
            </Popover.Popup>
        </Popover.Root>
    );
}

/* What runs in the background; a command opened from its row shows its output in the list's place until a person goes back. */
function BackgroundFlyout({ chatId, tasks, icon, label }: { chatId: string; tasks: readonly ChatThreadBackgroundTask[]; icon: ReactNode; label: string }) {
    const [opened, setOpened] = useState<ChatThreadBackgroundTask | null>(null);
    // An opened command that left the list stays open with what the flyout last saw of it, as ended.
    const running = opened !== null && tasks.some((task) => task.id === opened.id);

    const onOpenChange = (open: boolean): void => {
        if (!open) {
            setOpened(null);
        }
    };

    return (
        <Popover.Root onOpenChange={onOpenChange}>
            <Surface
                render={<Popover.Trigger />}
                className="pointer-events-auto inline-flex h-7.5 max-w-full min-w-0 items-center gap-1.5 rounded-full px-3 text-xs text-text-muted tabular-nums hover:text-text"
            >
                {icon}
                {label}
            </Surface>
            <Popover.Popup side="top" className={opened === null ? 'w-80' : 'w-120'}>
                {opened === null ? (
                    <>
                        <div className="px-2.5 pt-1.5 pb-1 text-xs text-text-faint">{label}</div>
                        <BackgroundTaskRows chatId={chatId} tasks={tasks} onOpen={setOpened} />
                    </>
                ) : (
                    <BackgroundCommand chatId={chatId} task={opened} running={running} onBack={() => setOpened(null)} className="p-1.5" />
                )}
            </Popover.Popup>
        </Popover.Root>
    );
}

function WorkflowIcon({ word }: { word: WorkflowWord }) {
    return word === 'stalled' ? <Icon icon={TriangleAlert} size={14} className="shrink-0 text-status-needs-you" /> : <StatusIcon word={word} />;
}

/* The workflows as the thread draws them, each with its phases; opening an agent shows its conversation in the thread's place. */
function WorkflowFlyout({ chatId, calls }: { chatId: string; calls: readonly WorkflowCall[] }) {
    const { t } = useTranslation('agent-chat');
    const { show } = useSubagentTrail(chatId);
    const [open, setOpen] = useState(false);
    const pill = workflowPillOf(calls);

    const openAgent = (step: SubagentStep): void => {
        setOpen(false);
        show(openFromMain(step));
    };

    return (
        <Popover.Root open={open} onOpenChange={setOpen}>
            <Surface
                render={<Popover.Trigger />}
                className="pointer-events-auto inline-flex h-7.5 max-w-full min-w-0 items-center gap-1.5 rounded-full px-3 text-xs text-text-muted tabular-nums hover:text-text"
            >
                <WorkflowIcon word={pill.word} />
                <span className="truncate">{pill.label}</span>
                {calls.length === 1 && <span className="sr-only">, {t(`rows.workflow.${pill.word}`)}</span>}
            </Surface>
            <Popover.Popup side="top" className="w-96">
                <div className="px-2.5 pt-1.5 pb-1 text-xs text-text-faint">{t('activity.workflows', { count: calls.length })}</div>
                <ScrollArea className="max-h-96" viewportClassName="px-2.5 pb-1.5">
                    {calls.map((call) => (
                        <WorkflowRow key={call.id} chatId={chatId} tool={call} workflow={call.workflow} onOpenAgent={openAgent} place="flyout" />
                    ))}
                </ScrollArea>
            </Popover.Popup>
        </Popover.Root>
    );
}

/* One line of a flyout; with `onOpen` the line leads somewhere and closes the flyout on the way, unless `closes` is off. */
function ActivityRow({
    icon,
    title,
    detail,
    time,
    onOpen,
    closes = true,
    openLabel,
    children
}: {
    icon: ReactNode;
    title: ReactNode;
    detail?: string | null;
    time: string;
    onOpen?: () => void;
    closes?: boolean;
    openLabel?: string;
    children?: ReactNode;
}) {
    const body = (
        <>
            {icon}
            <span className="flex min-w-0 grow flex-col">
                <span className="truncate text-sm text-text">{title}</span>
                {detail && <span className="truncate font-mono text-xs text-text-faint">{detail}</span>}
            </span>
            {time !== '' && <span className="shrink-0 text-xs text-text-faint tabular-nums">{time}</span>}
        </>
    );

    // The stop is a button of its own beside the line, since a button cannot hold another.
    return (
        <div className={clsx('flex items-center gap-1 rounded-md', onOpen && 'hover:bg-surface-hover')}>
            {onOpen && closes ? (
                <Popover.Close className={ROW_BODY} onClick={onOpen}>
                    {body}
                </Popover.Close>
            ) : onOpen ? (
                <button type="button" className={ROW_BODY} aria-label={openLabel} onClick={onOpen}>
                    {body}
                </button>
            ) : (
                <div className={ROW_BODY}>{body}</div>
            )}
            {children}
        </div>
    );
}

/* Only drawn while the flyout is open, so the clock ticks for nobody otherwise. */
function SubagentRows({ chatId, items }: { chatId: string; items: readonly ChatSubagentItem[] }) {
    const now = useNow(
        1000,
        items.some((item) => item.status === 'running')
    );

    return items.map((item) => <SubagentEntry key={item.id} chatId={chatId} item={item} now={now} />);
}

function SubagentEntry({ chatId, item, now }: { chatId: string; item: ChatSubagentItem; now: number }) {
    const { t } = useTranslation('agent-chat');
    const { id, keyOf } = useChatScope();
    const refused = useSubagentSupport((s) => s.unsupported[id] === true);
    const task = useHostTask(id, taskIdOfRow(item));
    const { show } = useSubagentTrail(chatId);
    const child = useChats((s) => (item.childId === undefined ? undefined : s.statusByKey[keyOf(item.childId)]?.info));
    const word = statusWordOf(item, task);
    const state = taskRowStateOf(item, task, child);

    return (
        <ActivityRow
            icon={<StatusIcon word={word} />}
            title={
                <>
                    {subagentTitle(item)}
                    {/* The icon says the state to the eye; a screen reader hears it with the title. */}
                    <span className="sr-only">, {state === 'waiting' ? t('rows.task.waiting') : t(`common.status.${word}`)}</span>
                </>
            }
            time={entryTimeOf(item, task, now)}
            onOpen={canOpenSubagent(item, refused) ? () => show(openFromMain(crumbOf(item))) : undefined}
        >
            <SubagentStopButton chatId={chatId} item={item} className="mr-1.5" />
        </ActivityRow>
    );
}

/* Only drawn while the flyout is open, so the clock ticks for nobody otherwise. */
function BackgroundTaskRows({
    chatId,
    tasks,
    onOpen
}: {
    chatId: string;
    tasks: readonly ChatThreadBackgroundTask[];
    onOpen: (task: ChatThreadBackgroundTask) => void;
}) {
    const { t } = useTranslation('agent-chat');
    const now = useNow(1000);
    const stop = useStopTask(chatId);
    const reads = useChatActions().backgroundOutput !== undefined;

    return tasks.map((task) => (
        <ActivityRow
            key={task.id}
            icon={
                <Icon
                    icon={scheduledWakeupAt(task) !== null ? Clock : task.kind === 'shell' ? SquareTerminal : Activity}
                    size={14}
                    className="shrink-0 text-text-faint"
                />
            }
            title={backgroundTaskName(task)}
            detail={task.description ? task.command : null}
            time={backgroundTaskTime(task, now)}
            onOpen={reads && scheduledWakeupAt(task) === null ? () => onOpen(task) : undefined}
            closes={false}
            openLabel={t('activity.open', { name: backgroundTaskName(task) })}
        >
            <IconButton icon={Square} size="xs" label={t('activity.stop')} className="mr-1.5" onClick={() => stop(task.id)} />
        </ActivityRow>
    ));
}
