import clsx from 'clsx';
import type { ComponentProps, ReactNode } from 'react';

interface ComposerBoxProps extends ComponentProps<'div'> {
    /* The row under the content, where the composer keeps its controls. */
    footer?: ReactNode;
    /* Files are held over it. */
    dragging?: boolean;
}

/* The composer's card: its border, radius, ground and focus ring. Where it floats and what it narrows at is the caller's. */
export function ComposerBox({ footer, dragging = false, className, children, ...props }: ComposerBoxProps) {
    return (
        <div
            className={clsx(
                'flex flex-col overflow-hidden rounded-2xl border focus-ring-within',
                dragging
                    ? 'border-accent bg-[color-mix(in_srgb,var(--accent-soft)_60%,var(--surface-raised))]'
                    : 'border-border bg-[color-mix(in_srgb,var(--surface-raised)_92%,transparent)]',
                className
            )}
            {...props}
        >
            {children}
            {footer !== undefined && <ComposerFooter>{footer}</ComposerFooter>}
        </div>
    );
}

export function ComposerFooter({ children }: { children: ReactNode }) {
    return (
        <div className="flex items-center gap-2 pt-3 pr-3.5 pb-3.5 pl-5 @max-md/composer:gap-1.5 @max-md/composer:p-3 @max-md/composer:pt-2.5">{children}</div>
    );
}
