import clsx from 'clsx';
import type { ReactNode, Ref } from 'react';

export interface NowLineProps {
    /* The time it is, as the rows around it write theirs. */
    children: ReactNode;
    className?: string;
    ref?: Ref<HTMLDivElement>;
}

/* The line between what was and what is to come, in a list in order of time. */
export function NowLine({ children, className, ref }: NowLineProps) {
    return (
        <div ref={ref} className={clsx('flex items-center gap-2.5 px-2 py-1 text-xs font-semibold text-accent-on-surface tabular-nums', className)}>
            <span className="shrink-0">{children}</span>
            <span aria-hidden className="h-px grow bg-accent" />
        </div>
    );
}
