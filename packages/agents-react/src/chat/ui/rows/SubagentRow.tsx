import { HOST_TASK_ORIGIN, taskIdOfRow, type ChatAssistantItem, type ChatSubagentItem } from '@adecore/agent-contracts';
import { Button, Icon, ScrollArea, Spinner, useNow } from '@adecore/ui';
import { formatElapsedShort } from '@adecore/ui/format';
import clsx from 'clsx';
import { ArrowUpRight, Bot } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentIcon } from '../../../agents/AgentIcon';
import type { ChatThreadItem } from '../../../chat-sink';
import { type SubagentTask } from '../../../host/host';
import { useHostHidesToolCalls, useHostTask } from '../../../host/host-hooks';
import type { SubagentBranch } from '../../../host/timeline-row';
import { useChatScope } from '../../../scope';
import { useChats, useCurrentItem } from '../../../state/chats';
import { isImageGeneration } from '../../logic/generated-image';
import { threadMenuActions } from '../../logic/thread-menu-actions';
import { stripMarkdown } from '../../logic/timeline-copy';
import { entryTimeOf, statusWordOf, subagentTitle, taskRowStateOf } from '../../subagent-list';
import { useSubagentSupport } from '../../subagent-support';
import { canOpenSubagent, crumbOf, type SubagentStep } from '../../subagent-view';
import { Markdown } from '../Markdown';
import { Elapsed } from '../WorkflowAgentLine';
import { GeneratedImageRow } from './GeneratedImageRow';
import { Line } from './Line';
import { LINE_CHILDREN, LINE_NAME, LINE_QUIET, LINE_SIDE } from './line-look';
import { TaskRow } from './TaskRow';
import { useTaskChild } from './use-task-child';
import { WorkLiveRow, WorkRow } from './WorkRows';

// The work of a long-running agent scrolls inside its row instead of pushing the thread away.
const CHILDREN_MAX_PX = 320;

/*
 * One step a sub-agent took, inside its parent's row. The thread's own `Row` draws the same kinds,
 * but off a timeline it has already grouped and folded, and it writes an answer at the size of a
 * message; here every step is a line and the text is the aside under it.
 */
function ChildRow({ chatId, item }: { chatId: string; item: ChatThreadItem }) {
    if (item.kind === 'tool') {
        if (isImageGeneration(item)) {
            return <GeneratedImageRow chatId={chatId} tool={item} />;
        }

        return item.state === 'running' ? <WorkLiveRow chatId={chatId} tool={item} /> : <WorkRow chatId={chatId} tool={item} />;
    }

    if (item.kind === 'assistant') {
        return <ChildText chatId={chatId} item={item} />;
    }

    return null;
}

function ChildText({ chatId, item: derived }: { chatId: string; item: ChatAssistantItem }) {
    const item = useCurrentItem(chatId, derived);

    return (
        <div className="py-1 text-xs text-text-muted select-text">
            <Markdown text={item.text} growing={item.streaming} />
        </div>
    );
}

/* How long the agent is at it or took, and whether the turn goes on without it. Only a failure has a color. */
function SubagentSide({ item, task }: { item: ChatSubagentItem; task: SubagentTask | null }) {
    const { t } = useTranslation('agent-chat');
    const word = statusWordOf(item, task);
    const now = useNow(60_000, word === 'paused');

    if (word === 'paused') {
        return <span className={LINE_SIDE}>{entryTimeOf(item, task, now)}</span>;
    }

    if (word === 'running') {
        return (
            <span className={LINE_SIDE}>
                {item.background && `${t('rows.subagent.background')}, `}
                <Elapsed startedAt={item.startedAt} />
            </span>
        );
    }

    const duration = item.finishedAt === null ? null : formatElapsedShort(item.finishedAt - item.startedAt);

    if (word === 'failed') {
        return (
            <span className="shrink-0 text-status-error tabular-nums">
                {duration === null ? t('common.status.failed') : t('rows.subagent.failedIn', { duration })}
            </span>
        );
    }

    return <span className={LINE_SIDE}>{duration ?? t(`common.status.${word}`)}</span>;
}

/* What a closed line says behind the name: the tool it is at, or the first line of what it found. */
function asideOf(item: ChatSubagentItem, running: boolean): string {
    const text = running ? (item.lastTool ?? item.summary) : (item.result ?? item.summary);

    const line = stripMarkdown(text ?? '')
        .split('\n')
        .find((part) => part.trim() !== '');

    return line === undefined || line === subagentTitle(item) ? '' : line.trim();
}

/* The steps the thread kept of an agent's work. */
function SubagentWork({ chatId, item, work }: { chatId: string; item: ChatSubagentItem; work: ChatThreadItem[] }) {
    const { t } = useTranslation('agent-chat');
    const { id } = useChatScope();
    const hideTools = useHostHidesToolCalls(id, chatId);
    const scroller = useRef<HTMLDivElement>(null);
    const running = item.status === 'running';
    // A generated image reads as a result, not as a tool line, so it stays when the lines go.
    const shown = hideTools ? work.filter((child) => child.kind !== 'tool' || isImageGeneration(child)) : work;

    useLayoutEffect(() => {
        // While it works, the newest line is the one worth seeing.
        if (running && scroller.current) {
            scroller.current.scrollTop = scroller.current.scrollHeight;
        }
    }, [shown.length, running]);

    if (work.length === 0) {
        // Beside a result the empty steps say nothing. A line, since the centered block of an EmptyState would outweigh the row itself.
        return item.result === null ? <div className="py-1 text-xs text-text-faint">{t('rows.subagent.nothingYet')}</div> : null;
    }

    // It did work, only none that is shown; "nothing yet" would say it did none.
    if (shown.length === 0) {
        return null;
    }

    return (
        // The lines in it reach out on both sides for their hover, which the scroller would cut off.
        <ScrollArea viewportRef={scroller} className="-mx-2" viewportClassName="px-2" style={{ maxHeight: CHILDREN_MAX_PX }}>
            {item.itemsTruncated && <div className="py-1 text-xs text-text-faint">{t('rows.subagent.truncated')}</div>}
            {shown.map((child) => (
                <ChildRow key={child.id} chatId={chatId} item={child} />
            ))}
        </ScrollArea>
    );
}

