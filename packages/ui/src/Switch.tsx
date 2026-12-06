import { Switch as EngineSwitch, SwitchThumb } from '@ui-sdk/react/switch';
import clsx from 'clsx';
import type { Ref } from 'react';
import { useEngineStyles } from './engine.ts';

export interface SwitchProps {
    checked: boolean;
    onCheckedChange(checked: boolean): void;

    /* The accessible name; the row it sits in usually carries the visible one. */
    label: string;

    disabled?: boolean;
    className?: string;
    ref?: Ref<HTMLButtonElement>;
}

/* On or off, as a switch rather than a checkbox: a setting that takes effect the moment it flips. */
export function Switch({ checked, onCheckedChange, label, disabled, className, ref }: SwitchProps) {
    useEngineStyles();

    return (
        // A span, as it always was, so a switch is no button of the row or form it sits in; the engine handles Space itself.
        <EngineSwitch
            render={<span />}
            ref={ref}
            checked={checked}
            onCheckedChange={(next) => onCheckedChange(next)}
            aria-label={label}
            disabled={disabled}
            className={clsx(
                'relative inline-flex h-5 w-9 shrink-0 rounded-full bg-border-strong p-0.5 transition-colors data-checked:bg-accent dark:not-data-checked:bg-field dark:not-data-checked:inset-ring dark:not-data-checked:inset-ring-field-border data-disabled:opacity-50',
                className
            )}
        >
            <SwitchThumb className="block h-4 w-4 rounded-full bg-thumb shadow-thumb transition-transform data-checked:translate-x-4" />
        </EngineSwitch>
    );
}
