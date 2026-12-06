import { Checkbox as EngineCheckbox, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import clsx from 'clsx';
import { Check, Minus } from 'lucide-react';
import type { Ref } from 'react';
import { useEngineStyles } from './engine.ts';
import { Icon } from './Icon.tsx';

export interface CheckboxProps {
    checked: boolean;
    onCheckedChange(checked: boolean): void;

    /* The accessible name; a `<label>` around the box and its text usually carries the visible one. */
    label: string;

    /* Some of the items it stands for are picked and some are not, as on a box that picks every row of a list. */
    indeterminate?: boolean;

    disabled?: boolean;
    className?: string;
    ref?: Ref<HTMLButtonElement>;
}

/* Picked or not, as one item out of a list or an option that waits for a Save button. */
export function Checkbox({ checked, onCheckedChange, label, indeterminate = false, disabled, className, ref }: CheckboxProps) {
    useEngineStyles();

    return (
        // A span, as it always was, so a box is no button of the row or form it sits in; the engine handles Space itself.
        <EngineCheckbox
            render={<span />}
            ref={ref}
            checked={indeterminate ? 'indeterminate' : checked}
            // A press on a box that shows some picked picks them all.
            onCheckedChange={(next) => onCheckedChange(next === true)}
            aria-label={label}
            disabled={disabled}
            className={clsx(
                'flex size-4 shrink-0 items-center justify-center rounded-sm border border-field-border bg-field text-accent-text transition-colors',
                'data-checked:border-accent data-checked:bg-accent data-indeterminate:border-accent data-indeterminate:bg-accent data-disabled:opacity-50',
                className
            )}
        >
            <CheckboxIndicator>
                <Icon icon={indeterminate ? Minus : Check} size={12} />
            </CheckboxIndicator>
        </EngineCheckbox>
    );
}
