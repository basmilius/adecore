import type { ChatBookmark } from '@adecore/agent-contracts';
import { ContextMenu, EmptyState, ErrorBoundary, Icon, messageOf, ScrollArea, SectionLabel } from '@adecore/ui';
import { useFormatLocale } from '@adecore/ui/format';
import type { Virtualizer } from '@tanstack/react-virtual';
import clsx from 'clsx';
import { LoaderCircle } from 'lucide-react';
import {
    type CSSProperties,
    memo,
    type RefObject,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useReducer,
    useRef,
    useState,
    type ReactNode
} from 'react';
import { useTranslation } from 'react-i18next';
import { useModelName } from '../../agents/model-name';
import { useChatHost, type TimelineFindOptions } from '../../host/host';
import { useHostContextSources, useHostHidesToolCalls, useHostThreadCards, useHostTimelineFind, useHostWelcome } from '../../host/host-hooks';
import { type TimelineRow } from '../../host/timeline-row';
import { useChatScope } from '../../scope';
import { useChatRow, useChats } from '../../state/chats';
import { providersOf } from '../../state/providers';
import { useForkedTurns } from '../forks';
import { bookmarkRows } from '../logic/bookmarks';
import { rowBetween } from '../logic/card-rows';
import { forkRefusal } from '../logic/fork';
import { limitRowsOf } from '../logic/limit-run';
import {
    SCRUBBER_MIN_TICKS,
    STRIP_INSET_PX,
    STRIP_WIDTH_PX,
    messagesInView,
    rowOfTick,
    stepMessage,
    threadPaddingLeft,
    STRIP_CLEARANCE_PX,
    tickOfRow,
    ticksOf,
    ticksWithHits,
    EARLIER_ROW
} from '../logic/scrubber';
import { steeredRows } from '../logic/steered-messages';
import { createTimedRowKeeper, timedRowsOf, withTimedRows } from '../logic/thread-cards';
import { createRowKeeper, createTimelineDeriver, findSubagentBranch, latestCardOf, opensByItself, taskCallsOf } from '../logic/timeline';
import {
    EMPTY_TARGET,
    readTimelineTarget,
    revealRow,
    revealUiReplyBlock,
    uiReplyJump,
    withCurrentText,
    type TimelineTarget,
    type UiReplyTarget
} from '../logic/timeline-target';
import { useChatPreferences } from '../preferences';
import { readingMeasure, readingWidthStyle } from '../reading-width';
import { openFromMain, useSubagentTrail, type SubagentStep } from '../subagent-view';
import { useTimelineFlash } from '../timeline-flash';
import {
    registerItemJumper,
    registerMessageStepper,
    registerTimeline,
    registerTurnJumper,
    noteReadBack,
    scrollGeometryOf,
    setTimelineAtEnd,
    wantsEarlier,
    type ItemJumpOptions,
    type ScrollGeometry,
    type ReadingAnchor,
    type TurnTarget
} from '../timeline-scroll';
import { BookmarkMarker } from './BookmarkMarker';
import { ChatEmptyScene } from './ChatEmptyScene';
import { CoveredBottomContext } from './covered-bottom';
import { FileLinkContext } from './file-links';
import { FindRevealContext } from './find-reveal';
import { MessageActions } from './MessageActions';
import { QuoteTakerContext, type QuoteTaker } from './quote-selection';
import { QuoteButton } from './QuoteButton';
import { ReferenceLookupContext } from './reference-lookup';
import { UiReplyNavigationContext } from './reply-context';
import { ReplyHeader } from './rows/MessageRows';
import { FOLLOW_THRESHOLD_PX, replyGoesOn, replyHeader } from './rows/row-rhythm';
import { RowContainer } from './rows/RowContainer';
import { Row, type RowProps } from './rows/Rows';
import { SteeredMessageState } from './rows/SteeredMessageState';
import { Scrubber, type CardChat } from './Scrubber';
import { ThreadReferenceContext, useThreadReferenceLookup } from './thread-references';
import { standAtEnd, useTimelineVirtualizer } from './timeline-virtualizer';
import { TimelineMenuPopup } from './TimelineMenu';
import { useOpenCalls, useToggleSet } from './useToggleSet';
import { VisualDialogs } from './VisualDialogs';
import { WelcomeGreeting } from './Welcome';

const ESTIMATED_ROW_PX = 56;
// A wheel that counts in lines rather than pixels moves this far per line.
const WHEEL_LINE_PX = 16;
// How long a jump waits for a thread that is still loading before it calls the item missing.
const JUMP_THREAD_WAIT_MS = 8000;

/* Moves a scroller by a wheel event's delta, keeping the DOM mutation outside the component render body. */
function scrollByWheel(scroller: HTMLElement, deltaMode: number, deltaX: number, deltaY: number): void {
    const unit = deltaMode === 1 ? WHEEL_LINE_PX : deltaMode === 2 ? scroller.clientHeight : 1;
    scroller.scrollTop += deltaY * unit;
    scroller.scrollLeft += deltaX * unit;
}

/* A jump puts its row at the top and stops following the end, so the reader stays where they landed. */
function showRowAtTop(virtualizer: Virtualizer<HTMLDivElement, Element>, followRef: RefObject<boolean>, index: number): void {
    followRef.current = false;
    virtualizer.scrollToIndex(index, { align: 'start' });
}

/* How tall the composer's text grows before it scrolls: 40% of the thread, for every message, but never too small to write in nor most of a tall one. */
function composerMaxHeight(frameHeight: number): number {
    return Math.round(Math.min(320, Math.max(200, frameHeight * 0.4)));
}

/* What of the composer's height covers the thread: all of it while it fits, none in a welcome or once it fills the frame. */
function coveredBy(composerHeight: number, frameHeight: number, welcome: boolean): number {
    return !welcome && composerHeight < frameHeight - FOLLOW_THRESHOLD_PX ? composerHeight : 0;
}