interface SubagentBodyProps {
    chatId: string;
    item: ChatSubagentItem;
    task: ReturnType<typeof useHostTask>;
    work: ChatThreadItem[];
    /* Null where there is no conversation to open. */
    onOpen: (() => void) | null;
}

/* What an agent's line opens to: its steps, what it found, and the way into the whole conversation. */
function SubagentBody({ chatId, item, task, work, onOpen }: SubagentBodyProps) {
    const { t } = useTranslation('agent-chat');
    const isTask = item.origin === HOST_TASK_ORIGIN;
    const waits = taskRowStateOf(item, task, useTaskChild(item)) === 'waiting';

    return (
        <>
            {/* The steps of a task are in a chat of their own, so none here says nothing. */}
            {(!isTask || work.length > 0) && <SubagentWork chatId={chatId} item={item} work={work} />}
            {isTask && waits && <p className="py-1 text-xs text-text-muted">{t('rows.task.waitsThere')}</p>}
            {item.result !== null && (
                <ScrollArea data-find-field="output" className="my-1 text-xs text-text-muted select-text" style={{ maxHeight: CHILDREN_MAX_PX }}>
                    <Markdown text={item.result} />
                </ScrollArea>
            )}
            {onOpen !== null && (
                <Button size="xs" variant="secondary" className="my-1" onClick={onOpen}>
                    {t('rows.subagent.openChat')}
                </Button>
            )}
        </>
    );
}

interface SubagentRowProps {
    chatId: string;
    item: ChatSubagentItem;
    work: ChatThreadItem[];
    expanded: boolean;
    onToggle(): void;
    /* Opens everything it did in the thread's place, for a view that has somewhere to open it. */
    onOpenConversation?(): void;
}

/*
 * One agent the agent delegated to, on a line: its name, what it does or found, and how long it took.
 * Pressing the line folds out the work the thread kept, the report it wrote and a button to the whole conversation.
 */
export function SubagentRow({ chatId, item, work, expanded, onToggle, onOpenConversation }: SubagentRowProps) {
    const { t } = useTranslation('agent-chat');
    const { id, keyOf } = useChatScope();
    const task = useHostTask(id, taskIdOfRow(item));
    const provider = useChats((s) => s.statusByKey[keyOf(chatId)]?.info?.provider);
    // A task paused on its child's limit is still a running row on the wire, but nothing is at work.
    const running = statusWordOf(item, task) === 'running';
    const failed = item.status === 'failed' && statusWordOf(item, task) !== 'cancelled';
    const aside = asideOf(item, running);
    // A row that carries no pointer on a host that already said no has nothing to open.
    const refused = useSubagentSupport((s) => s.unsupported[id] === true);
    const opens = onOpenConversation !== undefined && canOpenSubagent(item, refused) ? onOpenConversation : null;
    const mark = failed || provider === undefined ? <Icon icon={Bot} size={12} /> : <AgentIcon kind={provider} size={12} />;

    return (
        <div data-find-item={item.id}>
            {/* Only the line offers Open: the work under it is rows with a menu of their own. */}
            <div
                ref={threadMenuActions([
                    opens !== null && { id: 'subagent.open', group: 'open', label: t('common.action.open'), icon: ArrowUpRight, run: opens }
                ])}
            >
                {item.origin === HOST_TASK_ORIGIN ? (
                    <TaskRow chatId={chatId} item={item} task={task} open={expanded} onPress={onToggle} />
                ) : (
                    <Line
                        icon={running ? <Spinner size={12} className="text-status-running" /> : mark}
                        tone={failed ? 'failed' : undefined}
                        side={<SubagentSide item={item} task={task} />}
                        open={expanded}
                        onToggle={onToggle}
                    >
                        <span data-find-field="summary" className={LINE_NAME}>
                            {subagentTitle(item)}
                        </span>
                        {!expanded && aside !== '' && <span className={LINE_QUIET}>{aside}</span>}
                    </Line>
                )}
            </div>
            {expanded && (
                <div className={clsx(LINE_CHILDREN, 'mb-1')}>
                    <SubagentBody chatId={chatId} item={item} task={task} work={work} onOpen={opens} />
                </div>
            )}
        </div>
    );
}

/*
 * A sub-agent's row with the agents it opened in turn under it. Those stay in sight whether its own
 * work is folded or not, since opening the parent shows its work and not theirs.
 */
export function SubagentBranchRow({
    chatId,
    branch,
    onToggle,
    onOpenConversation
}: {
    chatId: string;
    branch: SubagentBranch;
    onToggle(id: string): void;
    onOpenConversation?(step: SubagentStep): void;
}) {
    return (
        <>
            <SubagentRow
                chatId={chatId}
                item={branch.item}
                work={branch.children}
                expanded={branch.expanded}
                onToggle={() => onToggle(branch.id)}
                onOpenConversation={onOpenConversation ? () => onOpenConversation(crumbOf(branch.item)) : undefined}
            />
            {branch.nested.length > 0 && (
                <div className={LINE_CHILDREN}>
                    {branch.nested.map((child) => (
                        <SubagentBranchRow key={child.id} chatId={chatId} branch={child} onToggle={onToggle} onOpenConversation={onOpenConversation} />
                    ))}
                </div>
            )}
        </>
    );
}
