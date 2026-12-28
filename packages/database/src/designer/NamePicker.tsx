import { Button } from '@adecore/ui';
import { formatNumber } from '@adecore/ui/format';
import clsx from 'clsx';
import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';

export interface NameOption {
    /* What a pick is stored as. */
    readonly value: string;
    readonly name: string;
}

interface NamePickerProps {
    options: readonly NameOption[];
    /* The values picked, in the order they were picked. For a key that order is the order of its columns. */
    value: readonly string[];
    onToggle(value: string): void;
    label: string;
    disabled?: boolean;
    className?: string;
    ref?: Ref<HTMLDivElement>;
}

/* Picks some of a few names, such as the columns of an index, and numbers the picks once there is more than one. */
export function NamePicker({ options, value, onToggle, label, disabled = false, className, ref }: NamePickerProps) {
    const { t } = useTranslation('database');

    return (
        <div ref={ref} role="group" aria-label={label} className={clsx('flex flex-wrap items-center gap-1', className)}>
            {options.length === 0 && <span className="text-xs text-text-faint">{t('designer.noColumnsToPick')}</span>}
            {options.map((option) => {
                const position = value.indexOf(option.value);

                return (
                    <Button
                        key={option.value}
                        size="xs"
                        variant={position < 0 ? 'ghost' : 'secondary'}
                        aria-pressed={position >= 0}
                        disabled={disabled}
                        onClick={() => onToggle(option.value)}
                    >
                        {position >= 0 && value.length > 1 && <span className="text-text-faint">{formatNumber(position + 1)}</span>}
                        {option.name}
                    </Button>
                );
            })}
        </div>
    );
}
