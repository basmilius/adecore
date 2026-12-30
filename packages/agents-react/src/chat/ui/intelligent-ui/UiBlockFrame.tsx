import type { UiViewNode } from '@adecore/intelligent-ui';
import { Icon, KEY_SHORTCUTS, matchesShortcut, Skeleton, Spinner, Tooltip } from '@adecore/ui';
import { formatMoment } from '@adecore/ui/format';
import clsx from 'clsx';
import { Clock, Info, Lock, TriangleAlert } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatHost } from '../../../host/host';
import { CARD_FRAME } from '../rows/line-look';
import { uiKindTitle } from './block-kind';
import { useBlockLocal } from './block-local';
import { uiBlockLayout, uiUnknownParts } from './block-parts';
import { uiBlockHead, uiReasonText } from './node-text';
import { UiDrawContext, UiHeadContext, type UiDraw, type UiLiveStatus, type UiRenderContext } from './render-context';
import { UiBlockHeadLine, UiHeadTotals, UiKindTitle } from './UiBlockHead';
import { UiLooseParts, UiParts } from './UiParts';
import { useLater } from './use-later';

/* Something the compiler noted about a block: a prop it dropped, or a part it could only draw as text. */
export interface UiBlockFix {
    code: string;
    message: string;
}

interface UiBlockFooterProps {
    live?: UiLiveStatus | null;
    /* The label of the Choice that answered the block, and when, in milliseconds since the epoch, for a block that no longer has that Choice. */
    answered?: { label: string; at: number } | null;
    fixes?: readonly UiBlockFix[];
    /* Why the whole block is drawn as its text, such as that it is too large. */
    shownAsText?: string | null;
}

const NO_FIXES: readonly UiBlockFix[] = [];
const READING_SPINNER_MS = 1000;

/* The parent the nodes of a block stand under, as `UiDraw` gets it. */
export const UI_BLOCK = '$block';

/* The one sign of a live block: that it reads by itself, and when it last did. A reading spins only after a second. */
function LivePart({ live }: { live: UiLiveStatus }) {
    const { t } = useTranslation('agent-chat');
    const slow = useLater(live.state === 'reading', READING_SPINNER_MS);
    const { readAt } = live;
    const source = live.source ?? live.sources[0] ?? '';
    const time = readAt === null ? null : formatMoment(readAt);

    const icon = slow ? (
        <Spinner size={12} />
    ) : live.state === 'failed' ? (
        <Icon icon={TriangleAlert} size={12} className="text-status-needs-you" />
    ) : live.state === 'refused' ? (
        <Icon icon={Lock} size={12} />
    ) : (
        <Icon icon={Clock} size={12} />
    );

    const words =
        live.state === 'failed'
            ? [t('blocks.live.failed', { source }), time === null ? '' : t('blocks.live.kept', { time })].filter((part) => part !== '').join(' ')
            : live.state === 'refused'
              ? t('blocks.live.refused', { source })
              : time === null
                ? t('blocks.live.notRead')
                : live.sources.length > 0
                  ? t('blocks.live.readFrom', { time, sources: live.sources.join(', ') })
                  : t('blocks.live.read', { time });

    // The line of a fresh reading names its sources itself.
    const hint =
        live.sources.length > 0 && (live.state === 'failed' || live.state === 'refused' || time === null)
            ? t('blocks.live.sources', { sources: live.sources.join(', ') })
            : null;

    const body = (
        <span tabIndex={hint === null ? undefined : 0} className="flex items-center gap-2 tabular-nums">
            {icon}
            {readAt === null ? <span>{words}</span> : <time dateTime={new Date(readAt).toISOString()}>{words}</time>}
        </span>
    );

    return hint === null ? body : <Tooltip label={hint}>{body}</Tooltip>;
}

