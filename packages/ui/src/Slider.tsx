import { Slider as EngineSlider, SliderControl, SliderIndicator, SliderThumb, SliderTrack } from '@ui-sdk/react/slider';
import clsx from 'clsx';
import { useId, type Ref } from 'react';
import { useEngineStyles } from './engine.ts';
import { formatFixed } from './format/number.ts';
import { placesOf } from './step-places.ts';

export interface SliderProps {
    value: number;
    onValueChange(value: number): void;

    /* Called once the person lets go: when a drag ends and after a key press. For work that only the last value needs, such as a command to a device. */
    onValueCommitted?(value: number): void;

    min: number;
    max: number;
    step?: number;

    /* Places after the separator, always shown. Defaults to the places `step` is written with. */
    decimals?: number;

    /* Printed right after the number, such as `px` or `%`. */
    unit?: string;

    /* Shown above the track and read as the slider's name. */
    label: string;

    /* False leaves out the label and value above the track; the label then names the thumb. */
    heading?: boolean;

    disabled?: boolean;
    className?: string;
    ref?: Ref<HTMLDivElement>;
}

export function Slider({
    value,
    onValueChange,
    onValueCommitted,
    min,
    max,
    step = 1,
    decimals = placesOf(step),
    unit,
    label,
    heading = true,
    disabled,
    className,
    ref
}: SliderProps) {
    const labelId = useId();
    const reading = formatFixed(value, decimals);
    // Steps add up in floating point, so 0.2 plus 0.1 would arrive as 0.30000000000000004.
    const places = Math.max(placesOf(step), placesOf(min));
    const round = (next: number): number => Number(next.toFixed(places));
    // A tenth of the range for Page Up suits 0 to 1 as well as 0 to 1000.
    const largeStep = Math.max(step, Math.round((max - min) / 10 / step) * step);

    useEngineStyles();

    return (
        <EngineSlider
            ref={ref}
            value={value}
            onValueChange={(next) => onValueChange(round(next))}
            onValueCommit={onValueCommitted === undefined ? undefined : (next) => onValueCommitted(round(next))}
            min={min}
            max={max}
            step={step}
            largeStep={largeStep}
            format={() => `${reading}${unit ?? ''}`}
            disabled={disabled}
            aria-labelledby={heading ? labelId : undefined}
            className={clsx('flex flex-col gap-1 data-disabled:opacity-50', className)}
        >
            {heading && (
                <div className="flex items-baseline justify-between gap-3 text-xs">
                    <span id={labelId} className="min-w-0 truncate text-text">
                        {label}
                    </span>
                    {/* The thumb already says the value through `aria-valuetext`. */}
                    <span aria-hidden className="shrink-0 text-text-muted tabular-nums">
                        {reading}
                        {unit}
                    </span>
                </div>
            )}
            {/* The padding gives the thumb room at either end, outside the track the pointer's position is read along. */}
            <SliderControl className="flex h-5 touch-none items-center px-2 select-none">
                <SliderTrack className="relative h-1 w-full rounded-full bg-border-strong">
                    <SliderIndicator className="rounded-full bg-accent" />
                    <SliderThumb
                        aria-label={heading ? undefined : label}
                        aria-labelledby={heading ? labelId : undefined}
                        className="block size-4 rounded-full bg-thumb shadow-thumb outline-offset-2 outline-accent-on-surface has-focus-visible:outline-2"
                    />
                </SliderTrack>
            </SliderControl>
        </EngineSlider>
    );
}
