import { Icon } from '@adecore/ui';
import clsx from 'clsx';
import { ChevronRight } from 'lucide-react';
import type { ReactNode, Ref } from 'react';
import { ROW_GUTTER } from '../icons';
import { RowTime } from '../RowTime';
import { LINE_TONE, type LineTone } from './line-look';

export function LineChevron({ open }: { open: boolean }) {
    return (
        <span className="grid h-5 shrink-0 place-items-center text-text-faint group-hover/line:text-text">
            <Icon icon={ChevronRight} size={12} className={clsx('transition-transform', open && 'rotate-90')} />
        </span>
    );
}

interface LineProps {
    icon: ReactNode;
    tone?: LineTone | undefined;
    /* The words, on one baseline. */
    children: ReactNode;
    /* At the right edge, before the chevron. */
    side?: ReactNode;
    /* When it happened, shown while the line is hovered or focused. */
    time?: number | undefined;
    /* Left out for a line that leads elsewhere, which has nothing to say about being open. */
    open?: boolean | undefined;
    /* Without it the line has nothing to open: no chevron, and not a button. */
    onToggle?: (() => void) | undefined;
    className?: string;
    ref?: Ref<HTMLElement>;
}

/* One thing that happened in a turn, on one line: what kind, what about, how it went, and the way into it. */
export function Line({ icon, tone, children, side, time, open, onToggle, className, ref }: LineProps) {
    const classes = clsx(
        // The width is set, so long words reach the truncation inside the negative margins.
        'group/line -mx-2 flex w-[calc(100%+16px)] items-start gap-2 rounded-lg px-2 py-1 text-left text-xs text-text-muted',
        onToggle !== undefined && 'hover:bg-surface-hover hover:text-text',
        className
    );

    const content = (
        <>
            <span className={clsx(ROW_GUTTER, tone !== undefined && LINE_TONE[tone])}>{icon}</span>
            {/* Words can be sans and mono, so only a shared baseline puts them on one line. */}
            <span className="flex min-w-0 grow items-baseline gap-2">{children}</span>
            {(side !== undefined || time !== undefined) && (
                <span className="flex h-5 shrink-0 items-center gap-2">
                    {time !== undefined && <RowTime at={time} />}
                    {side}
                </span>
            )}
            {onToggle !== undefined && <LineChevron open={open === true} />}
        </>
    );

    if (onToggle === undefined) {
        return (
            <div ref={ref as Ref<HTMLDivElement>} className={classes}>
                {content}
            </div>
        );
    }

    return (
        <button ref={ref as Ref<HTMLButtonElement>} type="button" className={classes} onClick={onToggle} aria-expanded={open}>
            {content}
        </button>
    );
}
