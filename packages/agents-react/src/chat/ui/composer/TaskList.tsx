import { attachmentImageMime, type ChatAttachment, type ChatQueuedMessage, type ChatStartedTask } from '@adecore/agent-contracts';
import {
    Button,
    ButtonGroup,
    ContextMenu,
    copyText,
    FileIcon,
    Icon,
    IconButton,
    messageOf,
    moveItem,
    ScrollArea,
    Spinner,
    Tooltip,
    useListReorder
} from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import {
    ArrowDown,
    ArrowUp,
    ChevronDown,
    ChevronUp,
    CircleAlert,
    CircleCheck,
    CircleStop,
    Copy,
    FastForward,
    GripVertical,
    MessageCircleQuestionMark,
    Pause,
    Pencil,
    Play,
    X,
    type LucideIcon
} from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ChatThreadInfo } from '../../../chat-sink';
import { useChatHost } from '../../../host/host';
import { useHostAttachmentUrl, useHostCanOrderQueue } from '../../../host/host-hooks';
import { useChatScope } from '../../../scope';
import { errorCode } from '../../../transport';
import { useChatActions } from '../../actions';
import { backgroundTaskName } from '../../activity';
import { readableLabels } from '../../image-refs';
import { waitingTasks } from '../../logic/send-destination';
import { rememberTasksFolded, useChatPreferences } from '../../preferences';
import { useStopTask } from '../../stop-task';
import { scrollTimelineToEnd } from '../../timeline-scroll';
import { ImageGroup, ImageThumb } from '../ImageView';

/* How a task stands: what its turn became, `asked` once it ended with a question the list waits on, or `waiting` for its own turn. */
type TaskState = ChatStartedTask['state'] | 'asked' | 'waiting';

const STATE_ICONS: Record<Exclude<TaskState, 'running' | 'waiting'>, { icon: LucideIcon; className: string }> = {
    done: { icon: CircleCheck, className: 'text-status-idle' },
    asked: { icon: MessageCircleQuestionMark, className: 'text-status-needs-you' },
    stopped: { icon: CircleStop, className: 'text-text-faint' },
    failed: { icon: CircleAlert, className: 'text-status-error' }
};

const SEGMENT_CLASSES: Record<TaskState, string> = {
    running: 'bg-status-running',
    done: 'bg-status-idle',
    asked: 'bg-status-needs-you',
    stopped: 'bg-text-faint',
    failed: 'bg-status-error',
    waiting: 'bg-surface-active'
};

/* More pictures than this leave no room for the words of the task. */
const MAX_THUMBS = 3;

function TaskImage({ chatId, attachment }: { chatId: string; attachment: ChatAttachment }) {
    const { id } = useChatScope();
    const source = useHostAttachmentUrl(id, chatId, attachment.id);

    return (
        <Tooltip label={attachment.name}>
            <span className="block w-7 shrink-0">
                <ImageThumb source={source} alt={attachment.name} aspect={1} className="size-full object-cover" />
            </span>
        </Tooltip>
    );
}

/* The files of a task beside its words: a few pictures, small, and the first other file by name. */
function TaskFiles({ chatId, attachments }: { chatId: string; attachments: readonly ChatAttachment[] }) {
    const { t } = useTranslation('agent-chat');
    const images = attachments.filter((attachment) => attachmentImageMime(attachment) !== null);
    const files = attachments.filter((attachment) => attachmentImageMime(attachment) === null);
    const hidden = Math.max(0, images.length - MAX_THUMBS) + Math.max(0, files.length - 1);

    if (attachments.length === 0) {
        return null;
    }

    return (
        <span className="flex shrink-0 items-center gap-1">
            <ImageGroup>
                {images.slice(0, MAX_THUMBS).map((attachment) => (
                    <TaskImage key={attachment.id} chatId={chatId} attachment={attachment} />
                ))}
            </ImageGroup>
            {files.slice(0, 1).map((attachment) => (
                <Tooltip key={attachment.id} label={attachment.name}>
                    <span className="flex h-6 max-w-40 items-center gap-1.5 rounded-md border border-border bg-surface-sunken bg-clip-padding px-1.5 text-xs text-text-muted @max-md/composer:max-w-24">
                        <FileIcon path={attachment.name} size={12} className="shrink-0" />
                        <span className="truncate">{attachment.name}</span>
                    </span>
                </Tooltip>
            ))}
            {hidden > 0 && (
                <Tooltip label={attachments.map((attachment) => attachment.name).join(', ')}>
                    <span className="text-xs tabular-nums text-text-faint">{t('composer.tasks.moreFiles', { number: formatNumber(hidden) })}</span>
                </Tooltip>
            )}
        </span>
    );
}

