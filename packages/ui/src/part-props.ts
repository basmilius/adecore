import type { ComponentPropsWithRef, HTMLAttributes, JSX, ReactElement, ReactNode, Ref, RefObject, SyntheticEvent } from 'react';

/*
 * The props, events and placement every part of the library speaks in. They are the library's own, so the
 * engine under the parts can change without a caller noticing.
 */

/* The props a part hands the element it renders in its place: its attributes, handlers and ref. */
export type RenderedProps = HTMLAttributes<any> & { ref?: Ref<any> };

/** Replaces the element a part renders: an element its props are merged into, or a function that renders one from them. */
export type RenderProp<State = object> = ReactElement<Record<string, unknown>> | ((props: RenderedProps, state: State) => ReactElement);

/** The props of a part that renders one `Tag`: that element's attributes and ref, and `render` to swap it for another. */
export type PartProps<Tag extends keyof JSX.IntrinsicElements, State = object> = ComponentPropsWithRef<Tag> & {
    render?: RenderProp<State>;
};

/** Why a popup opened or closed, or why the text of a field changed. */
export type ChangeReason =
    | 'trigger-press'
    | 'trigger-hover'
    | 'trigger-focus'
    | 'input-press'
    | 'input-change'
    | 'input-clear'
    | 'item-press'
    | 'close-press'
    | 'clear-press'
    | 'chip-remove-press'
    | 'outside-press'
    | 'focus-out'
    | 'escape-key'
    | 'list-navigation'
    | 'sibling-open'
    | 'cancel-open'
    | 'disabled'
    | 'imperative-action'
    | 'none';

export interface ChangeDetails {
    readonly reason: ChangeReason;

    /* The DOM event that caused the change, or a synthetic one for a change without it. */
    readonly event: Event;
}

/* The details the engine hands a change handler carry more; a caller gets only what this library promises. */
export function changeDetails(details: ChangeDetails): ChangeDetails {
    return { reason: details.reason, event: details.event };
}

/** A rectangle a popup lines up with instead of an element, such as a range of text or a point on a canvas. */
export interface VirtualAnchor {
    getBoundingClientRect(): DOMRect;
    contextElement?: Element;
}

export type PopupAnchor = Element | VirtualAnchor | RefObject<Element | null> | (() => Element | VirtualAnchor | null) | null;

/** Where a popup opens beside its trigger or anchor, and what it keeps inside. */
export interface PopupPlacement {
    side?: 'top' | 'bottom' | 'left' | 'right' | 'inline-start' | 'inline-end';
    align?: 'start' | 'center' | 'end';
    sideOffset?: number;

    /* Something else to line up with than the trigger. */
    anchor?: PopupAnchor;

    /* What the popup stays inside, by default the clipping ancestors of its trigger. */
    collisionBoundary?: Element | 'clipping-ancestors';

    collisionPadding?: number | { top?: number; right?: number; bottom?: number; left?: number };
}

/**
 * Where the focus goes as a popup opens (`initialFocus`) or closes (`finalFocus`): `true` for the default, `false` to
 * leave it, an element, or a function that picks one of those when it happens.
 */
export type FocusTarget = boolean | RefObject<HTMLElement | null> | (() => boolean | HTMLElement | null | void);

/** What opens and closes a popup, a menu or a dialog. */
export interface OpenProps {
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?(open: boolean, details: ChangeDetails): void;
    children?: ReactNode;
}

type SkippableEvent = SyntheticEvent & { preventBaseUIHandler?(): void };

/**
 * Keeps the part from running its own handler for this event, called from the caller's handler of the same event:
 * a right click that should not open a context menu, a click on a tab that should not select it.
 */
export function skipBuiltInHandler(event: SyntheticEvent): void {
    (event as SkippableEvent).preventBaseUIHandler?.();
}
