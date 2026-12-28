import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import clsx from 'clsx';
import { useRef, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Kbd } from './Kbd.tsx';
import { registerShortcutHint } from './shortcut-hints.ts';
import type { Shortcut } from './shortcut.ts';

export type TooltipSide = 'top' | 'bottom' | 'left' | 'right';

/* One provider per app. Tooltips share a delay, so the next one along a row of buttons opens at once. `UIProvider` mounts it. */
export function TooltipProvider({ children }: { children: ReactNode }) {
    return (
        <BaseTooltip.Provider delay={150} closeDelay={0}>
            {children}
        </BaseTooltip.Provider>
    );
}

export interface TooltipProps {
    label: ReactNode;
    open?: boolean;
    onOpenChange?(open: boolean): void;

    /* A virtual anchor positions a controlled hint over canvas content without adding an input target. */
    anchor?: ComponentProps<typeof BaseTooltip.Positioner>['anchor'];

    /* A shortcut, or a short phrase about a key that is not one ("Shift skips the cache"). */
    kbd?: Shortcut | string;

    side?: TooltipSide;
    sideOffset?: number;

    /* `text` wraps past 288 pixels; `content` never does, for a label with a layout of its own, such as rows of numbers. */
    width?: 'text' | 'content';

    /* Makes the label the accessible name of the trigger as well, so the name and the tooltip never say two different things. */
    name?: boolean;

    disabled?: boolean;

    /* Its own children and handlers are kept; Base UI merges the tooltip props in. */
    children?: ReactElement<Record<string, unknown>>;
}

/* Every hint in an app is one of these, never a `title`. */
export function Tooltip({
    label,
    open,
    onOpenChange,
    anchor,
    kbd,
    side = 'top',
    sideOffset = 6,
    width = 'text',
    name = false,
    disabled = false,
    children
}: TooltipProps) {
    const triggerRef = useRef<HTMLElement | null>(null);

    // Held Cmd (Ctrl off macOS) prints this shortcut under the trigger (`ShortcutHints`).
    const hintRef = (element: HTMLElement | null) => {
        triggerRef.current = element;

        if (element === null || kbd === undefined || typeof kbd === 'string') {
            return undefined;
        }

        return registerShortcutHint(element, kbd);
    };

    const change: ComponentProps<typeof BaseTooltip.Root>['onOpenChange'] = (next, details) => {
        if (details.reason === 'escape-key') {
            const trigger = triggerRef.current;
            const focused = trigger?.ownerDocument.activeElement;

            // The arrow keys open the tooltip of every row they reach, so without this a menu takes two Escapes to close.
            // A menu without the focus never hears the key, which would then reach whatever is behind it.
            if (trigger?.closest('[role="menu"]') && focused?.closest('[role="menu"], [aria-haspopup="menu"]')) {
                details.allowPropagation();
            }
        }

        onOpenChange?.(next);
    };

    return (
        <BaseTooltip.Root disabled={disabled} open={open} onOpenChange={change} disableHoverablePopup={children === undefined}>
            {children && <BaseTooltip.Trigger ref={hintRef} render={children} aria-label={name && typeof label === 'string' ? label : undefined} />}
            <BaseTooltip.Portal>
                <BaseTooltip.Positioner anchor={anchor} side={side} sideOffset={sideOffset} className="tooltip-positioner">
                    <BaseTooltip.Popup role="tooltip" className="tooltip-popup">
                        {/* Not Base UI's Viewport: that one morphs between the triggers of one popup and
                            measures and clones its content to do so, while every hint here has a root of its own. */}
                        <div className={clsx('px-[9px] py-[5px] text-pretty', width === 'text' && 'max-w-72')}>
                            <span className="wrap-anywhere">{label}</span>
                            {kbd !== undefined &&
                                (typeof kbd === 'string' ? (
                                    <Kbd variant="inline" className="ml-2">
                                        {kbd}
                                    </Kbd>
                                ) : (
                                    <Kbd shortcut={kbd} variant="inline" className="ml-2" />
                                ))}
                        </div>
                    </BaseTooltip.Popup>
                </BaseTooltip.Positioner>
            </BaseTooltip.Portal>
        </BaseTooltip.Root>
    );
}