function TaskMark({ state, number }: { state: TaskState; number: number }) {
    const { t } = useTranslation('agent-chat');

    return (
        <span className="grid w-5 shrink-0 place-items-center text-xs tabular-nums text-text-faint">
            {state === 'waiting' ? (
                formatNumber(number)
            ) : (
                <>
                    {state === 'running' ? (
                        <Spinner size={14} variant="calm" className="text-status-running" />
                    ) : (
                        <Icon icon={STATE_ICONS[state].icon} size={14} className={STATE_ICONS[state].className} />
                    )}
                    <span className="sr-only">{t(`composer.tasks.state.${state}`, { number: formatNumber(number) })}</span>
                </>
            )}
        </span>
    );
}

const ROW = 'group/task flex min-h-9 items-center gap-2 rounded-lg pr-2 text-sm';

interface TaskListProps {
    chatId: string;
    info: ChatThreadInfo;

    /* A message is on its way back into the draft, so no other can follow until it is there. */
    takingBack: boolean;

    /* The message the composer edits where it stands, or null. */
    editingId: string | null;
    onEdit(message: ChatQueuedMessage): void;
}

/*
 * The tasks of a chat in the top of its composer: what went out and how it ended, what runs, and what
 * waits for it, each with a way to move it, send it now, edit it or drop it. Folded it is one line.
 */
