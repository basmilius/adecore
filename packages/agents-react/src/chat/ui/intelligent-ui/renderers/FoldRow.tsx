import clsx from 'clsx';
import { useId, type ReactNode } from 'react';
import { LineChevron } from '../../rows/Line';

/*
 * A line of a card that opens to what stands under it, a hairline above it unless it comes first. Its body starts
 * under the title, so what is inside reads as belonging to it.
 */
export function FoldRow({
    title,
    side,
    open,
    onToggle,
    revealId,
    children
}: {
    title: ReactNode;
    side?: ReactNode;
    open: boolean;
    onToggle(): void;
    /* The node a citation opens to show the source in it. */
    revealId?: string;
    children: ReactNode;
}) {
    const contentId = useId();

    return (
        <section className="min-w-0 not-first:border-t not-first:border-border-soft">
            <button
                type="button"
                data-ui-reveal={revealId}
                aria-expanded={open}
                aria-controls={contentId}
                className="group/line flex w-full min-w-0 items-start gap-2 px-3.5 py-2 text-left text-xs text-text-muted hover:bg-surface-hover"
                onClick={onToggle}
            >
                <LineChevron open={open} />
                <span className="min-w-0 grow font-medium wrap-break-word text-text">{title}</span>
                {side}
            </button>
            <div id={contentId} hidden={!open} className={clsx('chat-ui-inset chat-ui-nodes flex flex-col gap-3 pr-3.5 pb-3 pl-8.5')}>
                {children}
            </div>
        </section>
    );
}
