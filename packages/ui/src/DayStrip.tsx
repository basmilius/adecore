import clsx from 'clsx';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './Button.tsx';
import { addDays, dateOfDay, daysBetween, daysFrom, startOfWeek } from './day-strip.ts';
import { formatDateTime } from './format/datetime.ts';
import { useFormatLocale } from './format/locale.ts';

/* How many days stand beside each other. */
const IN_VIEW = 7;

/* A press that moves less than this is a click on a day. */
const DRAG_START = 4;

/* How long the browser takes to scroll a dropped strip to a whole day; snapping before that would jump. */
const SETTLE_MS = 320;

const WEEKDAY: Intl.DateTimeFormatOptions = { weekday: 'short', timeZone: 'UTC' };
const DAY: Intl.DateTimeFormatOptions = { day: 'numeric', timeZone: 'UTC' };
const WHOLE_DAY: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' };
const MONTH: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric', timeZone: 'UTC' };

const MARK = { needsYou: 'bg-status-needs-you', error: 'bg-status-error', accent: 'bg-accent' } as const;

const STEPS: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1, PageUp: -IN_VIEW, PageDown: IN_VIEW };

export interface DayMark {
    tone: keyof typeof MARK;

    /* What the dot means, which a screen reader hears after the day. */
    label: string;
}

export interface DayStripProps {
    /* Every day is written `2027-01-04`, in the zone the caller counts days in. */
    value: string;
    onValueChange(day: string): void;
    today: string;
    min: string;
    max: string;
    label: string;

    /* At most one dot per day, by day. */
    marks?: Readonly<Record<string, DayMark>>;

    /* The first and the last day in view, for a list that loads as a person goes back. */
    onVisibleChange?(first: string, last: string): void;

    className?: string;
    ref?: Ref<HTMLDivElement>;
}

/* A row of days a person scrolls, drags or walks with the arrows, seven in view, with the month over it and a way back to today. */
export function DayStrip({ value, onValueChange, today, min, max, label, marks, onVisibleChange, className, ref }: DayStripProps) {
    const { t } = useTranslation('ui');
    const locale = useFormatLocale();
    const scroller = useRef<HTMLDivElement>(null);
    const drag = useRef<{ from: number; left: number; moved: boolean } | null>(null);
    const settling = useRef(0);

    /* The first day a smooth scroll is on its way to. What is in view only follows it. */
    const heading = useRef<string | null>(null);
    const [first, setFirst] = useState(() => within(startOfWeek(value, locale), min, max));
    const last = addDays(first, IN_VIEW - 1);
    const todayInView = first <= today && today <= last;

    const cellWidth = (): number => (scroller.current?.firstElementChild as HTMLElement | null)?.getBoundingClientRect().width ?? 0;

    const scrollToWeek = (day: string, smooth: boolean): void => {
        const week = within(startOfWeek(day, locale), min, max);
        heading.current = smooth ? week : null;
        const left = daysFrom(min, week) * cellWidth();
        scroller.current?.scrollTo({ left, behavior: smooth && !reducedMotion() ? 'smooth' : 'instant' });
    };

    const showValue = useEffectEvent((smooth: boolean): void => {
        const ends = heading.current ?? first;

        if (!smooth || [first, ends].some((from) => value < from || value > addDays(from, IN_VIEW - 1))) {
            scrollToWeek(value, smooth);
        }
    });

    const mounted = useRef(false);

    useLayoutEffect(() => {
        showValue(mounted.current);
        mounted.current = true;
    }, [value]);

    const keepPlace = useEffectEvent((): void => {
        // In braces, since a browser may hand back a promise and React would take that for a cleanup.
        scroller.current?.scrollTo({ left: daysFrom(min, first) * cellWidth(), behavior: 'instant' });
    });

    // At midnight the days may move on by one, and the strip with them.
    useLayoutEffect(() => keepPlace(), [min]);

    const reportVisible = useEffectEvent((): void => onVisibleChange?.(first, last));

    useEffect(() => reportVisible(), [first]);

    useEffect(() => () => window.clearTimeout(settling.current), []);

    const onScroll = (): void => {
        const width = cellWidth();

        if (width > 0) {
            setFirst(within(addDays(min, Math.round(scroller.current!.scrollLeft / width)), min, max));
        }
    };

    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
        const step = STEPS[event.key];

        if (step === undefined) {
            return;
        }

        event.preventDefault();
        const next = within(addDays(value, step), min, max);
        onValueChange(next);
        scroller.current?.querySelector<HTMLElement>(`[data-day="${next}"]`)?.focus({ preventScroll: true });
    };

    // A finger scrolls the strip itself; a mouse without a wheel that goes sideways has only this.
    const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
        if (event.pointerType === 'mouse' && event.button === 0) {
            heading.current = null;
            drag.current = { from: event.clientX, left: event.currentTarget.scrollLeft, moved: false };
        }
    };

    const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
        const held = drag.current;

        if (held === null) {
            return;
        }

        // Let go outside the strip before it had the pointer, which it never heard.
        if ((event.buttons & 1) === 0) {
            onPointerEnd(event);

            return;
        }

        const moved = event.clientX - held.from;

        if (!held.moved && Math.abs(moved) > DRAG_START) {
            held.moved = true;
            window.clearTimeout(settling.current);
            event.currentTarget.setAttribute('data-dragging', '');
            // From here the strip has the pointer, so letting go over a day is no click on it.
            event.currentTarget.setPointerCapture(event.pointerId);
        }

        if (held.moved) {
            event.currentTarget.scrollLeft = held.left - moved;
        }
    };

    const onPointerEnd = (event: PointerEvent<HTMLDivElement>): void => {
        const strip = event.currentTarget;
        const held = drag.current;
        drag.current = null;

        if (!held?.moved) {
            return;
        }

        const width = cellWidth();

        if (width > 0) {
            strip.scrollTo({ left: Math.round(strip.scrollLeft / width) * width, behavior: reducedMotion() ? 'instant' : 'smooth' });
        }

        settling.current = window.setTimeout(() => strip.removeAttribute('data-dragging'), SETTLE_MS);
    };

    return (
        <div ref={ref} className={clsx('flex min-w-0 flex-col', className)}>
            <div className="flex h-8 shrink-0 items-center gap-2 pr-1 pl-2">
                <span className="min-w-0 grow truncate text-sm font-semibold text-text">
                    <Month day={addDays(first, 3)} />
                </span>
                {!(todayInView && value === today) && (
                    <Button
                        size="sm"
                        onClick={() => {
                            onValueChange(today);
                            scrollToWeek(today, true);
                        }}
                    >
                        {t('dayStrip.today')}
                    </Button>
                )}
            </div>
            <div
                ref={scroller}
                role="radiogroup"
                aria-label={label}
                className="day-strip"
                onScroll={onScroll}
                onScrollEnd={() => {
                    heading.current = null;
                }}
                onKeyDown={onKeyDown}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerEnd}
                onPointerCancel={onPointerEnd}
                onLostPointerCapture={onPointerEnd}
            >
                {daysBetween(min, max).map((day) => (
                    <DayCell
                        key={day}
                        day={day}
                        picked={day === value}
                        stop={day === within(value, min, max)}
                        today={today}
                        mark={marks?.[day]}
                        onPick={onValueChange}
                    />
                ))}
            </div>
        </div>
    );
}