/* Whether a wheel over `target` moves a scroller between it and `boundary`, such as a long draft. */
function scrollsWithin(target: Element, boundary: Element, deltaX: number, deltaY: number): boolean {
    for (let element: Element | null = target; element !== null; element = element.parentElement) {
        const { overflowX, overflowY } = getComputedStyle(element);
        const scrollsY = (overflowY === 'auto' || overflowY === 'scroll') && element.scrollHeight > element.clientHeight;
        const scrollsX = (overflowX === 'auto' || overflowX === 'scroll') && element.scrollWidth > element.clientWidth;

        if (scrollsY && (deltaY < 0 ? element.scrollTop > 0 : deltaY > 0 && element.scrollTop + element.clientHeight < element.scrollHeight)) {
            return true;
        }

        if (scrollsX && (deltaX < 0 ? element.scrollLeft > 0 : deltaX > 0 && element.scrollLeft + element.clientWidth < element.scrollWidth)) {
            return true;
        }

        if (element === boundary) {
            return false;
        }
    }

    return false;
}

/* A thread before its first message: which model answers, and what the lines into this node let it read. */
function EmptyThread({ chatId }: { chatId: string }) {
    const { renderEmptyThread } = useChatHost();
    const { t } = useTranslation('agent-chat');
    const info = useChatRow(chatId, (row) => row?.info ?? null);
    const model = useModelName(info?.provider, info?.selection.model ?? '');
    const sources = useHostContextSources(chatId);

    return (
        <div className="flex grow items-center justify-center">
            <div className="flex max-w-sm flex-col items-center gap-3 px-6 py-8 text-center">
                <EmptyState
                    scene={info ? <ChatEmptyScene provider={info.provider} /> : undefined}
                    title={info ? t('timeline.empty.ready', { model }) : undefined}
                    className="p-0"
                >
                    {info ? t('timeline.empty.task') : t('timeline.empty.ask')}
                </EmptyState>
                {renderEmptyThread?.(chatId)}
                {sources.length > 0 && (
                    <div className="flex max-w-full flex-col items-center gap-1">
                        <SectionLabel>{t('timeline.empty.canRead')}</SectionLabel>
                        <span className="max-w-full text-xs text-text-muted">{sources.map((source) => source.title).join(', ')}</span>
                    </div>
                )}
            </div>
        </div>
    );
}

/*
 * A row of the thread behind the chapter line of its bookmark. A message, the only row that takes a
 * bookmark, gets its actions under it; every other row carries a bookmark only for a reply it folds.
 */
function MarkableRow({
    row,
    chatId,
    bookmark,
    goesOn,
    children
}: {
    row: TimelineRow;
    chatId: string;
    bookmark: ChatBookmark | null;
    goesOn: boolean;
    children: ReactNode;
}) {
    if (row.kind !== 'user' && row.kind !== 'assistant') {
        return (
            <>
                {bookmark !== null && <BookmarkMarker chatId={chatId} itemId={bookmark.itemId} bookmark={bookmark} />}
                {children}
            </>
        );
    }

    return (
        <>
            <BookmarkMarker chatId={chatId} itemId={row.id} bookmark={bookmark} />
            <div className="group/message relative">
                {children}
                {row.kind === 'user' && row.delivery !== undefined ? (
                    <SteeredMessageState chatId={chatId} delivery={row.delivery} />
                ) : (
                    <MessageActions chatId={chatId} row={row} floating={goesOn} />
                )}
            </div>
        </>
    );
}

interface ThreadRowProps extends Omit<RowProps, 'openConversation'> {
    previous: TimelineRow | null;
    next: TimelineRow | null;
    index: number;
    top: number;
    measure: (element: HTMLDivElement | null) => void;
    flashNonce: number | null;
    bookmark: ChatBookmark | null;
    openConversation(step: SubagentStep): void;
}

/* Memoized with stable props, so a streamed word or a scroll draws only the rows it changed. */
const ThreadRow = memo(function ThreadRow({ row, previous, next, index, top, measure, chatId, flashNonce, bookmark, ...actions }: ThreadRowProps) {
    const hostSpeaks = useChatHost().saidBy !== undefined;
    const header = replyHeader(row, previous, hostSpeaks);

    return (
        <RowContainer row={row} previous={previous} index={index} top={top} ref={measure}>
            {flashNonce !== null && <span key={flashNonce} className="chat-flash pointer-events-none absolute inset-0 rounded-lg" aria-hidden />}
            {header !== null && (
                <div className="chat-column-content w-full">
                    <ReplyHeader chatId={chatId} at={header.at} />
                </div>
            )}
            <MarkableRow row={row} chatId={chatId} bookmark={bookmark} goesOn={replyGoesOn(row, next, hostSpeaks)}>
                <Row row={row} chatId={chatId} {...actions} />
            </MarkableRow>
        </RowContainer>
    );
});

/* Its own component, so a referable that changes draws the rows that show it and not the whole `Timeline`. */
function ThreadReferences({ scopeId, chatId, children }: { scopeId: string; chatId: string; children: ReactNode }) {
    const lookup = useThreadReferenceLookup(scopeId, chatId);
    const current = useRef(lookup);

    useLayoutEffect(() => {
        current.current = lookup;
    }, [lookup]);

    return (
        <ThreadReferenceContext.Provider value={{ scopeId, chatId, lookup, current }}>
            <ReferenceLookupContext.Provider value={lookup}>{children}</ReferenceLookupContext.Provider>
        </ThreadReferenceContext.Provider>
    );
}

/*
 * `overlay` stands in the thread's place and runs on under the composer as the thread does
 * (`CoveredBottomContext`), so the thread keeps where it was underneath and the composer stays in
 * reach for the prompts it answers.
 * `onContentHeight` hears what the thread's rows and its padding take once the rows in view are laid
 * out at their real heights, and apart from it what the composer takes, for a host that sizes its
 * frame to either. Rows out of view still count at an estimate, so a frame up to the viewport's height gets it exact.
 */
