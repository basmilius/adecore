import clsx from 'clsx';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { ROW_GUTTER } from '../icons';
import { LineChevron } from './Line';
import { CARD_FRAME, CARD_HEAD, LINE_NAME, LINE_QUIET, LINE_SIDE } from './line-look';

interface LineCardProps extends Omit<ComponentPropsWithoutRef<'button'>, 'type' | 'name' | 'children' | 'className'> {
    icon: ReactNode;
    /* What the card is about, and what happened to it after that. */
    name: ReactNode;
    detail?: ReactNode;
    /* At the right edge, before the chevron. */
    side?: ReactNode;
    open: boolean;
    /* Whether the head folds the card. One that leads elsewhere instead says nothing about being open. */
    folds?: boolean;
    /* Under the head while the card is open, in line with its words. */
    children?: ReactNode;
}

/* A result of a turn as a card: its first line reads as a line of the thread, and what it holds stands under that. */
export function LineCard({ icon, name, detail, side, open, folds = true, children, ...head }: LineCardProps) {
    return (
        <div className={CARD_FRAME}>
            <button {...head} type="button" className={clsx(CARD_HEAD, 'hover:bg-surface-hover')} aria-expanded={folds ? open : undefined}>
                <span className={ROW_GUTTER}>{icon}</span>
                <span className="flex min-w-0 grow items-baseline gap-2">
                    <span className={LINE_NAME}>{name}</span>
                    {detail !== undefined && <span className={clsx(LINE_QUIET, 'tabular-nums')}>{detail}</span>}
                </span>
                {side !== undefined && <span className={LINE_SIDE}>{side}</span>}
                <LineChevron open={folds && open} />
            </button>
            {open && children !== undefined && <div className="pr-3 pb-3 pl-9">{children}</div>}
        </div>
    );
}