function Month({ day }: { readonly day: string }) {
    // The formatter reads the language from a module, not from an input, so a compiled render would keep its first words.
    'use no memo';
    useFormatLocale();

    return formatDateTime(dateOfDay(day), MONTH);
}

interface DayCellProps {
    readonly day: string;
    readonly picked: boolean;

    /* The one day Tab stops at, also while the picked one is out of range. */
    readonly stop: boolean;
    readonly today: string;
    readonly mark: DayMark | undefined;
    onPick(day: string): void;
}

function DayCell({ day, picked, stop, today, mark, onPick }: DayCellProps) {
    const { t } = useTranslation('ui');
    const date = dateOfDay(day);
    const name = [formatDateTime(date, WHOLE_DAY), day === today ? t('dayStrip.today') : undefined, mark?.label].filter((part) => part !== undefined);

    return (
        <button
            type="button"
            role="radio"
            aria-checked={picked}
            aria-label={name.join(', ')}
            tabIndex={stop ? 0 : -1}
            data-day={day}
            className={clsx('day-strip-day', picked ? 'bg-surface-active' : 'hover:bg-surface-hover')}
            onClick={() => onPick(day)}
        >
            <span className="text-2xs text-text-muted">{formatDateTime(date, WEEKDAY)}</span>
            <span
                className={clsx(
                    'text-sm font-medium tabular-nums',
                    day === today ? 'text-accent-on-surface' : day < today && !picked ? 'text-text-muted' : 'text-text'
                )}
            >
                {formatDateTime(date, DAY)}
            </span>
            <span className={clsx('mt-0.5 size-1.5 rounded-full', mark !== undefined && MARK[mark.tone])} />
        </button>
    );
}

function within(day: string, min: string, max: string): string {
    return day < min ? min : day > max ? max : day;
}

function reducedMotion(): boolean {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
