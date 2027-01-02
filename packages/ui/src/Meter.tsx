import clsx from 'clsx';
import type { Ref } from 'react';

export interface MeterProps {
    /* In the unit of `min` and `max`, held to them. Null draws an empty track, for a level not measured yet. */
    value: number | null;

    min?: number;
    max?: number;

    /* Drawn as lines across the track, such as a target or a limit. */
    marks?: readonly number[];

    label: string;

    /* The value in words for a screen reader, such as "-18.2 LUFS". Left out, it reads the number. */
    valueText?: string;

    /* The height of the track. */
    size?: 'sm' | 'md' | 'lg';

    /* Any CSS color for the fill, in place of the accent. */
    color?: string;

    className?: string;

    ref?: Ref<HTMLDivElement>;
}

const HEIGHTS: Readonly<Record<NonNullable<MeterProps['size']>, string>> = { sm: 'h-1', md: 'h-1.5', lg: 'h-2.5' };

export function Meter({ value, min = 0, max = 100, marks = [], label, valueText, size = 'md', color, className, ref }: MeterProps) {
    const fractionOf = (level: number): number => (max > min ? Math.min(1, Math.max(0, (level - min) / (max - min))) : 0);

    return (
        <div
            ref={ref}
            role="meter"
            aria-label={label}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={value === null ? min : Math.min(max, Math.max(min, value))}
            aria-valuetext={valueText}
            className={clsx('relative rounded-full bg-track', HEIGHTS[size], className)}
        >
            {/* No transition on the width: a level that updates many times a second would lag and blur. */}
            {value !== null && (
                <span className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${fractionOf(value) * 100}%`, backgroundColor: color }} />
            )}
            {marks.map((mark) => (
                <span
                    key={mark}
                    className={clsx('absolute -inset-y-0.5', size === 'lg' ? '-ml-px w-0.5 bg-text' : 'w-px bg-text-muted')}
                    style={{ left: `${fractionOf(mark) * 100}%` }}
                />
            ))}
        </div>
    );
}