/* The last line of a block, only when it has something to say: live, answered, noted or drawn as text, in that order. */
function UiBlockFooter({
    live = null,
    answered = null,
    fixes = NO_FIXES,
    shownAsText = null,
    unknown,
    className
}: UiBlockFooterProps & { unknown: readonly string[]; className: string }) {
    const { t } = useTranslation('agent-chat');
    const [fixesOpen, setFixesOpen] = useState(false);
    const listId = useId();
    const notes = [...unknown.map((component) => t('blocks.unknownComponent', { component })), ...fixes];

    if (live === null && answered === null && notes.length === 0 && shownAsText === null) {
        return null;
    }

    // On its own line rather than in a tooltip, since the value above stays dimmed until it no longer holds.
    const reason = live !== null && (live.state === 'failed' || live.state === 'refused') ? uiReasonText(t, live.code, live.reason) : undefined;

    return (
        <div className={clsx('flex flex-col gap-1.5 text-2xs text-text-muted', className)}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {live !== null && <LivePart live={live} />}
                {answered !== null && (
                    <span className="flex items-center gap-1.5">
                        <span>{t('blocks.answered', { label: answered.label })}</span>
                        <time dateTime={new Date(answered.at).toISOString()} className="tabular-nums">
                            {formatMoment(answered.at)}
                        </time>
                    </span>
                )}
                {notes.length > 0 && (
                    <button
                        type="button"
                        aria-expanded={fixesOpen}
                        aria-controls={listId}
                        className="flex items-center gap-2 rounded-sm hover:text-text"
                        onClick={() => setFixesOpen(!fixesOpen)}
                    >
                        <Icon icon={Info} size={12} />
                        {unknown.length > 0 ? t('blocks.partsAsText', { count: unknown.length }) : t('blocks.notes', { count: fixes.length })}
                    </button>
                )}
                {shownAsText !== null && (
                    <span className="flex items-center gap-1.5">
                        <span>{t('blocks.shownAsText')}</span>
                        <span aria-hidden>·</span>
                        <span>{shownAsText}</span>
                    </span>
                )}
            </div>
            {reason !== undefined && reason !== '' && <p data-ui-live-reason>{reason}</p>}
            {notes.length > 0 && (
                <ul id={listId} hidden={!fixesOpen} className="flex flex-col gap-0.5">
                    {notes.map((note, index) => (
                        <li key={index} className="flex gap-2">
                            {typeof note === 'string' ? (
                                note
                            ) : (
                                <>
                                    <span className="shrink-0 font-mono">{note.code}</span>
                                    <span className="min-w-0">{note.message}</span>
                                </>
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}

export interface UiBlockFrameProps extends UiBlockFooterProps {
    /* The evaluated top-level nodes. The frame lays them out: a Summary heads the card, and the rest are its parts. */
    nodes: readonly UiViewNode[];
    phase: 'streaming' | 'final';
    /* Draws some nodes under a parent, `$block` for the nodes of the block itself. */
    draw: UiDraw;
    /* What the renderers get too. Without it a fold is not remembered and an open Diff has no change to show. */
    context?: UiRenderContext;
    /* The block stands in a card of the host's, which has the title and folds it: no border, no name and no fold here. */
    bare?: boolean;
    /* Stands in place of the nodes: the Markdown of a block that is shown as text. */
    children?: ReactNode;
    className?: string;
}

const RELEASE_MS = 200;

/*
 * The tallest the card has been, while `active`: a streaming block grows and never shrinks until its
 * last compile. Then the card eases down to its own height, or drops there for a person who asked
 * for less motion.
 */
function useRisingFloor(active: boolean): [RefObject<HTMLDivElement | null>, number] {
    const ref = useRef<HTMLDivElement>(null);
    const held = useRef(0);
    const [floor, setFloor] = useState(0);

    useLayoutEffect(() => {
        const element = ref.current;

        if (element === null) {
            return;
        }

        if (active) {
            const observer = new ResizeObserver(() => {
                const height = Math.ceil(element.getBoundingClientRect().height);
                held.current = Math.max(held.current, height);
                setFloor(held.current);
            });

            observer.observe(element);

            return () => {
                observer.disconnect();
                setFloor(0);
            };
        }

        // The final render already let go of the floor, so the card measures its own height here.
        const from = held.current;
        const to = element.getBoundingClientRect().height;
        held.current = 0;
        const reduced = element.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches === true;

        if (from - to < 1 || reduced) {
            return;
        }

        const release = element.animate([{ minHeight: `${from}px` }, { minHeight: `${to}px` }], { duration: RELEASE_MS, easing: 'ease-out' });

        return () => release.cancel();
    }, [active]);

    return [ref, floor];
}

/* Holds the place of what is still being written under a head. */
function PartsSkeleton() {
    return (
        <div className="flex flex-col gap-2.5 px-4 py-4">
            <Skeleton className="w-3/5" />
            <Skeleton className="w-4/5" />
            <Skeleton className="w-2/5" />
        </div>
    );
}

/* Whether the card is folded, kept as long as the page lasts where the block says who it is. */
function useFold(context: UiRenderContext | undefined): [boolean, (folded: boolean) => void] {
    const id = useId();

    return useBlockLocal(context ?? { scopeId: '', chatId: '', itemId: '', blockId: id }, '$fold', () => false);
}

/*
 * One block as a card: its Summary is the head, a hairline divides the parts and the choices are its foot. Words,
 * links and pictures alone stand in the reply without a card. The group is named by its head and busy while it
 * streams, but never live: reading out every compile would be noise. Until the first node a skeleton stands in.
 */
export function UiBlockFrame({ nodes, phase, draw, context, bare = false, children, className, ...footer }: UiBlockFrameProps) {
    const { t } = useTranslation('agent-chat');
    const host = useChatHost();
    const streaming = phase === 'streaming';
    const layout = uiBlockLayout(nodes, context);
    const [ref, floor] = useRisingFloor(streaming);
    const [folded, setFolded] = useFold(context);
    const bodyId = useId();
    const whole = children !== undefined && children !== null;
    const { summary, main } = layout;
    const headed = !whole && (summary !== null || (layout.named && !bare));
    const loose = !whole && !bare && layout.loose;
    const summaryName = uiBlockHead(nodes)?.label ?? '';
    const name = summary !== null && summaryName !== '' ? summaryName : layout.named ? uiKindTitle(t, main!) : t('blocks.label');
    const unknown = whole ? [] : uiUnknownParts(nodes).map((node) => node.type);
    const badged = summary !== null && typeof summary.props.badge === 'string' && summary.props.badge !== '';
    // A badge already says where the block stands, so the totals keep to a head without one.
    const totalled = headed && main !== null && !badged;
    const head = { summaryId: summary?.id ?? null, mainId: totalled ? main.id : null, bare };

    // Only while the focus is inside the block, so the composer keeps the same keys for sending.
    const pickPrimary = (event: KeyboardEvent<HTMLDivElement>): void => {
        if (!matchesShortcut(KEY_SHORTCUTS.modEnter, event, host.isApplePlatform())) {
            return;
        }

        // A choice in a folded card or a closed tab is out of sight, so the key may not send it.
        const primary = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-ui-primary-choice]')].find(
            (choice) => choice.closest('[hidden]') === null
        );

        if (primary !== undefined) {
            event.preventDefault();
            primary.click();
        }
    };

    const waiting = streaming && !whole && layout.parts.length === 0;
    const below = layout.parts.length > 0 || waiting;

    return (
        <UiHeadContext value={head}>
            <UiDrawContext value={draw}>
                <div
                    ref={ref}
                    role="group"
                    aria-label={name}
                    aria-busy={streaming || undefined}
                    className={clsx(
                        'group/ui flex flex-col',
                        loose ? 'gap-3 text-sm text-text' : 'text-xs',
                        // The head of the host's card already leaves room under its title.
                        bare ? '-mt-2 text-text' : !loose && CARD_FRAME,
                        className
                    )}
                    style={streaming && floor > 0 && !folded ? { minHeight: floor } : undefined}
                    onKeyDown={pickPrimary}
                >
                    {headed && (
                        <UiBlockHeadLine
                            title={name}
                            open={!folded}
                            onToggle={below && !bare ? () => setFolded(!folded) : undefined}
                            controls={bodyId}
                            busy={streaming}
                            totals={totalled ? <UiHeadTotals node={main} context={context} /> : null}
                        >
                            {summary !== null ? draw([summary], UI_BLOCK) : <UiKindTitle node={main!} context={context} />}
                        </UiBlockHeadLine>
                    )}
                    {loose ? (
                        <UiLooseParts parts={layout.parts} parent={UI_BLOCK} framed={CARD_FRAME} />
                    ) : (
                        <div id={bodyId} hidden={headed && folded && !bare} className={clsx(headed && below && 'border-t border-border-soft')}>
                            {whole ? (
                                <div className="px-4 py-3">{children}</div>
                            ) : waiting ? (
                                <PartsSkeleton />
                            ) : (
                                <UiParts parts={layout.parts} parent={UI_BLOCK} joined={bare} />
                            )}
                        </div>
                    )}
                    <UiBlockFooter {...footer} unknown={unknown} className={loose ? '' : 'border-t border-border-soft px-4 py-2'} />
                </div>
            </UiDrawContext>
        </UiHeadContext>
    );
}
