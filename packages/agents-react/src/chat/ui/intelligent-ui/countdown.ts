import { parseUiEventTime } from '@adecore/intelligent-ui';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/* A period up to this long is drawn as blocks a person can count; a longer one as a bar. */
const BLOCKS_UP_TO = 2 * HOUR;
const BLOCK = 10 * MINUTE;

export interface UiCountdown {
    left: { unit: 'days' | 'hours' | 'minutes'; count: number } | 'today' | 'passed';
    /* How far the period is, from 0 to 1; null without a start before the end. */
    share: number | null;
    /* The blocks the period divides into, or null where a bar shows it. */
    blocks: number | null;
}

/* The instant a written time stands for on the reader's clock. A lone time is one of today. */
function instantOf(written: string, now: number): { at: number; wholeDay: boolean } | null {
    const moment = parseUiEventTime(written);

    if (moment === null) {
        return null;
    }

    const { date, kind } = moment;

    if (!moment.written) {
        return { at: date.getTime(), wholeDay: false };
    }

    const today = new Date(now);
    const [year, month, day] =
        kind === 'time' ? [today.getFullYear(), today.getMonth(), today.getDate()] : [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];

    return { at: new Date(year, month, day, date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()).getTime(), wholeDay: kind === 'date' };
}

/* The days between two moments on the calendar, which a clock change makes no shorter or longer. */
function daysBetween(from: number, to: number): number {
    const dayOf = (at: number): number => {
        const date = new Date(at);

        return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    };

    return Math.round((dayOf(to) - dayOf(from)) / (24 * HOUR));
}

function leftUntil(end: { at: number; wholeDay: boolean }, now: number): UiCountdown['left'] {
    const days = daysBetween(now, end.at);
    const ms = end.at - now;

    if (end.wholeDay && days <= 0) {
        return days === 0 ? 'today' : 'passed';
    }

    if (ms <= 0) {
        return 'passed';
    }

    if (end.wholeDay || ms >= 48 * HOUR) {
        return { unit: 'days', count: days };
    }

    return ms >= 2 * HOUR ? { unit: 'hours', count: Math.floor(ms / HOUR) } : { unit: 'minutes', count: Math.ceil(ms / MINUTE) };
}

/* Where `now` stands in a period, or null when its end is no time the catalog takes. */
export function uiCountdown(until: string, from: string | undefined, now: number): UiCountdown | null {
    const end = instantOf(until, now);
    const start = from === undefined ? null : instantOf(from, now);

    if (end === null) {
        return null;
    }

    const left = leftUntil(end, now);
    const span = start === null ? 0 : end.at - start.at;

    if (start === null || span <= 0) {
        return { left, share: null, blocks: null };
    }

    return {
        left,
        share: Math.min(1, Math.max(0, (now - start.at) / span)),
        blocks: span <= BLOCKS_UP_TO ? Math.max(2, Math.round(span / BLOCK)) : null
    };
}
