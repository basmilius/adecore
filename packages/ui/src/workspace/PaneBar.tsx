import clsx from 'clsx';
import { MoreHorizontal } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type DragEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { CloseButton } from '../CloseButton.tsx';
import * as ContextMenu from '../context-menu/index.parts.ts';
import { IconButton } from '../IconButton.tsx';
import * as Popover from '../popover/index.parts.ts';
import { Separator } from '../Separator.tsx';
import type { Shortcut } from '../shortcut.ts';
import { hasNode } from './has-node.ts';

/* What the bar holds that is not the bar: a press on one of these is not the start of a drag. */
const CONTROLS = 'input, textarea, select, button, a, [contenteditable=""], [contenteditable="true"], [role="button"]';

/* Without this margin, a bar right at the fold point would fold and unfold on every pixel of a splitter drag. */
const UNFOLD_MARGIN = 24;

/* How long a bar has to stand still before it unfolds within that margin, or because what it holds got narrower.
   Also how long controls that portal into the actions get to arrive, before an empty slot counts as empty. */
const REST_MS = 200;

/* Two controls and an overflow menu stand at the end of a strip of tabs; more get a bar of their own under it. */
const CONTROLS_BESIDE_TABS = 3;

/* What the bar adds around a part beside the tabs: a gap, the separator before the close button and its gap. */
const AROUND_PART = 17;

/* The controls a person can reach, not counting one inside another, such as the button of a field, nor the
   button the bar folds its actions into, which goes once they stand beside the tabs. */
function countControls(element: HTMLElement): number {
    return Array.from(element.querySelectorAll(CONTROLS)).filter((control) => {
        if (control.hasAttribute('data-pane-fold')) {
            return false;
        }

        const outer = control.parentElement?.closest(CONTROLS);

        return outer === null || outer === undefined || !element.contains(outer);
    }).length;
}

/* The width an element takes when nothing stretches or squeezes it. */
function naturalWidth(element: HTMLElement): number {
    const { flex, width } = element.style;

    element.style.flex = 'none';
    element.style.width = 'max-content';

    const natural = element.offsetWidth;

    element.style.flex = flex;
    element.style.width = width;

    return natural;
}

/* The pixels a bar has left with the part beside its tabs and the tabs at their narrowest, below zero when it does not fit. */
function roomBesideTabs(bar: HTMLElement, part: HTMLElement): number {
    const title = bar.querySelector<HTMLElement>(':scope > [data-pane-title]');
    const spacer = bar.querySelector<HTMLElement>(':scope > [data-pane-fold]');
    const narrowest = title === null ? 0 : parseFloat(getComputedStyle(title).minWidth) || 0;
    const need = bar.scrollWidth - (title?.offsetWidth ?? 0) - (spacer?.offsetWidth ?? 0) + narrowest;

    if (bar.contains(part)) {
        return bar.clientWidth - need;
    }

    // A folded part holds the overflow button in place of the actions, and a hidden copy of them.
    const copy = part.querySelector<HTMLElement>(':scope > [data-pane-fold][aria-hidden] > span');
    const button = part.querySelector<HTMLElement>(':scope > button[data-pane-fold]');
    const unfolded = copy === null ? 0 : naturalWidth(copy) - (button?.offsetWidth ?? 0);

    return bar.clientWidth - need - naturalWidth(part) - unfolded - AROUND_PART;
}

/*
 * Whether what a pane with tabs brings goes beside its tabs: at most three controls, in a bar with room for
 * them. Measured again whenever the part or the bar changes, as when the tab in front portals other controls
 * in, wherever the part stands at the time.
 */
