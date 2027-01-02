import type { ChatThinkingItem, ChatToolItem } from '@adecore/agent-contracts';
import { copyText, ErrorBoundary, Icon, MiddleTruncate, ScrollArea, Spinner } from '@adecore/ui';
import clsx from 'clsx';
import i18next from 'i18next';
import { Brain, Hand, SquareTerminal } from 'lucide-react';
import { Fragment, useContext, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../../host/host';
import { useCommandNames } from '../../../host/host-hooks';
import { type Look } from '../../../host/timeline-row';
import { ChatScopeContext } from '../../../scope';
import { useAwaitsApproval, useCurrentItem } from '../../../state/chats';
import { useChatActions } from '../../actions';
import { lookKey, lookRunOf, type LookRun } from '../../logic/command-looks';
import { splitThought } from '../../logic/thought';
import { threadMenuActions, type ThreadMenuAction } from '../../logic/thread-menu-actions';
import { toolEntry } from '../../logic/tool-catalog';
import {
    changedLines,
    exitCodeOf,
    fileChanges,
    hasOutput,
    hasToolBody,
    liveOutput,
    mcpToolOf,
    readImagePath,
    runsInBackground,
    shellCommand,
    toolCallLines,
    toolFailed,
    toolLine,
    toolResultText,
    toolStartedAt,
    toolSummary,
    toolSummaryIsPath,
    unifiedChanges
} from '../../logic/tools';
import { AnsiOutput } from '../AnsiOutput';
import { DiffStack } from '../diff/DiffStack';
import { reviewEntries, type ReviewEntry } from '../diff/review-plan';
import { FindRevealContext, useOpenForFind } from '../find-reveal';
import { toolIcon } from '../icons';
import { Markdown } from '../Markdown';
import { ReferenceLookupContext } from '../reference-lookup';
import { ShellCommand, type NamedWord } from '../ShellCommand';
import { useReferenceLookupIn } from '../thread-references';
import { Elapsed } from '../WorkflowAgentLine';
import { LineCounts } from './ChangedFilesRow';
import { Line } from './Line';
import { LINE_BODY, LINE_CHILDREN, LINE_OUTPUT, LINE_QUIET, LINE_SIDE } from './line-look';
import { useWhole, wholeMenu, type Whole } from './use-whole';
import { WholeBar } from './WholeBar';

const OUTPUT_LIMIT = 4000;

// The word a call opens with: the brand or the server of its tool, or what kind of call it is.
const LINE_LEAD = 'shrink-0 font-medium text-text';

// A path, a command or an input on a line: the words of the tool, not of the person.
const LINE_CODE = 'min-w-0 truncate font-mono text-code-sm group-hover/line:text-text';
const CODE_SETTLED = 'text-text-muted dark:text-text-muted/80';
const CODE_LIVE = 'text-text-muted';

// Transparent rather than gone, so a screen reader still reads them, and out of reach of a tap that cannot see them.
const HIDDEN_ARGUMENTS =
    'pointer-events-none opacity-0 transition-opacity group-hover/line:pointer-events-auto group-hover/line:opacity-100 group-focus-visible/line:pointer-events-auto group-focus-visible/line:opacity-100 group-has-focus-visible/line:pointer-events-auto group-has-focus-visible/line:opacity-100';

function clipNotice(text: string): string {
    return text.length > OUTPUT_LIMIT ? `\n${i18next.t('agent-chat:work.moreCharacters', { count: text.length - OUTPUT_LIMIT })}` : '';
}

function clip(text: string): string {
    return text.slice(0, OUTPUT_LIMIT) + clipNotice(text);
}

function hasNames(look: Look): look is Look & Required<Pick<Look, 'useNames'>> {
    return look.useNames !== undefined;
}

/* The detail of a look's run after its lead, with the words its host names drawn as those names. */
function NamedLookDetail({ run, chatId, look }: { run: LookRun; chatId: string; look: Required<Pick<Look, 'useNames'>> }) {
    const scope = useContext(ChatScopeContext);
    const nameOf = useCommandNames(look, scope?.id ?? '', chatId);
    const lookup = useReferenceLookupIn(scope?.id ?? '', chatId);

    const names = run.words.flatMap((word): NamedWord[] => {
        const name = nameOf(word.text, word.option);

        return name === null ? [] : [{ start: word.start - run.leadEnd, end: word.end - run.leadEnd, word: word.text, name }];
    });

    return (
        <ReferenceLookupContext value={lookup}>
            <ShellCommand command={run.detail.slice(run.leadEnd)} names={names} plain />
        </ReferenceLookupContext>
    );
}

function LookDetail({ run, chatId }: { run: LookRun; chatId: string }) {
    const { look } = run;

    if (!hasNames(look)) {
        return run.detail.slice(run.leadEnd);
    }

    // Keyed by the look, so a row whose command turns into another look's starts its hooks again.
    return <NamedLookDetail key={lookKey(look)} run={run} chatId={chatId} look={look} />;
}

const TAG = 'shrink-0 rounded bg-surface-hover px-1.5 text-text-faint';

/* What else the line ran, in quiet tags: the other programs and a heredoc, and how many more runs of a look. */
function LookTags({ run }: { run: LookRun }) {
    const { t } = useTranslation('agent-chat');
    const also = run.heredoc ? [...run.others, t('work.heredoc')] : run.others;

    return (
        <>
            {also.length > 0 && <span className={TAG}>{t('work.alsoRan', { programs: also.join(', ') })}</span>}
            {run.more > 0 && <span className={TAG}>{t('work.moreRuns', { count: run.more })}</span>}
        </>
    );
}

/* What a tool was called with, shown while the line is hovered or focused, and while the find bar is on a hit, which may be in here. */
function CallArguments({ live, children }: { live: boolean; children: ReactNode }) {
    const finding = useContext(FindRevealContext) !== null;

    return <span className={clsx(LINE_CODE, 'shrink-9999', live ? CODE_LIVE : CODE_SETTLED, !finding && HIDDEN_ARGUMENTS)}>{children}</span>;
}

/* The words of a call read as a look's tool: its brand and label, and what it was run on. */
function LookWords({ run, chatId, live }: { run: LookRun; chatId: string; live: boolean }) {
    const { brand } = run.look;

    return (
        <>
            <span className={clsx('shrink-0', live && 'text-text')}>
                {brand !== undefined && <span className={LINE_LEAD}>{brand}</span>}
                {brand !== undefined && run.label !== '' && ' '}
                {brand === undefined ? <span className={LINE_LEAD}>{run.label}</span> : run.label}
            </span>
            {run.detail !== '' && run.shell && (
                <span data-find-field="summary" className={clsx(LINE_CODE, live ? CODE_LIVE : CODE_SETTLED)}>
                    <LookDetail run={run} chatId={chatId} />
                </span>
            )}
            {run.detail !== '' && !run.shell && (
                // One field over the lead and the arguments, so a find counts in the detail as a host reads it.
                <span data-find-field="summary" className={clsx('flex min-w-0 items-baseline gap-2', run.leadEnd > 0 && '-ml-1')}>
                    {run.leadEnd > 0 && <span className={clsx('min-w-0 truncate', live && 'text-text')}>{run.detail.slice(0, run.leadEnd)}</span>}
                    {run.detail.length > run.leadEnd && (
                        <CallArguments live={live}>
                            <LookDetail run={run} chatId={chatId} />
                        </CallArguments>
                    )}
                </span>
            )}
            <LookTags run={run} />
        </>
    );
}

interface CallWordsProps {
    tool: ChatToolItem;
    /* Takes the place of what the call was given. */
    detail?: string | undefined;
    label?: string | undefined;
    live: boolean;
}

/*
 * The words of any other call. A known tool opens with the word of its kind, whatever its CLI calls it; an MCP tool is named
 * after its server and shows its arguments on hover, and any other tool keeps its name.
 */
function CallWords({ tool, detail, label, live }: CallWordsProps) {
    const { t } = useTranslation('agent-chat');
    const line = detail ?? (toolLine(tool.name, tool.input) || (tool.progress?.description ?? ''));
    const mcp = label === undefined ? mcpToolOf(tool.name) : null;
    const word = toolEntry(tool.name)?.word;
    const name = label ?? mcp?.server ?? (word === undefined ? tool.name : t(`work.tools.${word}`));
    const said = label !== undefined || (runsInBackground(tool) && line !== shellCommand(tool.name, tool.input));
    const isPath = detail === undefined && toolSummaryIsPath(tool.name, tool.input);

    return (
        <>
            <span className={LINE_LEAD}>{name}</span>
            {mcp !== null && <span className={clsx('shrink-0', live && 'text-text')}>{mcp.tool}</span>}
            {line !== '' && mcp !== null && (
                <span data-find-field="summary" className="flex min-w-0">
                    <CallArguments live={live}>{line}</CallArguments>
                </span>
            )}
            {line !== '' && mcp === null && (
                <span
                    data-find-field="summary"
                    className={said ? clsx('min-w-0 truncate', live && 'text-text') : clsx(LINE_CODE, live ? CODE_LIVE : CODE_SETTLED)}
                >
                    {isPath ? <MiddleTruncate text={line} /> : line}
                </span>
            )}
        </>
    );
}

/* What a call answered as far as the thread shows it, and the whole once a person asks: from the host when the item carries only the beginning. */
function useToolText(tool: ChatToolItem, chatId: string | undefined): { text: string | null; whole: Whole<string | null> } {
    const { toolOutput } = useChatActions();
    const stored = tool.outputRef !== undefined;
    const beginning = toolResultText(tool.output);
    let fetch: (() => Promise<string | null>) | null = null;

    if (stored && chatId !== undefined && toolOutput !== undefined) {
        fetch = () => toolOutput(chatId, tool.id);
    } else if (!stored && (beginning?.length ?? 0) > OUTPUT_LIMIT) {
        fetch = () => Promise.resolve(tool.output);
    }

    const whole = useWhole(fetch);

    return { text: whole.state.status === 'loaded' ? toolResultText(whole.state.value) : beginning, whole };
}

/* An output clipped while it is the beginning and whole once loaded. A beginning the host keeps the rest of counts no characters it cannot see. */
function OutputText({ text, whole, stored }: { text: string; whole: Whole<string | null>; stored: boolean }) {
    const loaded = whole.state.status === 'loaded';

    return <AnsiOutput text={text} limit={loaded ? undefined : OUTPUT_LIMIT} marksOmitted={loaded || !stored} />;
}

/* A diff keeps its card, with what the call answered under it. */
function DiffBody({ tool, entries, patched, chatId }: { tool: ChatToolItem; entries: readonly ReviewEntry[]; patched: boolean; chatId: string | undefined }) {
    const { t } = useTranslation('agent-chat');
    const { text, whole } = useToolText(tool, chatId);

    return (
        <div className={clsx(LINE_BODY, 'overflow-hidden rounded-lg bg-surface-sunken')}>
            <DiffStack entries={entries} />
            {hasOutput(text) && !patched && (
                <div className="border-t border-border px-3 py-2">
                    <ScrollArea
                        ref={threadMenuActions(wholeMenu(whole, t('work.showFullOutput')))}
                        render={<pre />}
                        data-find-field="output"
                        className="max-h-64"
                        viewportClassName={clsx(
                            'whitespace-pre-wrap font-mono text-code select-text',
                            toolFailed(tool) ? 'text-chat-removed' : 'text-chat-output'
                        )}
                    >
                        <OutputText text={text} whole={whole} stored={tool.outputRef !== undefined} />
                    </ScrollArea>
                    <WholeBar whole={whole} label={t('work.showFullOutput')} failedLabel={t('work.fullOutputFailed')} bytes={tool.outputRef?.bytes} />
                </div>
            )}
        </div>
    );
}

/* What a call answered, muted under the call; a failure in the error color, or its exit code when the tool names one. */
function ToolOutput({ tool, chatId }: { tool: ChatToolItem; chatId: string | undefined }) {
    const { t } = useTranslation('agent-chat');
    const { text, whole } = useToolText(tool, chatId);

    if (!hasOutput(text)) {
        return null;
    }

    const failed = toolFailed(tool);
    const { code, rest } = failed ? exitCodeOf(text) : { code: null, rest: text };

    return (
        <>
            {hasOutput(rest) && (
                <ScrollArea
                    ref={threadMenuActions(wholeMenu(whole, t('work.showFullOutput')))}
                    render={<pre />}
                    data-find-field="output"
                    className="max-h-64"
                    viewportClassName={clsx('whitespace-pre-wrap', failed && code === null ? 'text-status-error' : 'text-text-muted')}
                >
                    <OutputText text={rest} whole={whole} stored={tool.outputRef !== undefined} />
                </ScrollArea>
            )}
            <WholeBar whole={whole} label={t('work.showFullOutput')} failedLabel={t('work.fullOutputFailed')} bytes={tool.outputRef?.bytes} />
            {code !== null && <div className="text-status-error">{t('work.exitCode', { code: String(code) })}</div>}
        </>
    );
}

/* An opened call without a card: what it was asked in the foreground, what it answered muted below. With `chatId` it can ask for an output the thread keeps only the beginning of. */
export function ToolBody({ tool, chatId }: { tool: ChatToolItem; chatId?: string | undefined }) {
    const { renderToolActions, renderToolResult } = useChatHost();

    return (
        <>
            {renderToolActions?.(tool, chatId)}
            {renderToolResult?.(tool, chatId) ?? <OwnToolBody tool={tool} chatId={chatId} />}
        </>
    );
}

function OwnToolBody({ tool, chatId }: { tool: ChatToolItem; chatId?: string | undefined }) {
    const patches = unifiedChanges(tool);
    const changes = patches.length > 0 ? [] : fileChanges(tool.name, tool.input);

    if (patches.length + changes.length > 0) {
        return <DiffBody tool={tool} entries={reviewEntries(patches, changes)} patched={patches.length > 0} chatId={chatId} />;
    }

    const lines = toolCallLines(tool.name, tool.input);
    const summary = toolSummary(tool.name, tool.input);
    // What the agent called its command, where the line above shows the command itself.
    const about = lines.command !== null && summary !== '' && summary !== toolLine(tool.name, tool.input) ? summary : null;

    return (
        <div className={clsx(LINE_BODY, LINE_OUTPUT, 'flex flex-col gap-1.5 select-text')}>
            {about !== null && <p className="font-sans text-xs text-text-muted">{about}</p>}
            {lines.command !== null && (
                <ScrollArea render={<pre />} className="max-h-64" viewportClassName="whitespace-pre-wrap wrap-anywhere text-text">
                    <ShellCommand command={lines.command.slice(0, OUTPUT_LIMIT)} />
                    {clipNotice(lines.command)}
                </ScrollArea>
            )}
            {lines.args.length > 0 && (
                <ScrollArea render={<dl />} className="max-h-64" viewportClassName="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
                    {lines.args.map(([key, value]) => (
                        <Fragment key={key}>
                            <dt className="text-text-faint">{key}</dt>
                            <dd className="whitespace-pre-wrap wrap-anywhere text-text">{clip(value)}</dd>
                        </Fragment>
                    ))}
                </ScrollArea>
            )}
            {lines.text !== null && (
                <ScrollArea render={<pre />} className="max-h-64" viewportClassName="whitespace-pre-wrap wrap-anywhere text-text">
                    {clip(lines.text)}
                </ScrollArea>
            )}
            <ToolOutput tool={tool} chatId={chatId} />
        </div>
    );
}

/* "Copy command" in the thread's menu, for a call that ran one. */
function useCopyCommand(command: string | null): ThreadMenuAction | null {
    const { t } = useTranslation('agent-chat');

    if (command === null || command === '') {
        return null;
    }

    return { id: 'work.copyCommand', group: 'copy', label: t('backgroundCommand.copy'), icon: SquareTerminal, run: () => copyText(command) };
}

/* How a settled call went, at the end of its line: only what is not the ordinary outcome, and the lines an edit changed. */
function CallOutcome({ tool, failed }: { tool: ChatToolItem; failed: boolean }) {
    const { t } = useTranslation('agent-chat');

    if (failed) {
        const { code } = exitCodeOf(toolResultText(tool.output) ?? '');

        return <span className="shrink-0 text-status-error">{code === null ? t('work.failed') : t('work.exit', { code: String(code) })}</span>;
    }

    if (tool.stopped === true) {
        return <span className={LINE_SIDE}>{t('work.interrupted')}</span>;
    }

    if (runsInBackground(tool)) {
        return <span className={LINE_SIDE}>{t('rows.subagent.background')}</span>;
    }

    const lines = tool.state === 'done' ? changedLines(tool) : null;

    return lines === null ? null : <LineCounts {...lines} />;
}

/* Whether a call is open, kept by the thread, so it survives the call joining a group or settling. */
interface CallFold {
    open: boolean;
    onToggle(): void;
}

/* The fold of a call: the thread's where it keeps one, and otherwise the row's own. */
function useCallFold(fold: CallFold | undefined): [open: boolean, setOpen: (open: boolean) => void] {
    const [own, setOwn] = useState(false);

    if (fold === undefined) {
        return [own, setOwn];
    }

    return [
        fold.open,
        (next) => {
            if (next !== fold.open) {
                fold.onToggle();
            }
        }
    ];
}

/* Something the host draws with every line, behind a boundary, so one that throws leaves the thread standing. */
function HostPart({ resetKey, children }: { resetKey: unknown; children: ReactNode }) {
    const { t } = useTranslation('agent-chat');

    return (
        <ErrorBoundary label={t('timeline.cardFailed')} resetKeys={[resetKey]} compact className="relative rounded-lg">
            {children}
        </ErrorBoundary>
    );
}

/* Its own component, so a host that throws is caught by the boundary around it. */
function HostToolCallBody({ tool, chatId }: { tool: ChatToolItem; chatId: string | undefined }) {
    return useChatHost().renderToolCall?.(tool, chatId) ?? null;
}

/* What the host draws under the line of a call, open or closed. */
function HostToolCall({ tool, chatId }: { tool: ChatToolItem; chatId: string | undefined }) {
    const { renderToolCall } = useChatHost();

    if (renderToolCall === undefined) {
        return null;
    }

    return (
        <HostPart resetKey={tool}>
            <HostToolCallBody tool={tool} chatId={chatId} />
        </HostPart>
    );
}

function HostToolGroupBody({ tools, chatId }: { tools: readonly ChatToolItem[]; chatId: string }) {
    return useChatHost().renderToolGroup?.(tools, chatId) ?? null;
}

/* What the host draws under a line that hides these calls: a closed group or a folded turn. */
export function HostToolGroup({ tools, chatId }: { tools: readonly ChatToolItem[]; chatId: string }) {
    const { renderToolGroup } = useChatHost();

    if (renderToolGroup === undefined || tools.length === 0) {
        return null;
    }

    return (
        <HostPart resetKey={tools}>
            <HostToolGroupBody tools={tools} chatId={chatId} />
        </HostPart>
    );
}

interface WorkRowProps {
    tool: ChatToolItem;
    fold?: CallFold;
    /* The chat the call is in, which names the words of a look's run. */
    chatId?: string;
    /* Listed under the line of the group it belongs to. */
    nested?: boolean;
    detail?: string;
    icon?: ReactNode;
    label?: string;
    failed?: boolean;
}

/*
 * One settled tool call: a line, and what it was asked and answered behind it. An image the call
 * looked at is drawn under the line. `icon`, `label` and `failed` let a row that knows the call better name it.
 */
export function WorkRow({ tool, fold, chatId, nested, detail, icon, label, failed = toolFailed(tool) }: WorkRowProps) {
    const { commandLooks, toolLooks, ReadImage } = useChatHost();
    const [open, setOpen] = useCallFold(fold);
    const image = tool.state === 'done' ? readImagePath(tool.name, tool.input) : null;
    useOpenForFind(tool.id, 'output', setOpen);
    const opens = hasToolBody(tool);
    const run = detail === undefined && icon === undefined && label === undefined ? lookRunOf(tool, commandLooks, toolLooks) : null;
    const copyCommand = useCopyCommand(shellCommand(tool.name, tool.input));

    return (
        <div ref={threadMenuActions([copyCommand])} data-find-item={tool.id} className={nested ? LINE_CHILDREN : undefined}>
            <Line
                icon={run === null ? (icon ?? toolIcon(tool.name)) : <run.look.Mark size={12} />}
                tone={failed ? 'failed' : undefined}
                side={<CallOutcome tool={tool} failed={failed} />}
                time={tool.createdAt}
                open={open && opens}
                onToggle={opens ? () => setOpen(!open) : undefined}
            >
                {run === null ? (
                    <CallWords tool={tool} detail={detail} label={label} live={false} />
                ) : (
                    <LookWords run={run} chatId={chatId ?? ''} live={false} />
                )}
            </Line>
            {image !== null && ReadImage !== null && (
                <div className={LINE_BODY}>
                    <ReadImage path={image} />
                </div>
            )}
            <HostToolCall tool={tool} chatId={chatId} />
            {open && opens && <ToolBody tool={tool} chatId={chatId} />}
        </div>
    );
}

/*
 * A call still running: its time counts on the line, and what it prints stands under it once a person opens it, so a line
 * never grows by itself. One that waits for a permission says so, since the request itself stands at the composer.
 */
export function WorkLiveRow({ chatId, tool: derived, nested, fold }: { chatId: string; tool: ChatToolItem; nested?: boolean; fold?: CallFold }) {
    const [chosen, setChosen] = useCallFold(fold);
    const tool = useCurrentItem(chatId, derived);
    const tail = liveOutput(tool);
    const { commandLooks, toolLooks } = useChatHost();
    const run = lookRunOf(tool, commandLooks, toolLooks);
    const awaiting = useAwaitsApproval(chatId, [tool]);
    const { t } = useTranslation('agent-chat');
    const copyCommand = useCopyCommand(shellCommand(tool.name, tool.input));
    const opens = hasToolBody(tool) || tail !== null;
    const open = opens && chosen;

    return (
        <div ref={threadMenuActions([copyCommand])} className={nested ? LINE_CHILDREN : undefined}>
            <Line
                icon={awaiting ? <Icon icon={Hand} size={12} /> : <Spinner size={12} className="text-status-running" />}
                tone={awaiting ? 'waiting' : undefined}
                side={
                    awaiting ? (
                        <span className="shrink-0 text-status-needs-you">{t('work.awaitingApproval')}</span>
                    ) : (
                        <Elapsed startedAt={toolStartedAt(tool)} />
                    )
                }
                open={open}
                onToggle={opens ? () => setChosen(!open) : undefined}
            >
                {run === null ? <CallWords tool={tool} live /> : <LookWords run={run} chatId={chatId} live />}
            </Line>
            <HostToolCall tool={tool} chatId={chatId} />
            {open && hasToolBody(tool) && <ToolBody tool={tool} chatId={chatId} />}
            {open && tail !== null && (
                <ScrollArea
                    render={<pre />}
                    className={clsx(LINE_BODY, LINE_OUTPUT, 'max-h-48')}
                    viewportClassName="whitespace-pre-wrap text-chat-output select-text"
                >
                    <AnsiOutput text={tail} tailLines={12} />
                </ScrollArea>
            )}
        </div>
    );
}

/* What a run is at: the words of its one running call, or how many run side by side. */
function RunningWords({ running, chatId }: { running: readonly ChatToolItem[]; chatId: string | undefined }) {
    const { t } = useTranslation('agent-chat');
    const { commandLooks, toolLooks } = useChatHost();
    const [tool] = running;

    if (tool === undefined) {
        return null;
    }

    if (running.length > 1) {
        return <span className={clsx(LINE_QUIET, 'tabular-nums')}>{t('group.running', { count: running.length })}</span>;
    }

    const run = lookRunOf(tool, commandLooks, toolLooks);

    return (
        <span className={clsx(LINE_QUIET, 'flex items-baseline gap-2')}>
            {run === null ? <CallWords tool={tool} live={false} /> : <LookWords run={run} chatId={chatId ?? ''} live={false} />}
        </span>
    );
}

interface WorkGroupRowProps {
    /* The chat the calls are in, which knows whether one waits for a permission. */
    chatId?: string;
    /* In the order they were made, a running one included. */
    tools: ChatToolItem[];
    summary: string;
    look?: Look | undefined;
    /* What the model thought before these calls, which titles them. */
    thought?: ChatThinkingItem | undefined;
    expanded: boolean;
    onToggle(): void;
}

/* A run of calls as one line, "4 files, 2 searches"; opening it lists every call. While a call runs the line says which and for how long, in the same place. */
export function WorkGroupRow({ chatId, tools, summary, look, thought, expanded, onToggle }: WorkGroupRowProps) {
    const { t } = useTranslation('agent-chat');
    const { toolGroupLine } = useChatHost();
    const failed = tools.filter(toolFailed).length;
    const running = tools.filter((tool) => tool.state === 'running');
    const awaiting = useAwaitsApproval(chatId, running);
    const reasoning = thought === undefined ? null : splitThought(thought.text);
    const line = toolGroupLine?.(tools, running.length > 0) ?? null;
    const words = line?.text ?? summary;
    // The counts of the thread are short enough to stand whole beside other words; those of a host may be a sentence.
    const fit = line === null ? 'shrink-0' : 'min-w-0 truncate';
    let icon = reasoning !== null ? <Icon icon={Brain} size={12} /> : look === undefined ? toolIcon(tools[0]!.name) : <look.Mark size={12} />;

    if (awaiting) {
        icon = <Icon icon={Hand} size={12} />;
    } else if (running.length > 0) {
        icon = <Spinner size={12} className="text-status-running" />;
    }

    return (
        <div data-find-item={thought?.id}>
            <Line
                icon={icon}
                tone={awaiting ? 'waiting' : undefined}
                side={
                    <>
                        {failed > 0 && <span className="shrink-0 text-status-error tabular-nums">{t('group.failed', { count: failed })}</span>}
                        {awaiting ? (
                            <span className="shrink-0 text-status-needs-you">{t('work.awaitingApproval')}</span>
                        ) : (
                            running.length > 0 && <Elapsed startedAt={Math.min(...running.map(toolStartedAt))} />
                        )}
                    </>
                }
                time={thought?.createdAt ?? tools[0]!.createdAt}
                open={expanded}
                onToggle={onToggle}
            >
                {reasoning === null ? (
                    <span className={clsx('tabular-nums', running.length > 0 ? fit : 'min-w-0 truncate')}>{words}</span>
                ) : (
                    <>
                        <span data-find-field="text" className={clsx('min-w-0', expanded ? 'font-medium wrap-anywhere text-text' : 'truncate')}>
                            {reasoning.title}
                        </span>
                        <span className={clsx(LINE_QUIET, 'tabular-nums', line === null && 'shrink-0')}>{words}</span>
                    </>
                )}
                {line?.detail !== undefined && <span className={clsx(LINE_QUIET, 'tabular-nums')}>{line.detail}</span>}
                {/* Opened, the running call has a line of its own, and a title would change its length with every command. */}
                {!expanded && reasoning === null && line === null && <RunningWords running={running} chatId={chatId} />}
            </Line>
            {expanded && reasoning !== null && reasoning.body !== '' && (
                <div className={LINE_CHILDREN}>
                    <div data-find-field="text" className="pb-1 text-xs text-text-muted select-text">
                        <Markdown text={reasoning.body} muted />
                    </div>
                </div>
            )}
            {!expanded && chatId !== undefined && <HostToolGroup tools={tools} chatId={chatId} />}
        </div>
    );
}