export function Timeline({
    chatId,
    composer,
    overlay,
    onContentHeight
}: {
    chatId: string;
    composer?: ReactNode;
    overlay?: ReactNode;
    onContentHeight?: (height: number, composerHeight: number) => void;
}) {
    const host = useChatHost();
    const { fork } = host;
    const { t, i18n } = useTranslation('agent-chat');
    const locale = useFormatLocale();
    const order = useChatRow(chatId, (row) => row?.order);
    // The structure, not the items. A delta growing a reply must not derive every row again.
    const items = useChatRow(chatId, (row) => row?.structure);
    const activeTurnId = useChatRow(chatId, (row) => row?.info.activeTurnId ?? null);
    const cwd = useChatRow(chatId, (row) => row?.info.cwd ?? null);
    const hasTurns = useChatRow(chatId, (row) => (row?.info.usage.turns ?? 0) > 0);
    const bookmarks = useChatRow(chatId, (row) => row?.bookmarks);
    const outlineBefore = useChatRow(chatId, (row) => row?.outlineBefore);
    const visuals = useChatRow(chatId, (row) => row?.visuals);
    const forkedTurns = useForkedTurns(chatId);
    const historyPending = useChatRow(chatId, (row) => row?.historyPending === true);
    const cursor = useChatRow(chatId, (row) => row?.history?.cursor ?? null);
    const scope = useChatScope();
    const { id: scopeId, keyOf } = scope;

    // Read when the menu opens rather than subscribed to, for the same reason the rows use the structure.
    const fullItems = () => useChats.getState().byKey[keyOf(chatId)]?.items;

    const scrollRef = useRef<HTMLDivElement>(null);
    const overlayRef = useRef<HTMLDivElement>(null);
    const threadRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const quoteTakerRef = useRef<QuoteTaker | null>(null);

    const registerQuoteTaker = useCallback((take: QuoteTaker) => {
        quoteTakerRef.current = take;

        return () => {
            if (quoteTakerRef.current === take) {
                quoteTakerRef.current = null;
            }
        };
    }, []);

    const followRef = useRef(true);

    const stopFollowing = useCallback(() => {
        followRef.current = false;
    }, []);

    const groups = useToggleSet(stopFollowing);
    const { add: addGroup, remove: removeGroup } = groups;
    const calls = useOpenCalls(addGroup);
    const turns = useToggleSet(stopFollowing);
    const subagents = useToggleSet(stopFollowing);
    const scrollGeometry = useRef<ScrollGeometry>({ top: 0, height: 0, viewport: 0, width: 0 });
    const [target, setTarget] = useState<TimelineTarget>(EMPTY_TARGET);
    const { trail, show } = useSubagentTrail(chatId);
    const frameRef = useRef<HTMLDivElement>(null);
    const composerRef = useRef<HTMLDivElement>(null);
    const spacerRef = useRef<HTMLDivElement>(null);
    const [composerHeight, setComposerHeight] = useState(0);
    const [frame, setFrame] = useState({ width: 0, height: 0, column: false });
    const [loadingEarlier, setLoadingEarlier] = useState(false);
    const loadingEarlierRef = useRef(false);
    const askedCursorRef = useRef<string | null>(null);
    const turnedAwayRef = useRef(false);
    const pageFailedRef = useRef<(failedChat: string, error: unknown) => void>(() => undefined);
    const anchorRef = useRef<ReadingAnchor | null>(null);
    const headRef = useRef<string | undefined>(undefined);

    const loadEarlier = useCallback(() => {
        if (cursor === null) {
            return;
        }

        if (loadingEarlierRef.current) {
            turnedAwayRef.current = cursor !== askedCursorRef.current;

            return;
        }

        askedCursorRef.current = cursor;
        turnedAwayRef.current = false;
        loadingEarlierRef.current = true;
        setLoadingEarlier(true);

        // A page that failed is asked for again on the next scroll; the thread keeps what it has.
        void scope.chats
            .loadEarlier(chatId, cursor)
            .catch((error: unknown) => pageFailedRef.current(chatId, error))
            .finally(() => {
                loadingEarlierRef.current = false;
                setLoadingEarlier(false);
            });
    }, [scope, chatId, cursor]);

    // A page's rows can commit while its request still counts as running, and whoever wants the page before it, a find or
    // a jump, is turned away then. Only a cursor that was not asked for yet counts, so a page that failed never loops.
    useEffect(() => {
        if (!loadingEarlier && turnedAwayRef.current) {
            turnedAwayRef.current = false;
            loadEarlier();
        }
    }, [loadingEarlier, loadEarlier]);

    const hideTools = useHostHidesToolCalls(scopeId, chatId);
    const [deriveRows] = useState(createTimelineDeriver);
    const [keepTimedRows] = useState(() => createTimedRowKeeper(createRowKeeper()));
    const language = i18n.language;

    const threadRows = useMemo(() => {
        if (!order || !items) {
            return [];
        }

        return deriveRows(
            order.map((id) => items[id]!),
            {
                expandedGroups: groups.ids,
                openCalls: calls.ids,
                expandedTurns: turns.ids,
                expandedSubagents: subagents.ids,
                activeTurnId,
                forkedTurns,
                commandLooks: host.commandLooks,
                toolLooks: host.toolLooks,
                hideTools,
                language,
                locale
            }
        );
    }, [
        deriveRows,
        order,
        items,
        groups.ids,
        calls.ids,
        turns.ids,
        subagents.ids,
        activeTurnId,
        forkedTurns,
        host.commandLooks,
        host.toolLooks,
        hideTools,
        language,
        locale
    ]);

    const cards = useHostThreadCards(scopeId, chatId);
    const drawsVisuals = host.visuals !== null;
    // Where the part of the thread this client holds begins, while there is a page before it.
    const heldFrom = cursor === null ? null : (items?.[order?.[0] ?? '']?.createdAt ?? null);
    const timed = useMemo(
        () => keepTimedRows(timedRowsOf(cards, drawsVisuals ? (visuals ?? []) : null, heldFrom)),
        [keepTimedRows, cards, drawsVisuals, visuals, heldFrom]
    );
    const heldRows = useMemo(() => withTimedRows(threadRows, timed), [threadRows, timed]);
    const queue = useChatRow(chatId, (row) => row?.info.queue);
    const steered = useMemo(() => steeredRows(queue, items), [queue, items]);
    const rows = useMemo(() => (steered.length === 0 ? heldRows : [...heldRows, ...steered]), [heldRows, steered]);
    const latestCard = useMemo(() => latestCardOf(rows), [rows]);

    const welcomes = useHostWelcome(chatId);

    const loadingHistory = historyPending && (hasTurns || activeTurnId !== null || (order?.length ?? 0) > 0);
    const empty = rows.length === 0;
    // A chat that took a turn before is one whose thread has not come in yet, not one to greet.
    const welcome = !loadingHistory && welcomes && empty && !hasTurns && activeTurnId === null;
    const marks = useMemo(() => bookmarkRows(heldRows, bookmarks ?? [], items ?? {}), [heldRows, bookmarks, items]);
    // Without the messages at the end the agent does not have yet, which no bookmark or jump can name.
    const ticks = useMemo(() => ticksOf(heldRows, marks, outlineBefore, bookmarks), [heldRows, marks, outlineBefore, bookmarks]);
    // A message a jump is on its way to; it may first have to open the turn its reply folded into.
    const [seeking, setSeeking] = useState<{ itemId: string; block?: UiReplyTarget; key: string; options?: ItemJumpOptions } | null>(null);
    const [landing, setLanding] = useState<{ target: UiReplyTarget | { rowId: string }; key: string } | null>(null);
    // A turn a jump is on its way to, which waits for the page its messages are on to come in.
    const [revealing, setRevealing] = useState<{ turnId: string; target: TurnTarget } | null>(null);
    const flash = useTimelineFlash((s) => s.target);

    const revealBlock = (block: UiReplyTarget): void => {
        setLanding(null);
        setSeeking({ itemId: block.itemId, block, key: keyOf(chatId) });
    };

    const uiNavigation = {
        chatId,
        reveal: revealBlock,
        flash: flash?.key === keyOf(chatId) && flash.block ? { itemId: flash.rowId, ...flash.block, nonce: flash.nonce } : null
    };

    // Whether the thread's text clears the strip depends on the width of the view, which only the thread's own frame tells.
    useLayoutEffect(() => {
        const element = frameRef.current;

        if (element === null) {
            return;
        }

        const column = element.closest('.chat-column') !== null;

        const measure = (): void =>
            setFrame((current) =>
                current.width === element.offsetWidth && current.height === element.offsetHeight && current.column === column
                    ? current
                    : { width: element.offsetWidth, height: element.offsetHeight, column }
            );

        const observer = new ResizeObserver(measure);
        observer.observe(element);
        measure();

        return () => observer.disconnect();
    }, []);

    const pinToEnd = useCallback((): void => {
        const element = scrollRef.current;

        if (!followRef.current || element === null) {
            return;
        }

        element.scrollTop = element.scrollHeight;
        scrollGeometry.current = scrollGeometryOf(element);
    }, []);

    const coverRef = useRef({ frameHeight: frame.height, welcome });

    useLayoutEffect(() => {
        coverRef.current = { frameHeight: frame.height, welcome };
    }, [frame.height, welcome]);

    useLayoutEffect(() => {
        const element = composerRef.current;

        if (element === null) {
            return;
        }

        // The composer lies outside the scroller, so the space under the thread follows its height here,
        // before the page paints, and the end with it; the state is drawn only after that paint.
        const measure = () => {
            const height = element.offsetHeight;
            const spacer = spacerRef.current;

            if (spacer !== null) {
                spacer.style.height = `${coveredBy(height, coverRef.current.frameHeight, coverRef.current.welcome)}px`;
                pinToEnd();
            }

            setComposerHeight(height);
        };

        const observer = new ResizeObserver(measure);
        observer.observe(element);
        measure();

        return () => observer.disconnect();
    }, [pinToEnd]);

    // A composer that would leave too little of the thread covers the frame and scrolls by itself.
    const coveredHeight = coveredBy(composerHeight, frame.height, welcome);
    const fillsFrame = !welcome && coveredHeight === 0 && composerHeight > 0;
    const coveredHeightRef = useRef(coveredHeight);

    useLayoutEffect(() => {
        coveredHeightRef.current = coveredHeight;
    }, [coveredHeight]);

    // The composer pages through the thread with PageUp and PageDown; this is the element it moves.
    useEffect(() => {
        const unregister = registerTimeline(
            chatId,
            scrollRef.current,
            (enabled) => {
                followRef.current = enabled;
            },
            () => coveredHeightRef.current
        );
        setTimelineAtEnd(chatId, followRef.current);

        return unregister;
    }, [chatId]);

    const [measuredThread, setMeasuredThread] = useState<string | null>(null);
    const initialLayout = measuredThread !== keyOf(chatId);
    const [, settleLayout] = useReducer((count: number) => count + 1, 0);

    /*
     * Rows are measured as they render, so the end moves while it is drawn (a streamed line, a diff that
     * highlights, an image that loads). `scrollToIndex` aims at where a row was when asked and fell
     * short; the scroller's own bottom is a fact, and a new total size says a row was measured again.
     * A word that does not add a line moves nothing, so the thread does not listen to the words.
     */
    const { virtualizer, totalSize, virtualRows, measurements, scrollTop, viewport, measureElement } = useTimelineVirtualizer({
        threadKey: keyOf(chatId),
        rows,
        count: loadingHistory ? 0 : rows.length,
        scrollRef,
        initialLayout,
        followRef,
        frameWidth: frame.width,
        frameHeight: frame.height,
        coveredHeight
    });

    useLayoutEffect(() => {
        if (!initialLayout || empty || loadingHistory || frame.height === 0) {
            return;
        }

        if (followRef.current) {
            standAtEnd(virtualizer, totalSize);
        }

        // Ref measurements can change offsets after render. Commit those offsets before the first paint.
        const measured = virtualizer.getVirtualItems();
        const drawn = new Map(virtualRows.map((row) => [row.key, row]));

        if (measured.some((row) => drawn.get(row.key)?.start !== row.start || drawn.get(row.key)?.size !== row.size)) {
            settleLayout();

            return;
        }

        if (measured.at(-1)?.index === rows.length - 1) {
            // Commits the measured first-paint flag once virtualizer DOM measurements settle.
            // oxlint-disable-next-line react/set-state-in-effect
            setMeasuredThread(keyOf(chatId));
        }
    }, [initialLayout, empty, loadingHistory, frame.height, virtualRows, totalSize, virtualizer, rows.length, keyOf, chatId]);

    useLayoutEffect(() => {
        const thread = threadRef.current;

        if (onContentHeight === undefined || initialLayout || empty || loadingHistory || thread === null) {
            return;
        }

        const style = getComputedStyle(thread);
        onContentHeight(totalSize + (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0), composerHeight);
    }, [onContentHeight, initialLayout, empty, loadingHistory, totalSize, composerHeight]);

    useLayoutEffect(() => {
        // The space under the thread is the composer's height, so that height is part of this end position.
        pinToEnd();
    }, [pinToEnd, rows.length, totalSize, composerHeight, frame.height]);

    /*
     * A row measured again after the first paint is seen by an observer before the page paints, but the
     * state it sets is drawn after that paint. The end is pinned here as well, so the page never paints
     * the thread with its end out of view.
     */
    useLayoutEffect(() => {
        const content = contentRef.current;

        if (content === null) {
            return;
        }

        const observer = new ResizeObserver(pinToEnd);
        observer.observe(content);

        return () => observer.disconnect();
    }, [pinToEnd]);

    const head = order?.[0];

    // Prepending history moves rows; keep the reader on the same row at the same height.
    useLayoutEffect(() => {
        const moved = head !== headRef.current;
        headRef.current = head;

        const element = scrollRef.current;

        if (element === null || followRef.current) {
            return;
        }

        const anchor = anchorRef.current;
        const index = moved && anchor !== null ? rows.findIndex((row) => row.id === anchor.id) : -1;

        if (anchor !== null && index !== -1) {
            virtualizer.getTotalSize();
            element.scrollTop = virtualizer.measurementsCache[index]!.start - anchor.offset;

            return;
        }

        // The rows changed under a reader who did not scroll, so the row they read may be another one now, or gone.
        const row = virtualizer.getVirtualItemForOffset(element.scrollTop);
        anchorRef.current = row === undefined ? null : { id: String(row.key), offset: row.start - element.scrollTop };
    }, [head, rows, virtualizer]);

    // Close to the top, the page before goes in; again after each page that left too little above the reader.
    // A page's rows can commit while its request still counts as running, so the end of that request asks again,
    // since a thread too short to scroll gets no scroll event to do it. A cursor asked for once is left to the
    // next scroll, so a page that failed or changed nothing is not asked for in a loop.
    useEffect(() => {
        const element = scrollRef.current;

        if (element !== null && !loadingEarlier && cursor !== askedCursorRef.current && wantsEarlier(element)) {
            loadEarlier();
        }
    }, [rows, cursor, loadEarlier, loadingEarlier, frame.height]);

    // A sub-agent in the thread's place hides the thread, and the strip and the keyboard go with it.
    const onMainAgent = trail.length === 0;
    // A node on a canvas has no strip. It is too narrow to give up a column of its width.
    const showsScrubber = frame.column && onMainAgent && ticks.length >= SCRUBBER_MIN_TICKS;
    const readingWidth = useChatPreferences((preferences) => preferences.readingWidth);
    const paddingLeft = threadPaddingLeft(frame.width, showsScrubber, readingMeasure(readingWidth));

    const starts = useMemo(
        () => ({
            length: ticks.length,
            at: (index: number): number | undefined => {
                const tick = ticks.at(index);

                return tick === undefined ? undefined : (measurements[tick.rowIndex]?.start ?? tick.rowIndex * ESTIMATED_ROW_PX);
            }
        }),
        [ticks, measurements]
    );

    const visibleHeight = Math.max(0, viewport - coveredHeight);
    const visibleHeightRef = useRef(visibleHeight);

    useLayoutEffect(() => {
        visibleHeightRef.current = visibleHeight;
    }, [visibleHeight]);

    const inView = showsScrubber ? messagesInView({ starts, scrollTop, visibleHeight }) : null;
    /*
     * The virtualizer draws again only when its range of rows changes, which a scroll inside one long
     * row never does; the scroll itself redraws the strip once the messages in view are others.
     */
    const [, redrawStrip] = useReducer((count: number) => count + 1, 0);
    const stripRef = useRef({ starts, inView });

    useLayoutEffect(() => {
        stripRef.current = { starts, inView };
    }, [starts, inView]);

    const followStrip = (element: HTMLElement): void => {
        const { starts: current, inView: shown } = stripRef.current;

        if (shown === null) {
            return;
        }

        const next = messagesInView({ starts: current, scrollTop: element.scrollTop, visibleHeight: visibleHeightRef.current });

        if (next?.first !== shown.first || next?.last !== shown.last) {
            redrawStrip();
        }
    };

    // One object while what it holds stays, so a find that keys an effect on it does not run it for every scroll.
    const findOptions = useMemo<TimelineFindOptions>(
        () => ({
            chatId,
            frame: frameRef,
            thread: threadRef,
            scroller: scrollRef,
            enabled: onMainAgent,
            rows,
            structure: items,
            order,
            firstRowInView: () => {
                const top = scrollRef.current?.scrollTop ?? 0;

                return virtualizer.getVirtualItems().find((virtualRow) => virtualRow.end > top)?.index ?? 0;
            },
            openTurn: turns.add,
            // In the set of one that opens by itself, an id means a person closed it.
            openGroup: (id) => (opensByItself(id) ? removeGroup(id) : addGroup(id)),
            openSubagent: subagents.add,
            // A row already on screen stays put; the find scrolls to the match itself once it is drawn.
            scrollToRow: (index) => {
                const top = scrollRef.current?.scrollTop ?? 0;
                const bottom = top + visibleHeightRef.current;

                if (!virtualizer.getVirtualItems().some((virtualRow) => virtualRow.index === index && virtualRow.end > top && virtualRow.start < bottom)) {
                    virtualizer.scrollToIndex(index, { align: 'center' });
                }
            },
            coveredHeight: () => coveredHeightRef.current,
            stopFollowing
        }),
        [chatId, onMainAgent, rows, items, order, virtualizer, turns.add, addGroup, removeGroup, subagents.add, stopFollowing]
    );

    const chatFind = useHostTimelineFind(findOptions);
    const searching = chatFind.open;

    const findWaitsRef = useRef(false);

    // A find covers the whole thread, so every page before this one comes in while it is open.
    useEffect(() => {
        findWaitsRef.current = searching;

        if (searching) {
            loadEarlier();
        }
    }, [searching, loadEarlier]);

    const found = searching ? ticksWithHits(ticks, chatFind.hitRows) : [];
    const foundCurrent = chatFind.currentRow === null ? null : tickOfRow(ticks, chatFind.currentRow);

    const jumpTo = (index: number): void => {
        const tick = ticks[index];

        if (!tick) {
            return;
        }

        // A message before the rows this client holds comes in page by page until its row is there.
        if (tick.bookmark !== null || tick.rowIndex === EARLIER_ROW) {
            setLanding(null);
            setSeeking({ itemId: tick.bookmark?.itemId ?? tick.id, key: keyOf(chatId) });

            return;
        }

        showRowAtTop(virtualizer, followRef, tick.rowIndex);
    };

    useLayoutEffect(() => {
        if (seeking === null) {
            return;
        }

        if (seeking.key !== keyOf(chatId)) {
            // Clears stale jump state after switching chats.
            // oxlint-disable-next-line react/set-state-in-effect
            setSeeking(null);

            return;
        }

        if (loadingHistory) {
            return;
        }

        if (seeking.block) {
            const jump = uiReplyJump(seeking.block, rows, items, turns.ids, cursor !== null);

            if (jump.kind === 'earlier') {
                loadEarlier();
            } else if (jump.kind === 'turn') {
                turns.add(jump.turnId);
            } else {
                setSeeking(null);

                if (jump.kind === 'row') {
                    showRowAtTop(virtualizer, followRef, jump.index);
                    setLanding({ target: seeking.block, key: seeking.key });
                }
            }

            return;
        }

        const taskRow =
            items && order
                ? taskCallsOf(
                      order.map((id) => items[id]!),
                      host.toolLooks
                  ).get(seeking.itemId)
                : undefined;
        const index = rowOfTick(rows, taskRow ?? seeking.itemId, items, order);

        if (index !== -1) {
            const row = rows[index]!;
            const inside = rowBetween(row, seeking.itemId);

            // A closed card does not show what it went on over; its rows come in again once it is open.
            if (inside !== null && row.kind === 'work-card' && !row.expanded) {
                (opensByItself(row.toggleId) ? removeGroup : addGroup)(row.toggleId);

                return;
            }

            setSeeking(null);
            showRowAtTop(virtualizer, followRef, index);
            setLanding(inside === null ? null : { target: { rowId: inside.id }, key: seeking.key });

            if (seeking.options?.flash) {
                useTimelineFlash.getState().flash(seeking.key, inside?.id ?? row.id, false);
            }

            return;
        }

        // The thread has not loaded yet, so nothing says the item is missing; the effect below bounds the wait.
        if (items === undefined) {
            return;
        }

        const item = items[seeking.itemId];

        if (item === undefined && cursor !== null) {
            loadEarlier();

            return;
        }

        const turnId = item?.turnId ?? null;

        if (turnId !== null && !turns.ids.has(turnId)) {
            turns.add(turnId);

            return;
        }

        setSeeking(null);
        seeking.options?.onMissing?.();
    }, [seeking, rows, items, order, turns, virtualizer, cursor, loadEarlier, keyOf, chatId, loadingHistory, host.toolLooks, addGroup, removeGroup]);

    /*
     * A jump ends with the page it waited for, or the next change of the thread would run it long after
     * the person went on. `onMissing` stays out of it, since the message may well be on that page.
     */
    useLayoutEffect(() => {
        pageFailedRef.current = (failedChat, error) => {
            if (failedChat !== chatId || (seeking === null && revealing === null && !findWaitsRef.current)) {
                return;
            }

            findWaitsRef.current = false;
            setSeeking(null);
            setRevealing(null);
            host.notify({ kind: 'error', title: t('timeline.earlierFailed'), description: messageOf(error) });
        };

        return () => {
            pageFailedRef.current = () => undefined;
        };
    }, [chatId, seeking, revealing, host, t]);

    const waitingForThread = seeking !== null && (items === undefined || loadingHistory);

    useEffect(() => {
        if (!waitingForThread) {
            return;
        }

        const timer = window.setTimeout(() => {
            setSeeking(null);
            seeking?.options?.onMissing?.();
        }, JUMP_THREAD_WAIT_MS);

        return () => window.clearTimeout(timer);
    }, [waitingForThread, seeking]);

    useEffect(
        () =>
            registerItemJumper(keyOf(chatId), (itemId, options) => {
                setLanding(null);
                setSeeking({ itemId, key: keyOf(chatId), options });
            }),
        [keyOf, chatId]
    );

    useLayoutEffect(() => {
        if (!landing || landing.key !== keyOf(chatId)) {
            return;
        }

        let frame = 0;
        let attempts = 0;

        const reveal = () => {
            const scroller = scrollRef.current;
            const { target } = landing;
            const revealed = scroller !== null && ('rowId' in target ? revealRow(scroller, target.rowId) : revealUiReplyBlock(scroller, target));

            if (revealed) {
                if (!('rowId' in target)) {
                    useTimelineFlash.getState().flash(keyOf(chatId), target.itemId, false, target);
                }

                setLanding(null);
            } else if (attempts + 1 < 30) {
                attempts += 1;
                // Virtual rows mount after scrollToIndex updates the visible range.
                frame = requestAnimationFrame(reveal);
            } else {
                setLanding(null);
            }
        };

        frame = requestAnimationFrame(reveal);

        return () => cancelAnimationFrame(frame);
    }, [landing, keyOf, chatId]);

    useLayoutEffect(() => {
        if (revealing === null) {
            return;
        }

        const { turnId, target } = revealing;
        const changes = target === 'changes' ? rows.findIndex((row) => row.kind === 'changed-files' && row.turnId === turnId) : -1;
        const opening = order?.map((id) => items?.[id]).find((item) => item?.kind === 'user' && item.turnId === turnId);
        const openers = [opening?.id, `start-${turnId}`, `fold-${turnId}`, `working-${turnId}`];
        const opener = rows.findIndex((row) => openers.includes(row.id));
        const limitRow = limitRowsOf(rows).get(turnId);
        const found = changes !== -1 ? changes : opener !== -1 || limitRow === undefined ? opener : rows.findIndex((row) => row.id === limitRow);

        if (found !== -1) {
            // Clears the pending turn jump once the target row is mounted and scrolled into view.
            // oxlint-disable-next-line react/set-state-in-effect
            setRevealing(null);
            showRowAtTop(virtualizer, followRef, found);
            useTimelineFlash.getState().flash(keyOf(chatId), rows[found]!.id, changes !== -1);

            return;
        }

        // The turn is before the page this thread holds; a thread that holds it all has no such turn.
        if (cursor === null) {
            setRevealing(null);

            return;
        }

        loadEarlier();
    }, [revealing, rows, order, items, virtualizer, cursor, loadEarlier, keyOf, chatId]);

    useEffect(() => registerTurnJumper(keyOf(chatId), (turnId, target) => setRevealing({ turnId, target })), [keyOf, chatId]);
    // The strip is memoized and draws on every scroll, so it gets one callback for its life.
    const jumpRef = useRef(jumpTo);

    useLayoutEffect(() => {
        jumpRef.current = jumpTo;
    });

    const pick = (index: number): void => jumpRef.current(index);

    // Read when the card asks rather than on every render, so the strip's memo holds while the thread streams.
    const cardChat: CardChat = {
        chatId,
        canFork: (turnId) => {
            if (fork === null) {
                return false;
            }

            const row = useChats.getState().byKey[keyOf(chatId)];

            return forkRefusal(row?.info ?? null, row?.structure[turnId], providersOf(scopeId)) === null;
        },
        fork: (turnId) => fork?.(chatId, turnId)
    };

    const stepRef = useRef<(direction: -1 | 1) => boolean>(() => false);

    useLayoutEffect(() => {
        stepRef.current = (direction) => {
            if (!onMainAgent) {
                return false;
            }

            const index = stepMessage(starts, (i) => ticks[i]!.kind === 'person', scrollTop, direction);

            if (index === null) {
                return false;
            }

            jumpTo(index);

            return true;
        };
    });

    useEffect(() => registerMessageStepper(keyOf(chatId), (direction) => stepRef.current(direction)), [keyOf, chatId]);

    // Read through a ref, so the rows keep one callback for their life and their memo holds.
    const opensRef = useRef({ rows, show });

    useLayoutEffect(() => {
        opensRef.current = { rows, show };
    }, [rows, show]);

    /* The whole of what a sub-agent did, in the thread's place. Its row only keeps the beginning. */
    const openConversation = (step: SubagentStep): void => {
        opensRef.current.show(openFromMain(step));
    };

    // Taken out of the hook's object, which is new on every fold, so `openSubagent` and the memo of the rows hold.
    const addSubagent = subagents.add;

    /* The header of a turn a sub-agent woke. It points at the row that agent worked in, or the one it hangs under. */
    const openSubagent = (toolUseId: string): void => {
        const found = findSubagentBranch(opensRef.current.rows, toolUseId);

        if (!found) {
            return;
        }

        addSubagent(found.branch.id);
        showRowAtTop(virtualizer, followRef, found.index);
    };

    const flashedRow = flash !== null && flash.key === keyOf(chatId) && !flash.block ? flash.rowId : null;

    return (
        // A file an answer names is relative to the folder this chat runs in, which is a worktree as
        // often as it is the project itself.
        <FileLinkContext.Provider value={cwd}>
            <div
                ref={frameRef}
                className="relative flex min-h-0 grow flex-col"
                style={readingWidthStyle(readingWidth)}
                data-file-cwd={cwd ?? ''}
                data-file-scope-id={scope.id}
            >
                {searching && chatFind.bar}
                {/* A welcome centers the greeting and the composer as one group. The composer keeps its
                    place in the tree, so the first message does not mount it again. */}
                <div className={clsx('relative flex min-h-0 grow flex-col', welcome && 'justify-center')}>
                    <ThreadReferences scopeId={scopeId} chatId={chatId}>
                        <ContextMenu.Root>
                            <ScrollArea
                                // Only down: wide content such as code and diffs scrolls in its own box, so a thread never moves sideways.
                                axis="y"
                                viewportRef={scrollRef}
                                className={clsx(!welcome && 'grow')}
                                viewportClassName="chat-scroll"
                                coveredBottom={coveredHeight}
                                // The thread keeps its reader in place itself when a page goes in above.
                                style={{ overflowAnchor: 'none' }}
                                onScrollCapture={(e) => {
                                    const el = e.currentTarget;
                                    // Capture the reader's movement before virtualization remeasures rows and shifts the scroll offset.
                                    const previous = scrollGeometry.current;
                                    const layoutChanged = previous.height !== el.scrollHeight || previous.viewport !== el.clientHeight;
                                    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_THRESHOLD_PX;

                                    if (!layoutChanged && el.scrollTop < previous.top) {
                                        followRef.current = false;
                                    } else if (atEnd) {
                                        followRef.current = true;
                                    }

                                    scrollGeometry.current = scrollGeometryOf(el);
                                    setTimelineAtEnd(chatId, followRef.current);
                                    noteReadBack(chatId, previous, scrollGeometry.current);

                                    if (followRef.current) {
                                        anchorRef.current = null;
                                    } else {
                                        const row = virtualizer.getVirtualItemForOffset(el.scrollTop);
                                        anchorRef.current = row === undefined ? null : { id: String(row.key), offset: row.start - el.scrollTop };
                                    }

                                    if (wantsEarlier(el)) {
                                        loadEarlier();
                                    }

                                    followStrip(el);
                                }}
                            >
                                <div ref={contentRef} className="relative flex min-h-full flex-col">
                                    <ContextMenu.Trigger
                                        ref={threadRef}
                                        className={clsx('chat-thread flex flex-col px-4 pt-4', !welcome && 'grow')}
                                        style={
                                            {
                                                paddingLeft,
                                                '--chat-wide-inset': `${2 * (showsScrubber ? STRIP_CLEARANCE_PX : paddingLeft) - paddingLeft}px`
                                            } as CSSProperties
                                        }
                                        inert={overlay ? true : undefined}
                                        onContextMenu={(e) =>
                                            setTarget(readTimelineTarget(e.target as HTMLElement, threadRef.current, withCurrentText(rows, fullItems())))
                                        }
                                    >
                                        {loadingHistory ? (
                                            <div className="flex grow items-center justify-center gap-2 text-sm text-text-muted" role="status">
                                                <Icon icon={LoaderCircle} size={16} className="animate-spin" />
                                                <span>{t('timeline.loading')}</span>
                                            </div>
                                        ) : welcome ? (
                                            <WelcomeGreeting chatId={chatId} />
                                        ) : empty ? (
                                            <EmptyThread chatId={chatId} />
                                        ) : (
                                            <div
                                                className="relative w-full shrink-0"
                                                style={{ height: totalSize, visibility: initialLayout ? 'hidden' : undefined }}
                                            >
                                                <UiReplyNavigationContext.Provider value={uiNavigation}>
                                                    <FindRevealContext.Provider value={chatFind.reveal}>
                                                        {virtualRows.map((virtualRow) => {
                                                            const row = rows[virtualRow.index]!;

                                                            return (
                                                                <ThreadRow
                                                                    key={row.id}
                                                                    row={row}
                                                                    previous={virtualRow.index > 0 ? rows[virtualRow.index - 1]! : null}
                                                                    next={rows[virtualRow.index + 1] ?? null}
                                                                    index={virtualRow.index}
                                                                    top={virtualRow.start}
                                                                    measure={measureElement}
                                                                    chatId={chatId}
                                                                    latestCard={latestCard}
                                                                    flashNonce={flash !== null && flashedRow === row.id ? flash.nonce : null}
                                                                    bookmark={marks.get(row.id) ?? null}
                                                                    toggleGroup={groups.toggle}
                                                                    toggleCall={calls.toggle}
                                                                    toggleTurn={turns.toggle}
                                                                    toggleSubagent={subagents.toggle}
                                                                    openSubagent={openSubagent}
                                                                    openConversation={openConversation}
                                                                />
                                                            );
                                                        })}
                                                    </FindRevealContext.Provider>
                                                </UiReplyNavigationContext.Provider>
                                            </div>
                                        )}
                                    </ContextMenu.Trigger>
                                    <QuoteButton thread={threadRef} frame={contentRef} taker={quoteTakerRef} />
                                    <div ref={spacerRef} className="shrink-0" style={{ height: coveredHeight }} aria-hidden />
                                </div>
                            </ScrollArea>
                            <TimelineMenuPopup target={target} thread={threadRef} chatId={onMainAgent ? chatId : null} column={frame.column} />
                        </ContextMenu.Root>
                    </ThreadReferences>
                    {/*
                     * Over the thread rather than in its scroller, so the thread bounces at its end and the
                     * composer stays put. It lies above a sub-agent's overlay, which leaves the composer's height free for it.
                     */}
                    <div
                        className="z-10 shrink-0"
                        style={
                            welcome
                                ? { position: 'relative' }
                                : fillsFrame
                                  ? { position: 'absolute', inset: 0, overflowY: 'auto' }
                                  : { position: 'absolute', insetInline: 0, bottom: 0 }
                        }
                        onWheel={(e) => {
                            // A sub-agent's conversation scrolls under the composer too, in a scroller of its own.
                            const scroller = overlay ? (overlayRef.current?.querySelector<HTMLElement>('.chat-thread') ?? null) : scrollRef.current;

                            // A wheel over the composer moves the thread it lies over, as it did inside the scroller.
                            // A popup of the composer is portaled elsewhere, but its wheel still bubbles here through React.
                            if (
                                scroller === null ||
                                coveredHeight === 0 ||
                                !e.currentTarget.contains(e.target as Node) ||
                                e.ctrlKey ||
                                scrollsWithin(e.target as Element, e.currentTarget, e.deltaX, e.deltaY)
                            ) {
                                return;
                            }

                            scrollByWheel(scroller, e.deltaMode, e.deltaX, e.deltaY);
                        }}
                    >
                        <div
                            ref={composerRef}
                            style={{ '--composer-max-height': `${composerMaxHeight(frame.height)}px` } as CSSProperties}
                            // The card is translucent so the thread shows through it, but the pb-3 strip under it must stay opaque.
                            className={clsx(
                                composer && 'px-3 pb-3 pt-3 bg-[linear-gradient(to_bottom,transparent_calc(100%-12px),var(--surface)_calc(100%-12px))]'
                            )}
                        >
                            <QuoteTakerContext.Provider value={registerQuoteTaker}>{composer}</QuoteTakerContext.Provider>
                        </div>
                    </div>
                </div>
                {drawsVisuals && <VisualDialogs chatId={chatId} />}
                {loadingEarlier && !overlay && (
                    <div className="pointer-events-none absolute inset-x-0 top-3 z-10 flex justify-center" role="status">
                        <Icon icon={LoaderCircle} size={16} className="animate-spin text-text-faint" />
                        <span className="sr-only">{t('timeline.loadingEarlier')}</span>
                    </div>
                )}
                {showsScrubber && !overlay && (
                    <div className="absolute top-4" style={{ left: STRIP_INSET_PX, width: STRIP_WIDTH_PX, bottom: coveredHeight }}>
                        <ErrorBoundary label={t('timeline.stripFailed')} resetKeys={[ticks.length]}>
                            <Scrubber
                                ticks={ticks}
                                firstInView={inView?.first ?? null}
                                lastInView={inView?.last ?? null}
                                onPick={pick}
                                chat={cardChat}
                                found={found}
                                foundCurrent={foundCurrent}
                            />
                        </ErrorBoundary>
                    </div>
                )}
                {overlay && (
                    <div ref={overlayRef} className="absolute inset-0 z-5 flex flex-col bg-surface">
                        <CoveredBottomContext value={coveredHeight}>{overlay}</CoveredBottomContext>
                    </div>
                )}
            </div>
        </FileLinkContext.Provider>
    );
}
