import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import clsx from 'clsx';
import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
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

    for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
        hidden.remove();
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
            .join(' ')
            .trim();
    }

    const labels = [...((element as HTMLInputElement).labels ?? [])].map(plainText).join(' ');

    return element.getAttribute('aria-label')?.trim() || labels || plainText(element);
}

function descriptionIds(element: HTMLElement): string[] {
    return element.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) ?? [];
}

/* On the element rather than through a prop, which would replace the description a trigger gives itself, as an `Input` in a `Field` does. */
function addDescription(element: HTMLElement, id: string): () => void {
    const add = (): void => {
        const ids = descriptionIds(element);

        if (!ids.includes(id)) {
            element.setAttribute('aria-describedby', [...ids, id].join(' '));
        }
    };

    add();

    // A field that gets an error writes the whole attribute again, without the tooltip.
    const observer = new MutationObserver(add);
    observer.observe(element, { attributeFilter: ['aria-describedby'] });

    return () => {
        observer.disconnect();
        const rest = descriptionIds(element).filter((entry) => entry !== id);

        if (rest.length === 0) {
            element.removeAttribute('aria-describedby');
        } else {
            element.setAttribute('aria-describedby', rest.join(' '));
        }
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

    // Base UI leaves the description to us. No dependencies: the label and the trigger's name can change while the popup is open.
    useLayoutEffect(() => {
        const trigger = triggerRef.current;

        if (popup === null || trigger === null) {
            return;
        }

        if (plainText(labelRef.current) !== nameOf(trigger)) {
            return addDescription(trigger, popupId);
        }

        // The name is heard already, the key is not.
        return hasKbd ? addDescription(trigger, kbdId) : undefined;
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
            {children && <BaseTooltip.Trigger ref={hintRef} render={children} aria-label={name && typeof label === 'string' ? label : undefined} />}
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
