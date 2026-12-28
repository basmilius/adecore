import clsx from 'clsx';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode, Ref } from 'react';

/* A button beside a row that acts on its option without picking it, so the list stays open. */
export interface SelectItemAction {
    icon: LucideIcon;

    /* The accessible name of the button, and its tooltip. */
    label: string;

    run(): void;
}

export interface SelectItem<T extends string> {
    value: T;
    label: string;

    /* A second line under the label, for what the choice does. */
    description?: string;

    icon?: ReactNode;
    disabled?: boolean;

    /* A way to try the option before picking it. A pointer reaches it; the keys of the list do not. */
    action?: SelectItemAction;

    /* A line under the row, for an option that stands apart from the ones after it, such as "None". */
    separatorAfter?: boolean;
}

export interface SelectGroup<T extends string> {
    label: string;
    items: SelectItem<T>[];
}

export interface SelectProps<T extends string> {
    value: T | null;
    /* `NoInfer`, so a state setter passed as it is keeps the value's type instead of widening it. */
    onValueChange(value: NoInfer<T>): void;
    items: SelectItem<T>[] | SelectGroup<T>[];

    /* The accessible name of the trigger; the row above it usually carries the visible one. */
    label: string;

    /* What the trigger shows while nothing is picked. */
    placeholder?: string;

    size?: 'sm' | 'md';
    variant?: 'outlined' | 'ghost';
    disabled?: boolean;
    align?: 'start' | 'end';
    truncateValue?: boolean;

    /* A search field above the options: `true` always, a number once the list has at least that many options. */
    searchable?: boolean | number;

    /* What the search field says while it is empty, and its accessible name. */
    searchPlaceholder?: string;

    className?: string;
    ref?: Ref<HTMLButtonElement>;
}

/* `groups` is null for a list without them; `flat` holds every option either way. */
export function optionsOf<T extends string>(items: SelectProps<T>['items']): { groups: SelectGroup<T>[] | null; flat: SelectItem<T>[] } {
    if (!Array.isArray((items[0] as SelectGroup<T> | undefined)?.items)) {
        return { groups: null, flat: items as SelectItem<T>[] };
    }

    const groups = items as SelectGroup<T>[];

    return { groups, flat: groups.flatMap((group) => group.items) };
}

const TRIGGER_SIZE = {
    sm: 'h-7 gap-1 px-2',
    md: 'h-8 gap-1.5 px-2'
} as const;

const TRIGGER_VARIANT = {
    outlined:
        'max-w-56 rounded-lg border border-field-border bg-field text-text hover:bg-surface-hover data-[popup-open]:bg-surface-hover data-disabled:hover:bg-field',
    ghost: 'rounded-md text-text-muted hover:bg-surface-hover hover:text-text data-[popup-open]:bg-surface-active data-[popup-open]:text-text data-disabled:hover:bg-transparent data-disabled:hover:text-text-muted'
} as const;

/* The dimmed look `Switch` and `Button` wear when disabled, so a select that cannot open reads as such. */
const TRIGGER_DISABLED = 'data-disabled:cursor-default data-disabled:opacity-50';

/* The trigger of every select, and of any other picker that stands in a row of selects and has to line up with them. */
export function triggerClassName(size: keyof typeof TRIGGER_SIZE, variant: keyof typeof TRIGGER_VARIANT, className?: string): string {
    return clsx('flex shrink-0 items-center whitespace-nowrap text-xs', TRIGGER_SIZE[size], TRIGGER_VARIANT[variant], TRIGGER_DISABLED, className);
}

/* A description makes the row two lines high; the box keeps the icon on the label's line. */
export function rowClassName(item: SelectItem<string>): string {
    return clsx('menu-item', item.description && 'items-start');
}
