import { Tooltip as EngineTooltip, TooltipContent, TooltipTrigger } from '@ui-sdk/react/tooltip';
import { useState, type ReactElement, type ReactNode } from 'react';
import { placementOf, popupContainer, useEngineStyles } from './engine.ts';
import { Kbd } from './Kbd.tsx';
import type { PopupAnchor } from './part-props.ts';
import { registerShortcutHint } from './shortcut-hints.ts';
import type { Shortcut } from './shortcut.ts';

export type TooltipSide = 'top' | 'bottom' | 'left' | 'right';

/*
 * One provider per app. Tooltips share a delay, so the next one along a row of buttons opens at once; every
 * tooltip already does that by itself, so this only holds the place `UIProvider` mounts it in.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
    return children;
}

export interface TooltipProps {
    label: ReactNode;
    open?: boolean;
    onOpenChange?(open: boolean): void;

    /* A virtual anchor positions a controlled hint over canvas content without adding an input target. */
    anchor?: PopupAnchor;

    /* A shortcut, or a short phrase about a key that is not one ("Shift skips the cache"). */
    kbd?: Shortcut | string;

    side?: TooltipSide;
    sideOffset?: number;

    /* Makes the label the accessible name of the trigger as well, so the name and the tooltip never say two different things. */
    name?: boolean;

    disabled?: boolean;

    /* Its own children and handlers are kept; the tooltip's props merge in. */
    children?: ReactElement<Record<string, unknown>>;
}

/* Every hint in an app is one of these, never a `title`. */
export function Tooltip({ label, open, onOpenChange, anchor, kbd, side = 'top', sideOffset = 6, name = false, disabled = false, children }: TooltipProps) {
    // Held Cmd (Ctrl off macOS) prints this shortcut under the trigger (`ShortcutHints`).
    const hintRef = (element: HTMLElement | null) => {
        if (element === null || kbd === undefined || typeof kbd === 'string') {
            return undefined;
        }

        return registerShortcutHint(element, kbd);
    };

    // The engine keeps a closed tooltip in the page; a window of buttons would hold hundreds, so it mounts only while it shows.
    const [mounted, setMounted] = useState(open === true);

    if (open === true && !mounted) {
        setMounted(true);
    }

    useEngineStyles();

    // A description, so a trigger keeps the name it has and only `name` gives it the label.
    return (
        <EngineTooltip
            disabled={disabled}
            open={open}
            onOpenChange={(next) => {
                if (next) {
                    setMounted(true);
                }

                onOpenChange?.(next);
            }}
            onOpenChangeComplete={(next) => {
                if (!next) {
                    setMounted(false);
                }
            }}
            delay={150}
            closeDelay={0}
            type="description"
        >
            {children && <TooltipTrigger ref={hintRef} render={children} aria-label={name && typeof label === 'string' ? label : undefined} />}
            {(mounted || open === true) && (
                <TooltipContent {...placementOf({ anchor, side, sideOffset })} container={popupContainer()} role="tooltip" className="tooltip-popup">
                    <div className="max-w-72 px-[9px] py-[5px] text-pretty">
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
                </TooltipContent>
            )}
        </EngineTooltip>
    );
}
