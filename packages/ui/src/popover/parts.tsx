import { HoverCard, HoverCardContent, HoverCardTrigger } from '@ui-sdk/react/hover-card';
import {
    Popover as EnginePopover,
    PopoverClose as EngineClose,
    PopoverContent as EngineContent,
    PopoverDescription as EngineDescription,
    PopoverTitle as EngineTitle,
    PopoverTrigger as EngineTrigger
} from '@ui-sdk/react/popover';
import { createContext, useContext, useLayoutEffect, useState } from 'react';
import { withClass } from '../class-name.ts';
import { changeDetailsOf, flag, focusTargetOf, placementOf, popupContainer, renderWith, useEngineStyles } from '../engine.ts';
import { mergeRefs } from '../merge-refs.ts';
import type { FocusTarget, OpenProps, PartProps, PopupPlacement } from '../part-props.ts';
import { splitPlacement } from '../placement.ts';
import { PopupSurface } from '../popup-surface.tsx';

/* `picker` is a card whose content runs to its edges, `plain` leaves the surface to the caller. */
const POPUP_VARIANT = {
    menu: 'menu-popup',
    picker: 'picker-popup',
    plain: ''
} as const;

export type PopupVariant = keyof typeof POPUP_VARIANT;

interface OpenState {
    readonly open: boolean;
    readonly disabled?: boolean;
}

export type PopoverRootProps = OpenProps;

export function PopoverRoot({ onOpenChange, ...props }: PopoverRootProps) {
    useEngineStyles();

    return <EnginePopover onOpenChange={(open, details) => onOpenChange?.(open, changeDetailsOf(details))} {...props} />;
}

export type PopoverTriggerProps = PartProps<'button'> & {
    disabled?: boolean;
};

/* `data-popup-open` and `data-pressed` while its popover is open. */
export function PopoverTrigger({ render, ...props }: PopoverTriggerProps) {
    return (
        <EngineTrigger
            render={renderWith<OpenState>('button', render, (state) => ({
                'data-popup-open': flag(state.open),
                'data-pressed': flag(state.open),
                'data-disabled': flag(state.disabled)
            }))}
            {...props}
        />
    );
}

export type PopoverCloseProps = PartProps<'button'>;

export function PopoverClose(props: PopoverCloseProps) {
    return <EngineClose {...props} />;
}

export type PopoverTitleProps = PartProps<'h2'>;

export function PopoverTitle(props: PopoverTitleProps) {
    return <EngineTitle {...props} />;
}

export type PopoverDescriptionProps = PartProps<'p'>;

export function PopoverDescription(props: PopoverDescriptionProps) {
    return <EngineDescription {...props} />;
}

export type PopoverPopupProps = PartProps<'div'> &
    PopupPlacement & {
        variant?: PopupVariant;
        initialFocus?: FocusTarget;
        finalFocus?: FocusTarget;
    };

export function PopoverPopup({
    variant = 'menu',
    side = 'bottom',
    align = 'start',
    sideOffset = 8,
    initialFocus,
    finalFocus,
    className,
    ref,
    render,
    ...props
}: PopoverPopupProps) {
    const [placement, popupProps] = splitPlacement(props);
    const [popup, setPopup] = useState<HTMLElement | null>(null);

    return (
        <EngineContent
            {...placementOf({ ...placement, side, align, sideOffset })}
            container={popupContainer()}
            initialFocus={focusTargetOf(initialFocus, () => popup)}
            finalFocus={focusTargetOf(finalFocus, () => popup)}
            ref={mergeRefs(setPopup, ref)}
            className={withClass(POPUP_VARIANT[variant], className)}
            render={(engineProps, state) => <PopupSurface {...engineProps} open={state.open} tag="div" callerRender={render} state={state} layer scrollbars />}
            {...popupProps}
        />
    );
}

interface HoverDelays {
    readonly delay?: number;
    readonly closeDelay?: number;
}

/* The trigger says how long the pointer rests; the engine reads it on the root. */
const HoverDelaysContext = createContext<(delays: HoverDelays) => void>(() => {});

export type PreviewCardRootProps = OpenProps;

export function PreviewCardRoot({ onOpenChange, ...props }: PreviewCardRootProps) {
    const [delays, setDelays] = useState<HoverDelays>({});

    useEngineStyles();

    return (
        <HoverDelaysContext value={setDelays}>
            <HoverCard
                delay={delays.delay ?? 600}
                closeDelay={delays.closeDelay ?? 300}
                onOpenChange={(open, details) => onOpenChange?.(open, changeDetailsOf(details))}
                {...props}
            />
        </HoverDelaysContext>
    );
}

export type PreviewCardTriggerProps = PartProps<'a'> & {
    /* How long the pointer rests on the trigger before the card opens, and how long after it leaves before it closes, in milliseconds. */
    delay?: number;
    closeDelay?: number;
};

/* `data-popup-open` while its card is open. */
export function PreviewCardTrigger({ delay, closeDelay, render, ...props }: PreviewCardTriggerProps) {
    const setDelays = useContext(HoverDelaysContext);

    useLayoutEffect(() => {
        setDelays({ delay, closeDelay });
    }, [setDelays, delay, closeDelay]);

    return <HoverCardTrigger render={renderWith<OpenState>('a', render, (state) => ({ 'data-popup-open': flag(state.open) }))} {...props} />;
}

export type PreviewCardPopupProps = PartProps<'div'> &
    PopupPlacement & {
        variant?: PopupVariant;
    };

/* A card that opens while the pointer rests on its trigger, drawn like a popover. */
export function PreviewCardPopup({ variant = 'menu', side = 'bottom', align = 'start', sideOffset = 8, className, render, ...props }: PreviewCardPopupProps) {
    const [placement, popupProps] = splitPlacement(props);

    return (
        <HoverCardContent
            {...placementOf({ ...placement, side, align, sideOffset })}
            container={popupContainer()}
            className={withClass(POPUP_VARIANT[variant], className)}
            render={(engineProps, state) => (
                <PopupSurface {...engineProps} open={state.open} tag="div" callerRender={render} state={state} layer={false} scrollbars />
            )}
            {...popupProps}
        />
    );
}
