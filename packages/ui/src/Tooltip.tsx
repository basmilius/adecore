import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import clsx from 'clsx';
import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { tooltipTriggerId } from './field-context.ts';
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

/* The text a screen reader hears. */
function plainText(element: Element | null): string {
    if (element === null) {
        return '';
    }

    const copy = element.cloneNode(true) as Element;

    // A control inside its own label is no part of its name.
    for (const unheard of copy.querySelectorAll('[aria-hidden="true"], [hidden], button, input, select, textarea')) {
        unheard.remove();
    }

    for (const image of copy.querySelectorAll('img')) {
        image.replaceWith(image.alt);
    }

    return copy.textContent.replace(/\s+/g, ' ').trim();
}

/* Close enough to the accessible name to see whether a label repeats it. */
function nameOf(element: HTMLElement): string {
    const labelledBy = element.getAttribute('aria-labelledby');

    if (labelledBy !== null) {
        return labelledBy
            .split(/\s+/)
            .map((id) => plainText(element.ownerDocument.getElementById(id)))
            .filter(Boolean)
            .join(' ');
    }

    const labels = [...((element as HTMLInputElement).labels ?? [])].map(plainText).filter(Boolean).join(' ');

    return element.getAttribute('aria-label')?.trim() || labels || plainText(element);
}

function descriptionIds(element: HTMLElement): string[] {
    return element.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) ?? [];
}

/*
 * Describes the trigger by what its open popup adds to its name: all of it, or only the key where the label repeats the name.
 * On the element rather than through a prop, which would replace the description a trigger gives itself, as an `Input` in a `Field` does.
 */
function describeTrigger(trigger: HTMLElement, popup: HTMLElement, label: HTMLElement | null, kbdId: string | null): () => void {
    const write = (id: string | null): void => {
        const ids = descriptionIds(trigger);
        const next = ids.filter((entry) => entry !== popup.id && entry !== kbdId);

        if (id !== null) {
            next.push(id);
        }

        if (next.join(' ') === ids.join(' ')) {
            return;
        }

        if (next.length === 0) {
            trigger.removeAttribute('aria-describedby');
        } else {
            trigger.setAttribute('aria-describedby', next.join(' '));
        }
    };

    const update = (): void => write(plainText(label) === nameOf(trigger) ? kbdId : popup.id);

    update();

    // Both can change without the tooltip being drawn again, as a field does that gets an error and writes the whole attribute anew.
    const observer = new MutationObserver(update);
    const content = { childList: true, characterData: true, subtree: true };
    observer.observe(popup, content);
    observer.observe(trigger, { ...content, attributeFilter: ['aria-describedby', 'aria-label', 'aria-labelledby'] });

    return () => {
        observer.disconnect();
        write(null);
    };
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
    const labelRef = useRef<HTMLSpanElement | null>(null);
    const [popup, setPopup] = useState<HTMLElement | null>(null);
    const popupId = useId();
    const kbdId = `${popupId}-kbd`;
    const hasKbd = kbd !== undefined;

    // Base UI leaves the description to us. No dependencies, since a draw can bring another trigger.
    useLayoutEffect(() => {
        const trigger = triggerRef.current;

        return popup === null || trigger === null ? undefined : describeTrigger(trigger, popup, labelRef.current, hasKbd ? kbdId : null);
    });

    // Held Cmd (Ctrl off macOS) prints this shortcut under the trigger (`ShortcutHints`).
    const hintRef = (element: HTMLElement | null) => {
        triggerRef.current = element;

        if (element === null || kbd === undefined || typeof kbd === 'string') {
            return undefined;
        }

        const unregister = registerShortcutHint(element, kbd);

        // React does not call a ref that has a cleanup with null.
        return () => {
            triggerRef.current = null;
            unregister();
        };
    };

    const change: ComponentProps<typeof BaseTooltip.Root>['onOpenChange'] = (next, details) => {
        if (details.reason === 'escape-key') {
            const menu = triggerRef.current?.closest('[role="menu"]');
            const focused = menu?.ownerDocument.activeElement;
            const onMenuTrigger = focused?.closest('[aria-haspopup="menu"]')?.getAttribute('aria-controls') === menu?.id;

            // The arrow keys open the tooltip of every row they reach, so without this a menu takes two Escapes to close.
            // A menu hears the key from inside it or from its own trigger; from elsewhere it would reach whatever is behind it.
            if (menu && (focused?.closest('[role="menu"]') || onMenuTrigger)) {
                details.allowPropagation();
            }
        }

        onOpenChange?.(next);
    };

    return (
        <BaseTooltip.Root disabled={disabled} open={open} onOpenChange={change} disableHoverablePopup={children === undefined}>
            {children && (
                <BaseTooltip.Trigger
                    ref={hintRef}
                    id={tooltipTriggerId(popupId)}
                    render={children}
                    aria-label={name && typeof label === 'string' ? label : undefined}
                />
            )}
            <BaseTooltip.Portal>
                <BaseTooltip.Positioner anchor={anchor} side={side} sideOffset={sideOffset} className="tooltip-positioner">
                    <BaseTooltip.Popup ref={setPopup} id={popupId} role="tooltip" className="tooltip-popup">
                        {/* Not Base UI's Viewport: that one morphs between the triggers of one popup and
                            measures and clones its content to do so, while every hint here has a root of its own. */}
                        <div className={clsx('px-[9px] py-[5px] text-pretty', width === 'text' && 'max-w-72')}>
                            <span ref={labelRef} className="wrap-anywhere">
                                {label}
                            </span>
                            {kbd !== undefined && (
                                // Inline text would be glued to the label in the description ("Run⌘R").
                                <span id={kbdId} className="inline-block">
                                    {typeof kbd === 'string' ? (
                                        <Kbd variant="inline" className="ml-2">
                                            {kbd}
                                        </Kbd>
                                    ) : (
                                        <Kbd shortcut={kbd} variant="inline" className="ml-2" />
                                    )}
                                </span>
                            )}
                        </div>
                    </BaseTooltip.Popup>
                </BaseTooltip.Positioner>
            </BaseTooltip.Portal>
        </BaseTooltip.Root>
    );
}
