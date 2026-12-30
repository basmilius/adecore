import clsx from 'clsx';
import { MoreHorizontal } from 'lucide-react';
import {
    Fragment,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
    useSyncExternalStore,
    type ComponentProps,
    type DragEvent,
    type MouseEvent,
    type ReactNode,
    type RefObject
} from 'react';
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

/* How long a bar has to stand still before it unfolds within that margin, or because what it holds got narrower. */
const REST_MS = 200;

/* How long the bar waits for the controls of actions it mounted again. Nothing tells it that they will not come. */
const RETURN_MS = 2000;

/* Two controls and an overflow menu stand at the end of a strip of tabs; more get a bar of their own under it. */
const CONTROLS_BESIDE_TABS = 3;

/* What the tabs keep before the controls beside them go to a bar of their own, in pixels. */
const TABS_WIDTH = 96;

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

/* Whether an element shows anything, unlike a slot whose controls have yet to arrive. */
function hasContent(element: HTMLElement): boolean {
    return element.querySelector(`${CONTROLS}, svg, img`) !== null || element.textContent.trim() !== '';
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

/*
 * Whether a bar has room for a part beside its tabs. It reads only what is the same wherever the part stands,
 * so moving the part never changes the answer.
 */
function fitsBesideTabs(bar: HTMLElement, part: HTMLElement): boolean {
    const copy = part.querySelector<HTMLElement>(':scope > [data-pane-fold][aria-hidden] > span');
    const overflow = part.querySelector<HTMLElement>(':scope > button[data-pane-fold]');
    // A folded part holds the overflow button in place of its actions.
    const width = naturalWidth(part) + (copy === null ? 0 : naturalWidth(copy) - (overflow?.offsetWidth ?? 0));

    // A hidden bar has no width, which says nothing about the room it has once it shows.
    if (width === 0 || bar.clientWidth === 0) {
        return true;
    }

    const style = getComputedStyle(bar);
    const gap = parseFloat(style.columnGap) || 0;
    const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
    const close = bar.querySelector<HTMLElement>(':scope > button');
    const spacer = bar.querySelector(':scope > [data-pane-fold]');
    // The close button comes with a separator of one pixel.
    const others = (close === null ? 0 : close.offsetWidth + 1 + 2 * gap) + (spacer === null ? 0 : gap);

    return padding + TABS_WIDTH + gap + width + others <= bar.clientWidth;
}

/*
 * Whether what a pane with tabs brings goes beside its tabs: at most three controls, in a bar with room for
 * them. Measured again whenever the part, a control in it or the bar changes.
 */
function useBesideTabs(
    bar: RefObject<HTMLElement | null>,
    part: RefObject<HTMLElement | null>,
    actions: RefObject<HTMLElement | null>,
    enabled: boolean,
    container: HTMLElement | null,
    hasMenu: boolean,
    menuOpen: boolean,
    awaited: boolean
): boolean {
    const [beside, setBeside] = useState(true);

    useLayoutEffect(() => {
        const element = part.current;
        const header = bar.current;

        // The open popover holds the actions, so what is left in the part says nothing about how many there are.
        if (!enabled || menuOpen || element === null || header === null || typeof MutationObserver === 'undefined') {
            return;
        }

        const measure = (): void => {
            // An empty slot would send the part up, and take the overflow button away with the focus on it.
            if (awaited && actions.current !== null && !hasContent(actions.current)) {
                return;
            }

            setBeside(countControls(element) <= CONTROLS_BESIDE_TABS && fitsBesideTabs(header, element));
        };

        const resizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);

        const watch = (): void => {
            resizes?.disconnect();

            // The part stretches in a bar of its own, so a control in it that changes size does not show in the part.
            for (const target of [header, element, ...element.querySelectorAll(CONTROLS)]) {
                resizes?.observe(target);
            }

            measure();
        };

        const mutations = new MutationObserver(watch);

        mutations.observe(element, { childList: true, characterData: true, subtree: true });
        // The close button comes and goes without a change of width.
        mutations.observe(header, { childList: true });
        watch();

        return () => {
            mutations.disconnect();
            resizes?.disconnect();
        };
        // Again when the bar is a new element: in another container, or with a context menu around it.
    }, [bar, part, actions, enabled, container, hasMenu, menuOpen, awaited]);

    return beside;
}

const subscribeNever = (): (() => void) => () => undefined;

