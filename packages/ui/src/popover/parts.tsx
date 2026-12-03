import { Popover as BasePopover } from '@base-ui/react/popover';
import { PreviewCard as BasePreviewCard } from '@base-ui/react/preview-card';
import { useState } from 'react';
import { withClass } from '../class-name.ts';
import { mergeRefs } from '../merge-refs.ts';
import { changeDetails, type FocusTarget, type OpenProps, type PartProps, type PopupPlacement } from '../part-props.ts';
import { splitPlacement } from '../placement.ts';
import { renderPositioner } from '../popup-layer.ts';
import { useOverlayScrollbars } from '../useOverlayScrollbars.tsx';

/* `picker` is a card whose content runs to its edges, `plain` leaves the surface to the caller. */
const POPUP_VARIANT = {
    menu: 'menu-popup',
    picker: 'picker-popup',
    plain: ''
} as const;

export type PopupVariant = keyof typeof POPUP_VARIANT;

export type PopoverRootProps = OpenProps;

export function PopoverRoot({ onOpenChange, ...props }: PopoverRootProps) {
    return <BasePopover.Root onOpenChange={(open, details) => onOpenChange?.(open, changeDetails(details))} {...props} />;
}

export type PopoverTriggerProps = PartProps<'button'> & {
    disabled?: boolean;
};

export function PopoverTrigger(props: PopoverTriggerProps) {
    return <BasePopover.Trigger {...props} />;
}

export type PopoverCloseProps = PartProps<'button'>;

export function PopoverClose(props: PopoverCloseProps) {
    return <BasePopover.Close {...props} />;
}

export type PopoverTitleProps = PartProps<'h2'>;

export function PopoverTitle(props: PopoverTitleProps) {
    return <BasePopover.Title {...props} />;
}

export type PopoverDescriptionProps = PartProps<'p'>;

export function PopoverDescription(props: PopoverDescriptionProps) {
    return <BasePopover.Description {...props} />;
}

export type PopoverPopupProps = PartProps<'div'> &
    PopupPlacement & {
        variant?: PopupVariant;
        initialFocus?: FocusTarget;
        finalFocus?: FocusTarget;
    };

export function PopoverPopup({ variant = 'menu', side = 'bottom', align = 'start', sideOffset = 8, className, ref, ...props }: PopoverPopupProps) {
    const [placement, popupProps] = splitPlacement(props);
    const [popup, setPopup] = useState<HTMLDivElement | null>(null);
    const scrollbars = useOverlayScrollbars(popup);

    return (
        <BasePopover.Portal>
            <BasePopover.Positioner className="popup-positioner" render={renderPositioner} {...placement} side={side} align={align} sideOffset={sideOffset}>
                <BasePopover.Popup ref={mergeRefs(setPopup, ref)} className={withClass(POPUP_VARIANT[variant], className)} {...popupProps} />
                {scrollbars}
            </BasePopover.Positioner>
        </BasePopover.Portal>
    );
}

export type PreviewCardRootProps = OpenProps;

export function PreviewCardRoot({ onOpenChange, ...props }: PreviewCardRootProps) {
    return <BasePreviewCard.Root onOpenChange={(open, details) => onOpenChange?.(open, changeDetails(details))} {...props} />;
}

export type PreviewCardTriggerProps = PartProps<'a'> & {
    /* How long the pointer rests on the trigger before the card opens, and how long after it leaves before it closes, in milliseconds. */
    delay?: number;
    closeDelay?: number;
};

export function PreviewCardTrigger(props: PreviewCardTriggerProps) {
    return <BasePreviewCard.Trigger {...props} />;
}

export type PreviewCardPopupProps = PartProps<'div'> &
    PopupPlacement & {
        variant?: PopupVariant;
    };

/* A card that opens while the pointer rests on its trigger, drawn like a popover. */
export function PreviewCardPopup({ variant = 'menu', side = 'bottom', align = 'start', sideOffset = 8, className, ref, ...props }: PreviewCardPopupProps) {
    const [placement, popupProps] = splitPlacement(props);
    const [popup, setPopup] = useState<HTMLDivElement | null>(null);
    const scrollbars = useOverlayScrollbars(popup);

    return (
        <BasePreviewCard.Portal>
            <BasePreviewCard.Positioner className="z-(--z-popup)" {...placement} side={side} align={align} sideOffset={sideOffset}>
                <BasePreviewCard.Popup ref={mergeRefs(setPopup, ref)} className={withClass(POPUP_VARIANT[variant], className)} {...popupProps} />
                {scrollbars}
            </BasePreviewCard.Positioner>
        </BasePreviewCard.Portal>
    );
}
