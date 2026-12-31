import clsx from 'clsx';
import { useState, type ComponentProps, type FocusEvent, type ReactNode } from 'react';

interface ComposerBoxProps extends ComponentProps<'div'> {
    /* The row under the content, where the composer keeps its controls. */
    footer?: ReactNode;
    /* Files are held over it. */
    dragging?: boolean;
    /* Folds the footer away while the focus is somewhere else. */
    collapsible?: boolean;
    /* Folds a collapsible box by this and not by the focus: while it is true, until a person presses or types in the box. */
    away?: boolean;
    /* Keeps the footer of a collapsible box in view without the focus, such as while it holds a draft. */
    expanded?: boolean;
}

/* The composer's card: its border, radius, ground and focus ring. Where it floats and what it narrows at is the caller's. */
export function ComposerBox({
    footer,
    dragging = false,
    collapsible = false,
    away,
    expanded = false,
    className,
    children,
    onFocus,
    onBlur,
    ...props
}: ComposerBoxProps) {
    // React's focus events come up from a menu in a portal as well, so one opened from the footer keeps it in view.
    const [focusWithin, setFocusWithin] = useState(false);
    const [opened, setOpened] = useState(false);
    const [lastAway, setLastAway] = useState(away);

    if (away !== lastAway) {
        setLastAway(away);
        setOpened(false);
    }

    const rests = away === undefined ? !focusWithin : away && !opened;

    const enter = (event: FocusEvent<HTMLDivElement>): void => {
        setFocusWithin(true);
        setOpened(true);
        onFocus?.(event);
    };

    const leave = (event: FocusEvent<HTMLDivElement>): void => {
        // A window that goes to the back takes the focus along and gives it back to the same element.
        const windowLeft = event.relatedTarget === null && document.activeElement === event.target;

        if (!windowLeft) {
            setFocusWithin(false);
        }

        onBlur?.(event);
    };

    return (
        <div
            data-collapsible={collapsible || undefined}
            data-collapsed={(collapsible && !expanded && !dragging && rests) || undefined}
            className={clsx(
                'flex flex-col overflow-hidden rounded-2xl border focus-ring-within',
                dragging
                    ? 'border-accent bg-[color-mix(in_srgb,var(--accent-soft)_60%,var(--surface-raised))]'
                    : 'border-border bg-[var(--composer-ground,color-mix(in_srgb,var(--surface-raised)_92%,transparent))]',
                className
            )}
            onFocus={enter}
            onBlur={leave}
            // The focus stays in the input while a person scrolls, so coming back to it is a press or a letter.
            onPointerDownCapture={() => setOpened(true)}
            onInputCapture={() => setOpened(true)}
            {...props}
        >
            {children}
            {footer !== undefined && <ComposerFooter>{footer}</ComposerFooter>}
        </div>
    );
}

/* Its controls stay in the page while the box is collapsed, so Tab reaches them and opens it. */
export function ComposerFooter({ children }: { children: ReactNode }) {
    return (
        <div className="composer-footer">
            <div>
                <div className="flex items-center gap-2 pt-3 pr-3.5 pb-3.5 pl-5 @max-md/composer:gap-1.5 @max-md/composer:p-3 @max-md/composer:pt-2.5">
                    {children}
                </div>
            </div>
        </div>
    );
}
