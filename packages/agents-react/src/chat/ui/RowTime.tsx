import { Tooltip } from '@adecore/ui';
import { formatClock, formatDateTime, useFormatLocale } from '@adecore/ui/format';
import { useState } from 'react';
import { TIMESTAMP_FORMAT } from './timestamp-format';

const TIME_CLASS =
    'hidden shrink-0 text-xs text-text-faint tabular-nums select-none group-hover/line:inline group-focus-visible/line:inline group-has-focus-visible/line:inline';

/*
 * The wall-clock time of a row at its right edge, shown only while an element marked `group/line`
 * around it is hovered or has the keyboard focus. Hidden, it takes no room and is no tab stop,
 * and its tooltip mounts only once a person hovers or focuses it.
 */
export function RowTime({ at }: { at: number }) {
    useFormatLocale();
    const [engaged, setEngaged] = useState(false);
    const [open, setOpen] = useState(false);
    const [initialOpen, setInitialOpen] = useState(false);

    const engage = (): void => {
        setEngaged(true);
        setOpen(true);
        setInitialOpen(true);
    };

    const closeInitial = (): void => {
        if (initialOpen) {
            setInitialOpen(false);
            setOpen(false);
        }
    };

    const handleOpenChange = (next: boolean): void => {
        setInitialOpen(false);
        setOpen(next);
    };

    const time = (
        <time
            dateTime={new Date(at).toISOString()}
            className={TIME_CLASS}
            onPointerEnter={engaged ? undefined : engage}
            onFocus={engaged ? undefined : engage}
            onPointerLeave={initialOpen ? closeInitial : undefined}
            onBlur={initialOpen ? closeInitial : undefined}
        >
            {formatClock(at)}
        </time>
    );

    if (!engaged) {
        return time;
    }

    return (
        <Tooltip label={formatDateTime(at, TIMESTAMP_FORMAT)} open={open} onOpenChange={handleOpenChange}>
            {time}
        </Tooltip>
    );
}