export function TaskList({ chatId, info, takingBack, editingId, onEdit }: TaskListProps) {
    const { t } = useTranslation('agent-chat');
    const scope = useChatScope();
    const host = useChatHost();
    const actions = useChatActions();
    const stopTask = useStopTask(chatId);
    const orders = useHostCanOrderQueue(scope.id, chatId) && actions.moveQueued !== undefined && actions.stopQueue !== undefined;
    const [folded, setFolded] = useState(() => useChatPreferences.getState().tasksFolded);
    const bodyId = useId();
    const currentRow = useRef<HTMLLIElement>(null);
    const viewport = useRef<HTMLElement>(null);

    // The order a person just made, until the machine sends the queue again.
    const [ordered, setOrdered] = useState<{ queue: ChatThreadInfo['queue']; ids: readonly string[] } | null>(null);
    // The row a key moved, whose handle takes the focus back where the browser dropped it as the row changed place.
    const movedByKey = useRef<string | null>(null);
    const [said, setSaid] = useState('');

    const started = info.queueStarted ?? [];
    const steering = (info.queue ?? []).filter((message) => message.steering === true);
    const inQueue = waitingTasks(info);
    const waiting =
        ordered !== null && ordered.queue === info.queue ? ordered.ids.flatMap((id) => inQueue.find((message) => message.id === id) ?? []) : inQueue;
    const total = started.length + waiting.length;
    const next = waiting[0];

    const states: TaskState[] = [
        ...started.map((task, i): TaskState => (info.queueAsked !== undefined && i === started.length - 1 ? 'asked' : task.state)),
        ...waiting.map((): TaskState => 'waiting')
    ];

    const running = info.activeTurnId !== null;
    const stops = info.queueStops === true;
    const asked = info.queueAsked !== undefined && !running;
    const paused = !running && !asked && (stops || info.queuePaused === true);
    const held = info.queueHeld;
    const holding = held === undefined ? undefined : (info.background ?? []).find((task) => task.id === held.task);

    /* What a row says: the task without a bracket of its files' labels, or how many files it is made of. */
    const wordsOf = ({ text, attachments = [] }: Pick<ChatQueuedMessage, 'text' | 'attachments'>): string =>
        text === ''
            ? t('composer.queue.attachments', { count: attachments.length })
            : readableLabels(text, attachments, (kind, n) => t(`attachments.${kind}.label`, { n }));

    const failed = (title: string, error: unknown): void => {
        if (errorCode(error) === 'request-not-found') {
            host.notify({ kind: 'error', title: t('composer.queue.alreadySent') });
        } else {
            host.notify({ kind: 'error', title, description: messageOf(error) });
        }
    };

    const sendNow = (message: ChatQueuedMessage): void => {
        scrollTimelineToEnd(chatId, 'instant');
        void actions.sendNow(chatId, message.id).catch((error: unknown) => failed(t('composer.queue.sendNowFailed'), error));
    };

    const remove = (message: ChatQueuedMessage): void =>
        void actions.unqueue(chatId, message.id).catch((error: unknown) => failed(t('composer.queue.removeFailed'), error));

    const setStops = (value: boolean): void =>
        void actions
            .stopQueue?.(chatId, value)
            .catch((error: unknown) => failed(t(value ? 'composer.tasks.pauseFailed' : 'composer.tasks.resumeFailed'), error));

    const move = (from: number, to: number): void => {
        const message = waiting[from];

        if (message === undefined || actions.moveQueued === undefined) {
            return;
        }

        const ids = moveItem(
            waiting.map((entry) => entry.id),
            from,
            to
        );

        setOrdered({ queue: info.queue, ids });
        setSaid(t('composer.tasks.moved', { number: formatNumber(started.length + to + 1), total: formatNumber(total) }));

        actions.moveQueued(chatId, message.id, ids[to - 1] ?? null).then(
            (moved) => {
                if (!moved) {
                    setOrdered(null);
                    host.notify({ kind: 'error', title: t('composer.queue.alreadySent') });
                }
            },
            (error: unknown) => {
                setOrdered(null);
                failed(t('composer.tasks.moveFailed'), error);
            }
        );
    };

    const order = useListReorder({ count: waiting.length, handle: true, onReorder: move });

    const fold = (): void => {
        setFolded(!folded);
        rememberTasksFolded(!folded);
    };

    // A long list shows the task it is at, and never scrolls anything around the list for it.
    useLayoutEffect(() => {
        const row = currentRow.current;
        const box = viewport.current;

        if (folded || row === null || box === null) {
            return;
        }

        const { top, bottom } = box.getBoundingClientRect();
        const at = row.getBoundingClientRect();

        if (at.top < top || at.bottom > bottom) {
            box.scrollTop += at.top - top;
        }
    }, [folded, started.length]);

    useEffect(() => {
        const id = movedByKey.current;

        if (id === null) {
            return;
        }

        movedByKey.current = null;
        viewport.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"] [data-task-handle]`)?.focus();
    }, [ordered, info.queue]);

    const statusText = stops && running ? t('composer.tasks.stopsAfter') : paused && orders ? t('composer.tasks.paused') : null;
    const count =
        started.length === 0
            ? t('composer.tasks.waiting', { count: total, number: formatNumber(total) })
            : t('composer.tasks.progress', { number: formatNumber(started.length), total: formatNumber(total) });

    return (
        <section aria-label={t('composer.tasks.title')} className="border-b border-border">
            <div className="flex h-10.5 items-center gap-1 pr-2.5 pl-2">
                <button
                    type="button"
                    aria-expanded={!folded}
                    aria-controls={bodyId}
                    className="flex h-8 min-w-0 grow items-center gap-2 rounded-lg px-2 text-left text-sm text-text-faint"
                    onClick={fold}
                >
                    <Icon icon={folded ? ChevronUp : ChevronDown} size={14} className="shrink-0" />
                    <span className="shrink-0 font-medium text-text">{t('composer.tasks.title')}</span>
                    <span className="shrink-0 tabular-nums text-text-muted">{count}</span>
                    {/* One piece per task, thinner as there are more; the count beside it says the same in words. */}
                    <span aria-hidden className="flex max-w-30 min-w-8 shrink-0 items-center gap-1">
                        {states.map((state, i) => (
                            <span key={i} className={clsx('h-1 w-4 min-w-0 rounded-full', SEGMENT_CLASSES[state])} />
                        ))}
                    </span>
                    {statusText !== null ? (
                        <span className="min-w-0 truncate pl-1 text-text-muted">{statusText}</span>
                    ) : (
                        folded &&
                        !asked &&
                        next !== undefined && <span className="min-w-0 truncate pl-1">{t('composer.tasks.next', { task: wordsOf(next) })}</span>
                    )}
                </button>
                {orders &&
                    waiting.length > 0 &&
                    (stops || paused ? (
                        <IconButton icon={Play} size="sm" label={t('composer.tasks.resume')} onClick={() => setStops(false)} />
                    ) : (
                        <IconButton icon={Pause} size="sm" label={t('composer.tasks.pause')} onClick={() => setStops(true)} />
                    ))}
            </div>
            <div id={bodyId} hidden={folded}>
                <ScrollArea viewportRef={viewport} className="max-h-56" viewportClassName="px-2 pb-1.5">
                    <ol>
                        {started.map((task, index) => {
                            const state = states[index]!;
                            const current = index === started.length - 1;

                            return (
                                <li
                                    key={task.id}
                                    ref={current ? currentRow : undefined}
                                    aria-current={current && state === 'running' ? 'step' : undefined}
                                    className={clsx(ROW, 'pl-6', state === 'done' || state === 'stopped' ? 'text-text-faint' : 'text-text')}
                                >
                                    <TaskMark state={state} number={index + 1} />
                                    <span className="min-w-0 grow truncate">{wordsOf(task)}</span>
                                    <TaskFiles chatId={chatId} attachments={task.attachments ?? []} />
                                </li>
                            );
                        })}
                        {waiting.map((message, index) => {
                            const number = started.length + index + 1;
                            const editing = message.id === editingId;
                            const edit = (): void => onEdit(message);
                            const text = wordsOf(message);
                            const { onKeyDown, ...rowProps } = order.rowProps(index);

                            return (
                                <ContextMenu.Root key={message.id}>
                                    <ContextMenu.Trigger
                                        render={<li />}
                                        data-task={message.id}
                                        data-editing={editing || undefined}
                                        {...(orders ? rowProps : {})}
                                        onKeyDown={(e) => {
                                            if (orders) {
                                                onKeyDown(e);
                                                movedByKey.current = e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') ? message.id : null;
                                            }
                                        }}
                                        className={clsx(
                                            ROW,
                                            'hover:bg-surface-hover hover:text-text focus-within:bg-surface-hover focus-within:text-text',
                                            orders ? 'pl-1' : 'pl-6',
                                            editing ? 'text-text' : 'text-text-muted',
                                            order.dragging === index && 'opacity-50'
                                        )}
                                    >
                                        {orders && (
                                            <Tooltip label={t('composer.tasks.moveHint')}>
                                                <button
                                                    type="button"
                                                    data-task-handle
                                                    aria-label={t('composer.tasks.move', { number: formatNumber(number) })}
                                                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                                                    className="-mr-1 grid h-7 w-4 shrink-0 cursor-grab place-items-center rounded-sm text-text-faint opacity-0 group-hover/task:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                                                    {...order.handleProps(index)}
                                                >
                                                    <Icon icon={GripVertical} size={14} />
                                                </button>
                                            </Tooltip>
                                        )}
                                        {editing ? (
                                            <span className="grid w-5 shrink-0 place-items-center">
                                                <Icon icon={Pencil} size={12} className="text-text-faint" />
                                            </span>
                                        ) : (
                                            <TaskMark state="waiting" number={number} />
                                        )}
                                        <span className="min-w-0 grow truncate">{text}</span>
                                        <TaskFiles chatId={chatId} attachments={message.attachments ?? []} />
                                        {/* Without room of their own until they show, and still in the way of Tab. */}
                                        <ButtonGroup
                                            render={<span />}
                                            className="w-0 shrink-0 overflow-hidden group-hover/task:w-auto group-hover/task:overflow-visible group-focus-within/task:w-auto group-focus-within/task:overflow-visible pointer-coarse:w-auto"
                                        >
                                            <IconButton
                                                icon={FastForward}
                                                size="xs"
                                                label={t('composer.tasks.sendNowOf', { number: formatNumber(number) })}
                                                tooltip={t('composer.queue.sendNow')}
                                                onClick={() => sendNow(message)}
                                            />
                                            <IconButton
                                                icon={Pencil}
                                                size="xs"
                                                label={t('composer.tasks.editOf', { number: formatNumber(number) })}
                                                tooltip={t('common.action.edit')}
                                                disabled={takingBack}
                                                onClick={edit}
                                            />
                                            <IconButton
                                                icon={X}
                                                size="xs"
                                                label={t('composer.tasks.removeOf', { number: formatNumber(number) })}
                                                tooltip={t('common.action.remove')}
                                                onClick={() => remove(message)}
                                            />
                                        </ButtonGroup>
                                    </ContextMenu.Trigger>
                                    <ContextMenu.Popup>
                                        <ContextMenu.Item onClick={() => sendNow(message)}>
                                            <Icon icon={FastForward} size={14} /> {t('composer.queue.sendNow')}
                                        </ContextMenu.Item>
                                        <ContextMenu.Item disabled={takingBack} onClick={edit}>
                                            <Icon icon={Pencil} size={14} /> {t('common.action.edit')}
                                        </ContextMenu.Item>
                                        <ContextMenu.Item disabled={message.text === ''} onClick={() => copyText(message.text)}>
                                            <Icon icon={Copy} size={14} /> {t('common.action.copy')}
                                        </ContextMenu.Item>
                                        {orders && waiting.length > 1 && (
                                            <>
                                                <ContextMenu.Separator />
                                                <ContextMenu.Item disabled={index === 0} onClick={() => move(index, index - 1)}>
                                                    <Icon icon={ArrowUp} size={14} /> {t('composer.tasks.moveUp')}
                                                </ContextMenu.Item>
                                                <ContextMenu.Item disabled={index === waiting.length - 1} onClick={() => move(index, index + 1)}>
                                                    <Icon icon={ArrowDown} size={14} /> {t('composer.tasks.moveDown')}
                                                </ContextMenu.Item>
                                            </>
                                        )}
                                        <ContextMenu.Separator />
                                        <ContextMenu.Item className="text-status-error" onClick={() => remove(message)}>
                                            <Icon icon={X} size={14} /> {t('common.action.remove')}
                                        </ContextMenu.Item>
                                    </ContextMenu.Popup>
                                </ContextMenu.Root>
                            );
                        })}
                    </ol>
                </ScrollArea>
            </div>
            <span className="sr-only" role="status">
                {said}
            </span>
            {asked && (
                <div className="flex items-center gap-2 pr-3 pb-2 pl-4 text-sm text-text" role="status">
                    <Icon icon={MessageCircleQuestionMark} size={14} className="shrink-0 text-status-needs-you" />
                    <span className="min-w-0 grow">
                        {started.length === 0 ? t('composer.tasks.askedNow') : t('composer.tasks.asked', { number: formatNumber(started.length) })}
                    </span>
                    {next !== undefined && (
                        <Button size="sm" variant="secondary" className="shrink-0" onClick={() => sendNow(next)}>
                            {t('composer.tasks.goOn', { number: formatNumber(started.length + 1) })}
                        </Button>
                    )}
                </div>
            )}
            {steering.map((message) => (
                <p key={message.id} className="flex items-center gap-2 pr-3 pb-2 pl-4 text-xs text-text-muted" role="status">
                    <Icon icon={ArrowUp} size={14} className="shrink-0" />
                    <span className="min-w-0 truncate">{t('composer.tasks.steering', { message: wordsOf(message) })}</span>
                </p>
            ))}
            {editingId !== null && <p className="pr-3 pb-2 pl-4 text-xs text-text-muted">{t('composer.queue.editing')}</p>}
            {paused && !orders && <p className="pr-3 pb-2 pl-4 text-xs text-text-muted">{t('composer.queue.paused')}</p>}
            {held !== undefined && !paused && !asked && (
                <p className="flex items-center gap-2 pr-3 pb-2 pl-4 text-xs text-text-muted">
                    <span className="min-w-0 truncate">
                        {holding === undefined ? t('composer.queue.heldByWork') : t('composer.queue.heldBy', { command: backgroundTaskName(holding) })}
                    </span>
                    {holding !== undefined && (
                        <button className="shrink-0 text-text-muted hover:text-text" onClick={() => stopTask(holding.id)}>
                            {t('activity.stop')}
                        </button>
                    )}
                </p>
            )}
        </section>
    );
}