/* Moves an element and leaves the focus in it where it was, which `append` drops. */
function moveInto(target: Element & { moveBefore?(node: Node, child: Node | null): void }, element: HTMLElement): void {
    if (target.moveBefore !== undefined && target.isConnected && element.isConnected) {
        target.moveBefore(element, null);

        return;
    }

    const focused = element.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const field = focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement ? focused : null;
    const { selectionStart = null, selectionEnd = null, selectionDirection = null } = field ?? {};

    target.append(element);
    focused?.focus({ preventScroll: true });

    // Null in a field without a text selection, such as a checkbox, which refuses one.
    if (selectionStart !== null) {
        field?.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
    }
}

/*
 * An element that holds the part of a pane with tabs and moves between its two places, so what is in it stays
 * mounted: a slot that mounts again is empty until its controls arrive, which measures as another width. CSS
 * alone cannot move the part, since a bar in a container is not in the pane. Null on a server.
 */
function useMovingHost(): HTMLElement | null {
    const inPage = useSyncExternalStore(
        subscribeNever,
        () => true,
        () => false
    );
    const [host] = useState(() => {
        if (typeof document === 'undefined') {
            return null;
        }

        const element = document.createElement('span');

        element.style.display = 'contents';

        return element;
    });

    return inPage ? host : null;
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
    menuOpen: boolean,
    awaited: boolean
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

        const measure = (): void => {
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

            if (awaited && part !== null && !hasContent(part)) {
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

                rest = setTimeout(() => {
                    if (tried.current !== attempt) {
                        tried.current = attempt;
                        setFold(null);
                    }
                }, REST_MS);
            }
        };

        const observer = new ResizeObserver(measure);

        observer.observe(element);

        // The actions change size on their own as well, as when a terminal's agent adds its mode.
        if (part) {
            observer.observe(part);
        }

        const mutations = row && typeof MutationObserver !== 'undefined' ? new MutationObserver(measure) : null;

        mutations?.observe(row!, { childList: true });
        measure();

        return () => {
            clearTimeout(rest);
            observer.disconnect();
            mutations?.disconnect();
        };
        // Again on every fold and every move: the actions are a new element each time they come back, and the bar one in each place.
    }, [bar, actions, copy, enabled, fold, container, hasMenu, menuOpen, awaited]);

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
    /* Whether the actions were mounted again and controls that portal into them may still be on their way. */
    const [awaited, setAwaited] = useState(false);
    /* Mounts the actions again when it counts up. */
    const [round, setRound] = useState(0);
    const refocus = useRef(false);
    /* Still true after the overflow button went away with the focus on it, since React reports no blur for that. */
    const moreFocused = useRef(false);
    const moreRef = useRef<HTMLButtonElement>(null);
    const popupRef = useRef<HTMLDivElement>(null);
    const placeRef = useRef<HTMLSpanElement>(null);
    const bar = useRef<HTMLElement>(null);
    const actionsBar = useRef<HTMLDivElement>(null);
    const actionsRef = useRef<HTMLSpanElement>(null);
    const copyRef = useRef<HTMLSpanElement>(null);
    const partRef = useRef<HTMLSpanElement>(null);
    const hasActions = hasNode(actions);
    const hasPart = hasActions || hasNode(accessory) || hasNode(trailing);
    const hasMenu = menu !== undefined;
    const host = useMovingHost();
    const beside = useBesideTabs(bar, partRef, actionsRef, tabs && hasPart, container, hasMenu, menuOpen, awaited);
    // Beside the tabs nothing folds: what does not fit there has a bar of its own.
    const folded = useFolded(tabs ? actionsBar : bar, actionsRef, copyRef, hasActions && !(tabs && beside), container, hasMenu, menuOpen, awaited);
    const inContainer = container !== null;
    const draggable = onDragStart !== undefined;

    // An unfolded bar takes the popover away without closing it, and the next fold would open it again.
    if (!folded && menuOpen) {
        setMenuOpen(false);
        setAwaited(true);
    }

    useEffect(() => {
        if (!awaited) {
            return;
        }

        const timer = setTimeout(() => setAwaited(false), RETURN_MS);

        return () => clearTimeout(timer);
    }, [awaited, menuOpen, round]);

    // Both places stay in the page, since an element that was out of it for a moment has lost the focus.
    useLayoutEffect(() => {
        const target = beside ? placeRef.current : actionsBar.current;

        if (host !== null && target !== null && host.parentNode !== target) {
            moveInto(target, host);
        }
    });

    /* Folding hides the actions. A menu open from one of them would stay behind without its trigger, and only
       mounting the actions again closes it whatever kind it is. */
    useLayoutEffect(() => {
        const element = actionsRef.current;

        if (!folded) {
            const lost = moreFocused.current && document.activeElement === document.body;
            const controls = lost ? Array.from(element?.querySelectorAll<HTMLElement>(CONTROLS) ?? []) : [];

            moreFocused.current = false;

            // The first one that takes the focus, which a disabled button does not.
            controls.some((control) => {
                control.focus();

                return document.activeElement === control;
            });

            return;
        }

        if (element === null) {
            return;
        }

        if (element.querySelector('[aria-haspopup][aria-expanded="true"]') !== null) {
            refocus.current = true;
            setAwaited(true);
            setRound((current) => current + 1);
        } else if (element.contains(document.activeElement)) {
            moreRef.current?.focus();
        }
    }, [folded]);

    useEffect(() => {
        if (refocus.current) {
            refocus.current = false;
            moreRef.current?.focus();
        }
    }, [round]);

    const actionsPart = hasActions && (
        <>
            {!folded && !tabs && separated && (
                <span data-pane-fold="" className="contents">
                    <Separator />
                </span>
            )}
            {folded && (
                <Popover.Root
                    open={menuOpen}
                    onOpenChange={(open) => {
                        const popup = popupRef.current;

                        setMenuOpen(open);
                        // Actions that stayed empty in the popover have nothing to wait for.
                        setAwaited((current) => current || open || popup === null || hasContent(popup));
                    }}
                >
                    <IconButton
                        ref={moreRef}
                        onFocus={() => {
                            moreFocused.current = true;
                        }}
                        onBlur={() => {
                            moreFocused.current = false;
                        }}
                        icon={MoreHorizontal}
                        size="sm"
                        label={moreActionsLabel ?? t('workspace.moreActions')}
                        className="cursor-default"
                        data-pane-fold=""
                        render={<Popover.Trigger />}
                    />
                    {/* A popover keeps the keys of controls such as an address field. */}
                    <Popover.Popup ref={popupRef} sideOffset={6} align="end" className="flex min-w-72 items-center gap-2 p-2 text-xs">
                        {actions}
                    </Popover.Popup>
                </Popover.Root>
            )}
            {/* The same element folded or not, so what portals into the actions keeps its place to go. Folded it is
                laid out as narrow as it gets, unseen and without room of its own, to tell when it fits again.
                Unfolded the controls keep their minimum width, so overflow can trigger folding. */}
            {!(folded && menuOpen) && (
                <span
                    ref={actionsRef}
                    data-pane-fold=""
                    aria-hidden={folded || undefined}
                    className={folded ? 'pointer-events-none invisible absolute size-0 overflow-hidden' : 'flex min-w-min grow items-center'}
                >
                    <span ref={copyRef} className={folded ? 'flex w-min items-center' : 'contents'}>
                        <Fragment key={round}>{actions}</Fragment>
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
            // The part stays in the header's React tree in a bar of its own, where a drag or a right click is not the header's.
            onDragStart={(event) => {
                if (event.currentTarget.contains(event.target as Node)) {
                    onDragStart?.(event);
                }
            }}
            onDragEnd={onDragEnd}
            onContextMenu={(event: MouseEvent<HTMLElement> & { preventBaseUIHandler?(): void }) => {
                props.onContextMenu?.(event);

                if (!event.currentTarget.contains(event.target as Node)) {
                    event.preventBaseUIHandler?.();
                }
            }}
        >
            {/* The title gives way first, down to its glyph. With tabs, the strip takes its place. */}
            <span
                data-pane-title=""
                className={clsx(
                    'ade-pane-title flex items-center gap-2',
                    tabs ? 'min-w-0 self-stretch' : 'min-w-5',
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
            {part && (
                <span
                    ref={(element) => {
                        placeRef.current = element;

                        // In the page before anything in the part measures itself.
                        if (host !== null && element !== null && !host.isConnected) {
                            element.append(host);
                        }
                    }}
                    data-pane-place=""
                    className="contents"
                >
                    {host === null && part}
                </span>
            )}
            {part && host !== null && createPortal(part, host)}
            {/* Sets the close button of the pane apart from what the tab in front brings; gone with a part that draws nothing. */}
            {beside && part && onClose && <Separator className="[[data-pane-place]:has([data-pane-part]:empty)+&]:hidden" />}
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
            {part && (
                <div
                    ref={actionsBar}
                    data-pane-actions={beside ? undefined : ''}
                    className={clsx(
                        beside ? 'hidden' : 'flex',
                        'h-10 shrink-0 items-center overflow-hidden border-b border-border px-2 text-xs',
                        focused ? 'bg-surface text-text' : 'bg-surface-idle text-text-muted'
                    )}
                />
            )}
        </>
    );
}