function useBesideTabs(
    bar: RefObject<HTMLElement | null>,
    part: RefObject<HTMLElement | null>,
    enabled: boolean,
    container: HTMLElement | null,
    hasMenu: boolean,
    menuOpen: boolean
): boolean {
    const [beside, setBeside] = useState(true);
    const counted = useRef<HTMLElement | null>(null);
    const wasOpen = useRef(false);
    /* What the part last went beside the tabs for. When it comes back, trying the same once more changes nothing. */
    const tried = useRef<string | null>(null);

    useLayoutEffect(() => {
        const element = part.current;
        const header = bar.current;
        const moved = counted.current !== null && counted.current !== element;
        const closed = wasOpen.current && !menuOpen;

        counted.current = element;
        wasOpen.current = menuOpen;

        // The open popover holds the actions, so what is left in the part says nothing about how many there are.
        if (!enabled || menuOpen || element === null || header === null || typeof MutationObserver === 'undefined') {
            return;
        }

        let rest: ReturnType<typeof setTimeout> | undefined;

        const measure = (rested: boolean): void => {
            clearTimeout(rest);

            if (countControls(element) > CONTROLS_BESIDE_TABS) {
                tried.current = null;
                setBeside(false);

                return;
            }

            // A hidden bar has no width, which says nothing about the room it has once it shows.
            const room = header.clientWidth === 0 ? Infinity : roomBesideTabs(header, element);

            if (beside) {
                if (room < -1) {
                    setBeside(false);
                } else {
                    tried.current = null;
                }

                return;
            }

            const attempt = `${header.clientWidth} ${room}`;

            if (room < 0 || tried.current === attempt) {
                return;
            }

            if (rested || room >= UNFOLD_MARGIN) {
                tried.current = attempt;
                setBeside(true);
            } else {
                rest = setTimeout(() => measure(true), REST_MS);
            }
        };

        const observer = new MutationObserver(() => measure(false));

        observer.observe(element, { childList: true, subtree: true });

        const sizes = (): string => `${header.clientWidth} ${element.offsetWidth}`;
        let measured = sizes();

        // It reports once as soon as it observes, when controls that portal in may not have arrived.
        const resizes =
            typeof ResizeObserver === 'undefined'
                ? null
                : new ResizeObserver(() => {
                      const next = sizes();

                      if (next !== measured) {
                          measured = next;
                          measure(false);
                      }
                  });

        resizes?.observe(header);
        resizes?.observe(element);

        /* A part that just moved holds what it was counted with, except controls that portal into a slot of
           it: those arrive a render later, and counting the empty slot would send the part back forever.
           The slot is empty as well when the popover just closed, but the actions may have changed in it,
           so that count only waits. So does the check that a part really fits where it went, beside the tabs. */
        if (closed || (moved && beside)) {
            rest = setTimeout(() => measure(true), REST_MS);
        } else if (!moved) {
            measure(false);
        }

        return () => {
            clearTimeout(rest);
            observer.disconnect();
            resizes?.disconnect();
        };
        // Again on every move: the part is a new element in its new place.
    }, [bar, part, enabled, beside, container, hasMenu, menuOpen]);

    return beside;
}

/* The bar at the moment its actions no longer fit, in pixels. */
interface Fold {
    /* The width of the bar. */
    width: number;
    /* The width that would have held everything. */
    need: number;
    /* The part of `need` the actions took at their narrowest. */
    actions: number;
    /* The part the accessory, what trails and the close button took. */
    others: number;
}

/* What stands beside the actions and never gives way: everything in their row but the title and what folds. */
function othersIn(row: Element | null | undefined): HTMLElement[] {
    return Array.from(row?.children ?? []).filter(
        (child): child is HTMLElement => child instanceof HTMLElement && !child.matches('[data-pane-title], [data-pane-fold]')
    );
}

function totalWidth(elements: readonly HTMLElement[]): number {
    return elements.reduce((total, element) => total + element.offsetWidth, 0);
}

/*
 * Whether the actions are folded into the overflow menu: only once the title has shrunk to its glyph and
 * the actions still do not fit. A folded bar fits by definition, so it goes by the width that would hold
 * everything, corrected by the hidden copy of the actions and by what stands beside them. Going by the
 * width it folded at would keep a bar folded for good after an action was wide for a moment.
 */
