import { useRender } from '@base-ui/react/use-render';
import clsx from 'clsx';
import type { ReactNode } from 'react';

export type EntryRowProps = Omit<useRender.ComponentProps<'button'>, 'title'> & {
    /* What the entry is, or how it stands: a mark 14px wide. */
    icon: ReactNode;
    title: ReactNode;

    /* One line under the title, cut off where the row ends. */
    detail?: ReactNode;

    /* A moment, or a word in its place such as "now". */
    time?: ReactNode;

    /* `start` puts the times in a column of their own, for a list that reads from one time to the next. */
    timeAt?: 'start' | 'end';

    selected?: boolean;

    /* An entry that is switched off or not certain yet. */
    muted?: boolean;
};

/* An entry of a list in order of time: what it is, one line about it and when. A button, unless `render` makes it a link. */
export function EntryRow({ icon, title, detail, time, timeAt = 'end', selected = false, muted = false, render, className, ref, ...props }: EntryRowProps) {
    const moment = time !== undefined && <span className="shrink-0 text-xs/5 whitespace-nowrap text-text-muted tabular-nums">{time}</span>;

    return useRender({
        render,
        ref,
        defaultTagName: 'button',
        props: {
            type: render === undefined ? 'button' : undefined,
            ...props,
            className: clsx(
                'flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 text-left',
                selected ? 'bg-surface-active' : 'hover:bg-surface-hover',
                muted && 'opacity-60',
                className
            ),
            children: (
                <>
                    {/* A clock with AM and PM is wider, and then is so in every row. */}
                    {timeAt === 'start' && <span className="flex min-w-10 shrink-0">{moment}</span>}
                    <span className="grid h-5 w-4 shrink-0 place-items-center">{icon}</span>
                    <span className="flex min-w-0 grow flex-col">
                        <span className="truncate text-sm/5 text-text">{title}</span>
                        {detail !== undefined && <span className="truncate text-xs text-text-muted">{detail}</span>}
                    </span>
                    {timeAt === 'end' && moment}
                </>
            )
        }
    });
}
