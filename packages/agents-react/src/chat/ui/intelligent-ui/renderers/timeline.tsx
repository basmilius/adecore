import { parseUiEventTime, type UiProps, type UiViewNode } from '@adecore/intelligent-ui';
import { useNow } from '@adecore/ui';
import { formatClock, formatDateTime, formatDayWithYear, formatWeekdayDay, isSameDay } from '@adecore/ui/format';
import clsx from 'clsx';
import type { TFunction } from 'i18next';
import { createContext, useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { uiChildrenOf, uiEventTime, uiNodeLabel } from '../node-text';
import type { UiRendererProps } from '../render-context';
import { UI_TONE_TEXT } from '../tones';
import { UI_ROW, UI_ROWS } from './rows';

const MINUTE_MS = 60_000;

interface UiEventPlace {
    /* The day over the event, for the first one of it where the events have times too. */
    heading: string | null;
    /* What stands in the column of the time. */
    clock: string;
}

interface UiTimelinePlaces {
    events: ReadonlyMap<string, UiEventPlace>;
    /* Whether the events have only days, which take a wider column and one line each. */
    daily: boolean;
}

const TimelineContext = createContext<UiTimelinePlaces>({ events: new Map(), daily: false });

/* The day an event is on for the reader, at midnight; null for a lone time or one nobody could read. */
function dayOf(at: string): Date | null {
    const moment = parseUiEventTime(at);

    if (moment === null || moment.kind === 'time') {
        return null;
    }

    const { date, written } = moment;

    return written ? new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) : new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function dayName(day: Date, now: number, t: TFunction<'agent-chat'>): string {
    const today = new Date(now);

    if (isSameDay(day, today)) {
        return t('blocks.timeline.today');
    }

    if (isSameDay(day, new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))) {
        return t('blocks.timeline.yesterday');
    }

    return day.getFullYear() === today.getFullYear() ? formatWeekdayDay(day) : formatDayWithYear(day);
}

/* The time of an event without its day, which stands over it. */
function clockOf(at: string): string {
    const moment = parseUiEventTime(at);

    if (moment === null) {
        return at;
    }

    if (moment.kind === 'date') {
        return '';
    }

    const zone = moment.written ? 'UTC' : undefined;

    return moment.seconds
        ? formatDateTime(moment.date, { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: zone })
        : formatClock(moment.date, zone);
}

function placesOf(events: readonly UiViewNode<UiProps<'Event'>>[], now: number, t: TFunction<'agent-chat'>): UiTimelinePlaces {
    const daily = events.length > 0 && events.every((event) => parseUiEventTime(event.props.at)?.kind === 'date');
    const places = new Map<string, UiEventPlace>();
    let last: Date | null = null;

    for (const event of events) {
        const day = dayOf(event.props.at);
        const name = day === null ? null : dayName(day, now, t);
        const starts = day !== null && (last === null || !isSameDay(day, last));

        places.set(event.id, daily ? { heading: null, clock: name ?? '' } : { heading: starts ? name : null, clock: clockOf(event.props.at) });
        last = day ?? last;
    }

    return { events: places, daily };
}

/* Grouped by day, so a time is only a time. */
export function TimelineRenderer({ node, children }: UiRendererProps<UiProps<'Timeline'>>) {
    const { t } = useTranslation('agent-chat');
    const now = useNow(MINUTE_MS);

    return (
        <TimelineContext value={placesOf(uiChildrenOf(node, 'Event'), now, t)}>
            <ol className={UI_ROWS}>{children}</ol>
        </TimelineContext>
    );
}

/* The time, a dot in the tone, the title and under it the detail, which a line of days has room for at its end. */
export function EventRenderer({ node, children }: UiRendererProps<UiProps<'Event'>>) {
    const { t } = useTranslation('agent-chat');
    const { events, daily } = useContext(TimelineContext);
    const { at, detail } = node.props;
    const tone = node.props.tone ?? 'neutral';
    const { heading, clock } = events.get(node.id) ?? { heading: null, clock: uiEventTime(at) };
    // A neutral dot says nothing the title does not, and a detail is part of what the row says.
    const label = [uiEventTime(at), uiNodeLabel(node), tone === 'neutral' ? '' : t(`blocks.event.tone.${tone}`), detail ?? '']
        .filter((part) => part !== '')
        .join(', ');
    const column = clsx('shrink-0 text-text-muted tabular-nums', daily ? 'min-w-20' : 'max-w-28 min-w-11');

    return (
        <li aria-label={label} className={UI_ROW}>
            {heading !== null && <div className="mb-2 font-semibold text-text-muted">{heading}</div>}
            <div className="flex min-w-0 items-start gap-2.5">
                {/* A time nobody could read stays as written and is no `dateTime` for a machine to read. */}
                {parseUiEventTime(at) === null ? (
                    <span className={clsx(column, 'wrap-anywhere')}>{clock}</span>
                ) : (
                    <time dateTime={at} className={column}>
                        {clock}
                    </time>
                )}
                <span aria-hidden className="flex h-lh shrink-0 items-center">
                    <span className={clsx('size-2 rounded-full bg-current', tone === 'neutral' ? 'text-text-faint' : UI_TONE_TEXT[tone])} />
                </span>
                <div className={clsx('min-w-0 grow', daily && 'flex flex-wrap items-baseline justify-between gap-x-3')}>
                    <div className="max-w-full min-w-0 wrap-break-word text-text">{children}</div>
                    {detail !== undefined && detail !== '' && <div className="max-w-full wrap-anywhere text-text-muted">{detail}</div>}
                </div>
            </div>
        </li>
    );
}