function useFolded(
    bar: RefObject<HTMLElement | null>,
    actions: RefObject<HTMLElement | null>,
    copy: RefObject<HTMLElement | null>,
    enabled: boolean,
    container: HTMLElement | null,
    hasMenu: boolean,
    menuOpen: boolean
): boolean {
    const [fold, setFold] = useState<Fold | null>(null);
    /* The width of the folded actions when they were last in the bar: the open popover takes them out. */
    const copied = useRef(0);
    /* What the bar last unfolded for. When it folds again right after, trying the same once more changes nothing. */
    const tried = useRef<string | null>(null);

    useEffect(() => {
        const element = bar.current;

        if (!enabled || element === null || typeof ResizeObserver === 'undefined') {
            return;
        }

        const part = fold === null ? actions.current : copy.current;
        // Not by way of the copy, which is gone while the popover is open.
        const row = element.querySelector('[data-pane-fold]')?.parentElement;
        const observed = new Set<Element>();
        let rest: ReturnType<typeof setTimeout> | undefined;

        const measure = (rested: boolean): void => {
            const width = element.clientWidth;
            const others = othersIn(row);

            clearTimeout(rest);

            for (const other of others) {
                if (!observed.has(other)) {
                    observed.add(other);
                    observer.observe(other);
                }
            }

            if (fold === null) {
                if (element.scrollWidth > width + 1) {
                    copied.current = part?.offsetWidth ?? 0;
                    setFold({ width, need: element.scrollWidth, actions: copied.current, others: totalWidth(others) });
                } else {
                    rest = setTimeout(() => {
                        tried.current = null;
                    }, REST_MS);
                }

                return;
            }

            // Controls that portal into the copy arrive a render after it, so an empty copy counts only once it stays empty.
            if (part?.offsetWidth === 0 && copied.current > 0) {
                rest = setTimeout(() => {
                    copied.current = 0;
                    measure(true);
                }, REST_MS);

                return;
            }

            copied.current = part?.offsetWidth ?? copied.current;

            const grown = row ? totalWidth(others) - fold.others : 0;
            // The open popover holds the actions, so nobody knows whether they still fit the room the others give up.
            const need = fold.need + copied.current - fold.actions + (menuOpen ? Math.max(grown, 0) : grown);

            if (width >= need + UNFOLD_MARGIN && width > fold.width + UNFOLD_MARGIN) {
                setFold(null);
            } else if (width >= need) {
                const attempt = `${width} ${need}`;
                const unfold = (): void => {
                    if (tried.current !== attempt) {
                        tried.current = attempt;
                        setFold(null);
                    }
                };

                if (rested) {
                    unfold();
                } else {
                    rest = setTimeout(unfold, REST_MS);
                }
            }
        };

        const observer = new ResizeObserver(() => measure(false));

        observer.observe(element);

        // The actions change size on their own as well, as when a terminal's agent adds its mode.
        if (part) {
            observer.observe(part);
        }

        const mutations = row && typeof MutationObserver !== 'undefined' ? new MutationObserver(() => measure(false)) : null;

        mutations?.observe(row!, { childList: true });
        measure(false);

        return () => {
            clearTimeout(rest);
            observer.disconnect();
            mutations?.disconnect();
        };
        // Again on every fold and every move: the actions are a new element each time they come back, and the bar one in each place.
    }, [bar, actions, copy, enabled, fold, container, hasMenu, menuOpen]);

    // A pane that brings no actions has nothing to fold, whatever the bar measured before it changed.
    return enabled && fold !== null;
}

export interface PaneBarProps extends Omit<ComponentProps<'header'>, 'title' | 'children' | 'onDragStart' | 'onDragEnd'> {
    /** What the pane is: a glyph and a name, or a `TabStrip` when `tabs` is set. */
    title: ReactNode;

    /**
     * The title is a strip of tabs, which takes the bar's room and keeps the bar whatever tab is in front.
     * `accessory`, the actions and `trailing` stand at the end of the strip while they hold at most three
     * controls (two and an overflow menu) and fit there, and in a bar of their own under it otherwise.
     */
    tabs?: boolean;

    /** The pane's own controls. They fold into a "More actions" popover once the title has given way and they still do not fit. */
    actions?: ReactNode;

    /** A separator between the title and the actions of a pane without tabs. */
    separated?: boolean;

    /** Between the title and the actions, such as a mark that lives on the line over the body. */
    accessory?: ReactNode;

