import { Popover as BasePopover } from '@base-ui/react/popover';
import { Component, createContext, useContext, useEffect, useRef, useState, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { withClass } from '../class-name.ts';
import { isInFloatingLayer } from '../floating.ts';
import { renderPositioner } from '../popup-layer.ts';
import { besidePanel, FLYOUT_MARGIN, type FlyoutPlace } from './geometry.ts';

/* How far the top of the card stands over the middle of the row, so the arrow points out of its header. */
const RISE = 56;

const GAP = 10;

/* Over what Base UI works out: the positioner then spans the page and its style sheet centers the card in it. */
const WHOLE_PAGE: CSSProperties = { position: 'fixed', left: 0, top: 0, width: '100%', height: '100%', transform: 'none' };

interface FlyoutState {
    readonly open: boolean;
    readonly place: FlyoutPlace;
    readonly beside: Element | null;
    readonly expanded: boolean;
    readonly dismissible: boolean;
}

const FlyoutContext = createContext<FlyoutState>({ open: false, place: { middle: null }, beside: null, expanded: false, dismissible: true });

export type FlyoutRootProps = Omit<ComponentProps<typeof BasePopover.Root>, 'modal' | 'handle' | 'triggerId' | 'defaultTriggerId' | 'open' | 'defaultOpen'> & {
    open: boolean;

    /* The panel whose rows open the card. It stays usable while the card is open: a press on a control in it closes nothing. */
    beside: Element | null;

    /* Turns the card into a dialog over the whole page, with its shade. What is in it stays mounted. */
    expanded?: boolean;

    /* Off, a press on the page closes nothing, for a card that holds what a person fills in. Escape and `Flyout.Close` still do. */
    dismissible?: boolean;
};

export function FlyoutRoot({ open, beside, expanded = false, dismissible = true, onOpenChange, ...props }: FlyoutRootProps) {
    // While the card fades out it keeps the size it had, whatever the page already says of the next one.
    const [shown, setShown] = useState(expanded);

    if (open && shown !== expanded) {
        setShown(expanded);
    }

    const [wasOpen, setWasOpen] = useState(open);
    const [place, setPlace] = useState<FlyoutPlace>({ middle: null });

    // A card that opens anew hangs from its own row, and never where the last one did.
    if (open !== wasOpen) {
        setWasOpen(open);

        if (open) {
            setPlace({ middle: null });
        }
    }

    const pressCloses = (target: EventTarget | null): boolean => dismissible && !staysOpen(target, beside);

    return (
        <FlyoutContext value={{ open, place, beside, expanded: open ? expanded : shown, dismissible }}>
            <BasePopover.Root
                modal={open && expanded ? 'trap-focus' : false}
                open={open}
                onOpenChange={(next, details) => {
                    // The keyboard may move on to the panel or the page, and the card stays beside it.
                    if (!next && (details.reason === 'focus-out' || (details.reason === 'outside-press' && !pressCloses(details.event.target)))) {
                        details.cancel();

                        return;
                    }

                    onOpenChange?.(next, details);
                }}
                {...props}
            />
        </FlyoutContext>
    );
}

/* What a person uses in the panel, such as another row for the card. An empty spot between them is the page's. */
const CONTROLS = 'button, a, input, select, textarea, label, summary, [role="button"], [role="scrollbar"], .ade-scrollbar, .sliding-column-resize';

/* A menu or a dialog opened from the card may live in another root, so a press in any of them is no press on the page. Neither is one on a toast. */
function staysOpen(target: EventTarget | null, beside: Element | null): boolean {
    if (!(target instanceof Element)) {
        return false;
    }

    const control = target.closest(CONTROLS);

    return (control !== null && beside?.contains(control) === true) || isInFloatingLayer(target) || target.closest('[data-toasts]') !== null;
}

export const FlyoutTitle = BasePopover.Title;

export const FlyoutClose = BasePopover.Close;

export type FlyoutPopupProps = ComponentProps<typeof BasePopover.Popup> & {
    /* The row the card belongs to. The card follows it, and the arrow goes while the row is scrolled out of view. */
    anchor: Element | null;

    /* The side of the panel the card stands on. */
    side?: 'left' | 'right';

    /* The width of the card in pixels. Its height is its content's, up to the window's. */
    width?: number;

    /* The most width the expanded card takes. */
    expandedWidth?: number;
};

/* What a card last showed. A page that closes it has nothing to put in it any more, and it would empty while it fades. */
class Kept extends Component<{ live: boolean; children: ReactNode }> {
    override shouldComponentUpdate(next: { live: boolean }): boolean {
        return next.live;
    }

    override render(): ReactNode {
        return this.props.children;
    }
}

export function FlyoutPopup(props: FlyoutPopupProps) {
    const { open } = useContext(FlyoutContext);

    return (
        <Kept live={open}>
            <FlyoutCard {...props} />
        </Kept>
    );
}

function FlyoutCard({ anchor, side = 'left', width = 480, expandedWidth = 920, className, children, ...props }: FlyoutPopupProps) {
    const { place, beside, expanded, dismissible } = useContext(FlyoutContext);
    const positioner = useRef<HTMLDivElement>(null);

    // The button that expanded the card is often gone by then, and a dialog holds the focus.
    useEffect(() => {
        const popup = positioner.current?.querySelector<HTMLElement>('.flyout-popup');

        if (expanded && popup && !popup.contains(document.activeElement)) {
            popup.focus();
        }
    }, [expanded]);

    if (beside === null) {
        return null;
    }

    return (
        <BasePopover.Portal>
            {/* Always there, so it fades in as the card grows. Base UI takes a press in the portal for one inside the card, so it asks to close by itself. */}
            <BasePopover.Backdrop
                className="flyout-backdrop"
                data-expanded={expanded ? '' : undefined}
                render={<BasePopover.Close nativeButton={false} disabled={!expanded || !dismissible} tabIndex={-1} render={<div />} />}
                aria-hidden
            />
            <BasePopover.Positioner
                ref={positioner}
                className="flyout-positioner"
                // A press anywhere closes it, so the title bar and embedded pages have to let that press through. Not where it closes nothing.
                render={(layer, state) => renderPositioner(layer, { open: state.open && dismissible })}
                data-expanded={expanded ? '' : undefined}
                anchor={besidePanel(anchor, beside, place)}
                side={side}
                align="start"
                sideOffset={GAP}
                alignOffset={-RISE}
                collisionPadding={FLYOUT_MARGIN}
                collisionAvoidance={{ side: 'shift', align: 'shift' }}
                arrowPadding={20}
                sticky
                style={{ '--flyout-width': `${expanded ? expandedWidth : width}px`, ...(expanded ? WHOLE_PAGE : {}) } as CSSProperties}
            >
                <BasePopover.Popup
                    aria-modal={expanded || undefined}
                    data-expanded={expanded ? '' : undefined}
                    className={withClass('flyout-popup', className)}
                    {...props}
                >
                    {!expanded && anchor !== null && <BasePopover.Arrow className="flyout-arrow" />}
                    <div className="flyout-body">{children}</div>
                    {/* Base UI keeps the focus only in a popup with a close part, and a caller may close with a button of its own. */}
                    <BasePopover.Close hidden />
                </BasePopover.Popup>
            </BasePopover.Positioner>
        </BasePopover.Portal>
    );
}
