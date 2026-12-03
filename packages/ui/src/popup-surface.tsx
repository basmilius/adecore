import { bindPersistentLayer } from '@ui-sdk/core';
import { useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { useRender } from './engine.ts';
import type { RenderProp, RenderedProps } from './part-props.ts';
import { usePopupLayer } from './popup-layer.ts';
import { useOverlayScrollbars } from './useOverlayScrollbars.tsx';

/*
 * Keeps what it holds over every popup and dialog, which lie in the browser's top layer, and usable while a
 * modal one makes the rest of the page inert: the toasts, the shortcut hints. The wrapper takes no room.
 */
export function AboveLayers({ children }: { children: ReactNode }): ReactElement {
    const layer = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
        const wrapper = layer.current;

        if (wrapper === null || typeof wrapper.showPopover !== 'function') {
            return;
        }

        wrapper.popover = 'manual';
        wrapper.showPopover();
        const release = bindPersistentLayer(wrapper);

        return () => {
            release();
            wrapper.hidePopover();
        };
    }, []);

    return (
        <div ref={layer} className="ade-above-layers">
            {children}
        </div>
    );
}

interface PopupSurfaceProps extends RenderedProps {
    readonly open: boolean;
    readonly tag: string;
    readonly callerRender?: RenderProp<any>;
    readonly state: object;

    /* Off for a popup that leaves `<html>` alone, such as a preview card. */
    readonly layer: boolean;

    /* Thin bars over a popup that scrolls itself. */
    readonly scrollbars: boolean;
}

/*
 * The element of a popup. It says on `<html>` that a popup is open, and lays the overlay bars over itself:
 * they are its last child, fixed over its box so they stay put while it scrolls.
 */
export function PopupSurface({ open, tag, callerRender, state, layer, scrollbars, ref, children, ...props }: PopupSurfaceProps): ReactElement {
    const [popup, setPopup] = useState<HTMLElement | null>(null);

    usePopupLayer(layer && open);

    return useRender({
        render: callerRender,
        ref: [ref, setPopup],
        defaultTagName: tag,
        state,
        props: {
            ...props,
            children: scrollbars ? (
                <>
                    {children as ReactNode}
                    <PopupScrollbars popup={popup} />
                </>
            ) : (
                children
            )
        }
    });
}

function PopupScrollbars({ popup }: { popup: HTMLElement | null }): ReactElement | null {
    const box = useRef<HTMLDivElement>(null);
    const bars = useOverlayScrollbars(popup);

    useLayoutEffect(() => {
        const frame = box.current;

        if (popup === null || frame === null) {
            return;
        }

        const place = (): void => {
            frame.style.left = '0px';
            frame.style.top = '0px';

            const origin = frame.getBoundingClientRect();
            const rect = popup.getBoundingClientRect();

            frame.style.left = `${rect.left - origin.left}px`;
            frame.style.top = `${rect.top - origin.top}px`;
            frame.style.width = `${rect.width}px`;
            frame.style.height = `${rect.height}px`;
        };

        place();

        // The engine moves the popup through its inline style, which no resize reports.
        const moves = typeof MutationObserver === 'undefined' ? null : new MutationObserver(place);
        moves?.observe(popup, { attributes: true, attributeFilter: ['style'] });
        const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
        sizes?.observe(popup);
        window.addEventListener('resize', place);

        return () => {
            moves?.disconnect();
            sizes?.disconnect();
            window.removeEventListener('resize', place);
        };
    }, [popup]);

    if (popup === null) {
        return null;
    }

    return (
        <div ref={box} aria-hidden className="ade-popup-bars">
            {bars}
        </div>
    );
}