    /** After the actions, such as a sign that the pane fills the view. */
    trailing?: ReactNode;

    focused?: boolean;

    onClose?(): void;
    closeLabel?: string;
    closeShortcut?: Shortcut | string;
    moreActionsLabel?: string;

    /** The items of the bar's context menu. Leave it out for a bar without one. */
    menu?: ReactNode;

    /** With `onDragStart`, the bar is a handle that drags the pane; a press on a control in it never starts one. */
    onDragStart?(event: DragEvent<HTMLElement>): void;

    onDragEnd?(event: DragEvent<HTMLElement>): void;

    /**
     * An element to draw the bar in instead of over the pane, such as the slot of a `WorkspaceTopRow`. The bar
     * stays the pane's in the tree, so its events still reach the pane's handlers. A separator leads it there.
     */
    container?: HTMLElement | null;
}

/**
 * The bar over a pane: its title or its tabs, its actions and its close button. Drawn in a `container` it
 * takes that element's height and background, and only its title answers the pointer, so a window can be
 * dragged by the rest.
 */
export function PaneBar({
    title,
    tabs = false,
    actions,
    separated = false,
    accessory,
    trailing,
    focused = false,
    onClose,
    closeLabel,
    closeShortcut,
    moreActionsLabel,
    menu,
    onDragStart,
    onDragEnd,
    container = null,
    className,
    ...props
}: PaneBarProps) {
    const { t } = useTranslation('ui');
    /* Whether the pointer came down on the bar itself. A drag starts on the nearest draggable ancestor, so
       `draggable` on a child does not hold it back: the attribute itself has to go while the pointer is in a
       control, or selecting text in an address field would drag the pane away instead. */
    const [grabbable, setGrabbable] = useState(true);
    const [menuOpen, setMenuOpen] = useState(false);
    const bar = useRef<HTMLElement>(null);
    const actionsBar = useRef<HTMLDivElement>(null);
    const actionsRef = useRef<HTMLSpanElement>(null);
    const copyRef = useRef<HTMLSpanElement>(null);
    const partRef = useRef<HTMLSpanElement>(null);
    const hasActions = hasNode(actions);
    const hasPart = hasActions || hasNode(accessory) || hasNode(trailing);
    const hasMenu = menu !== undefined;
    const beside = useBesideTabs(bar, partRef, tabs && hasPart, container, hasMenu, menuOpen);
    // Beside the tabs nothing folds: what does not fit there has a bar of its own.
    const folded = useFolded(tabs ? actionsBar : bar, actionsRef, copyRef, hasActions && !(tabs && beside), container, hasMenu, menuOpen);
    const inContainer = container !== null;
    const draggable = onDragStart !== undefined;

    // An unfolded bar takes the popover away without closing it, and the next fold would open it again.
    if (!folded && menuOpen) {
        setMenuOpen(false);
    }

    const actionsPart = hasActions && (
        <>
            {!folded && (
                <>
                    {!tabs && separated && (
                        <span data-pane-fold="" className="contents">
                            <Separator />
                        </span>
                    )}
                    {/* The controls keep their minimum width so overflow can trigger folding. */}
                    <span ref={actionsRef} data-pane-fold="" className="flex min-w-min grow items-center">
                        {actions}
                    </span>
                </>
            )}
            {folded && (
                <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
                    <IconButton
                        icon={MoreHorizontal}
                        size="sm"
                        label={moreActionsLabel ?? t('workspace.moreActions')}
                        className="cursor-default"
                        data-pane-fold=""
                        render={<Popover.Trigger />}
                    />
                    {/* A popover keeps the keys of controls such as an address field. */}
                    <Popover.Popup sideOffset={6} align="end" className="flex min-w-72 items-center gap-2 p-2 text-xs">
                        {actions}
                    </Popover.Popup>
                </Popover.Root>
            )}
            {/* Still mounted while folded, so what portals into the actions keeps its place to go. Laid out as
                narrow as it gets, unseen and without room of its own, to tell when it fits again. */}
            {folded && !menuOpen && (
                <span data-pane-fold="" aria-hidden="true" className="pointer-events-none invisible absolute size-0 overflow-hidden">
                    <span ref={copyRef} className="flex w-min items-center">
                        {actions}
                    </span>
                </span>
            )}
        </>
    );

    const part = tabs && hasPart && (
        <span
            ref={partRef}
            data-pane-part=""
            className={clsx(
                'flex items-center gap-2 empty:hidden',
                beside ? 'shrink-0' : 'min-w-0 grow',
                // Without actions that grow, nothing else would push the rest to the end.
                !beside && (folded || !hasActions) && 'justify-end'
            )}
        >
            {accessory}
            {actionsPart}
            {trailing}
        </span>
    );

    const header = (
        <header
            {...props}
            ref={bar}
            data-pane-bar=""
            data-placement={inContainer ? 'container' : undefined}
            draggable={draggable && grabbable}
            className={clsx(
                'ade-pane-bar flex items-center gap-2 overflow-hidden text-xs',
                draggable && 'cursor-grab active:cursor-grabbing',
                inContainer
                    ? 'h-full min-w-0 grow text-text'
                    : clsx(
                          'h-10 shrink-0 border-b border-border pr-1.5',
                          !tabs && 'pl-2',
                          focused ? 'bg-surface text-text' : 'bg-surface-idle text-text-muted'
                      ),
                className
            )}
            onPointerDown={(event) => {
                setGrabbable(!(event.target as HTMLElement | null)?.closest(CONTROLS));
                props.onPointerDown?.(event);
            }}
            onPointerUp={(event) => {
                setGrabbable(true);
                props.onPointerUp?.(event);
            }}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
        >
            {/* The title gives way first, down to its glyph. With tabs, the strip takes its place. */}
            <span
                data-pane-title=""
                className={clsx(
                    'ade-pane-title flex items-center gap-2',
                    tabs ? 'min-w-24 self-stretch' : 'min-w-5',
                    /* In a container the first text stands as far after the separator as the text before it
                       stands before it: 16 pixels, of which the gap brings 8 and a tab 12 of its own. */
                    inContainer ? (tabs ? '-ml-1' : 'pl-2') : !tabs && 'pl-1',
                    // The separator after the title stands as far from it as the one before it does.
                    inContainer && !tabs && separated && hasActions && !folded && 'pr-2',
                    // A weight rather than `shrink`, since controls whose labels truncate shrink as well.
                    !inContainer && (tabs || folded || !hasActions) ? 'grow' : 'shrink-100'
                )}
            >
                {title}
            </span>
            {!tabs && (
                <>
                    {accessory}
                    {actionsPart}
                </>
            )}
            {/* The room the title leaves in a container, which the window drags by. */}
            {inContainer && (tabs || folded || !hasActions) && <span data-pane-fold="" aria-hidden="true" className="grow self-stretch" />}
            {!tabs && trailing}
            {beside && part}
            {/* Sets the close button of the pane apart from what the tab in front brings; gone with a part that draws nothing. */}
            {beside && part && onClose && <Separator className="[[data-pane-part]:empty+&]:hidden" />}
            {onClose && (
                <CloseButton label={closeLabel ?? t('workspace.closePane')} kbd={closeShortcut} size="sm" className="cursor-default" onClick={onClose} />
            )}
        </header>
    );

    const placed =
        menu === undefined ? (
            header
        ) : (
            <ContextMenu.Root>
                <ContextMenu.Trigger render={header} />
                <ContextMenu.Popup>{menu}</ContextMenu.Popup>
            </ContextMenu.Root>
        );

    return (
        <>
            {inContainer
                ? createPortal(
                      <>
                          <Separator />
                          {placed}
                      </>,
                      container
                  )
                : placed}
            {part && !beside && (
                <div
                    ref={actionsBar}
                    data-pane-actions=""
                    className={clsx(
                        'flex h-10 shrink-0 items-center overflow-hidden border-b border-border px-2 text-xs',
                        focused ? 'bg-surface text-text' : 'bg-surface-idle text-text-muted'
                    )}
                >
                    {part}
                </div>
            )}
        </>
    );
}
