import { Autocomplete } from '@base-ui/react/autocomplete';
import clsx from 'clsx';
import type { LucideIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { withClass } from '../class-name.ts';
import { fieldControlProps, useFieldControl } from '../field-context.ts';
import { Icon } from '../Icon.tsx';
import { Kbd } from '../Kbd.tsx';
import { MENU_LABEL } from '../menu/parts.tsx';
import { mergeRefs } from '../merge-refs.ts';
import { changeDetails, type ChangeDetails, type OpenProps, type PartProps, type PopupPlacement } from '../part-props.ts';
import { splitPlacement } from '../placement.ts';
import { renderPositioner } from '../popup-layer.ts';
import type { Shortcut } from '../shortcut.ts';
import { useOverlayScrollbars } from '../useOverlayScrollbars.tsx';

/* It takes no room while it has nothing to say. */
const LIST_NOTE = 'text-center text-xs text-text-faint not-empty:px-3 not-empty:py-4';

/** What a field with suggestions holds and shows, shared by `Combobox.Root` and `CommandPalette.Root`. */
export interface SuggestionProps<ItemValue> {
    /* A flat list, or groups of `{ value, items }`. Any object with `items` is a group. */
    items?: readonly ItemValue[] | readonly { readonly items: readonly ItemValue[] }[];

    /* Which items match the text; `null` shows every item, for a list the caller filters itself. */
    filter?: ((item: ItemValue, query: string) => boolean) | null;

    /* The text of an item, which the default filter matches and a picked item puts in the field. */
    itemToStringValue?(item: ItemValue): string;

    /* The text in the field. */
    value?: string;
    defaultValue?: string;
    onValueChange?(value: string, details: ChangeDetails): void;

    /* Highlights the first match while the person types; `always` also when the list opens. */
    autoHighlight?: boolean | 'always';

    /* Off for a list whose rows highlight only from the keys. */
    highlightItemOnHover?: boolean;

    onItemHighlighted?(item: ItemValue | undefined): void;
    children?: ReactNode;
}

export type ComboboxRootProps<ItemValue> = SuggestionProps<ItemValue> & Omit<OpenProps, 'children'>;

/* The field keeps free text: Base UI's autocomplete, whose suggestions only offer text, rather than its combobox, which holds a value. */
export function ComboboxRoot<ItemValue>({ items, onValueChange, onOpenChange, ...props }: ComboboxRootProps<ItemValue>) {
    // Its props take a flat list or groups; only its overloads split the two, which a generic caller cannot pick between.
    return (
        <Autocomplete.Root<ItemValue>
            {...props}
            items={items as readonly ItemValue[] | undefined}
            onValueChange={(value, details) => onValueChange?.(value, changeDetails(details))}
            onOpenChange={(open, details) => onOpenChange?.(open, changeDetails(details))}
        />
    );
}

export type ComboboxInputProps = Omit<PartProps<'input'>, 'size' | 'className'> & {
    className?: string;

    /* The heights of `Input`. */
    size?: 'md' | 'sm';

    mono?: boolean;

    /* Drawn in front of the text. `className` then goes to the box around the icon and the input; `ref` stays on the input. */
    icon?: LucideIcon;

    /* The variants of `Input`. */
    variant?: 'field' | 'bare';
};

export function ComboboxInput({ size = 'md', mono = false, variant = 'field', icon, className, id, ...props }: ComboboxInputProps) {
    const field = useFieldControl();
    const small = size === 'sm';
    const bare = variant === 'bare';
    const control = { ...fieldControlProps(field, id), ...props };

    if (icon === undefined) {
        return (
            <Autocomplete.Input {...control} className={clsx('field', small && 'field-sm', bare && 'field-bare', mono && 'font-mono text-code', className)} />
        );
    }

    // The group is what the popup lines up with, so a list under a field with an icon is as wide as the whole box.
    return (
        <Autocomplete.InputGroup className={clsx('field relative flex p-0', small && 'field-sm', bare && 'field-bare', className)}>
            <Icon
                icon={icon}
                size={small ? 12 : 14}
                className={clsx('pointer-events-none absolute top-1/2 -translate-y-1/2 text-text-faint', small ? 'left-2' : 'left-2.5')}
            />
            <Autocomplete.Input
                {...control}
                className={clsx(
                    'min-w-0 flex-1 bg-transparent outline-none placeholder:text-text-faint',
                    small ? 'pr-2 pl-7' : 'pr-2.5 pl-8',
                    mono && 'font-mono text-code'
                )}
            />
        </Autocomplete.InputGroup>
    );
}

export type ComboboxPopupProps = PartProps<'div'> & PopupPlacement;

export function ComboboxPopup({ side = 'bottom', align = 'start', sideOffset = 6, className, ref, ...props }: ComboboxPopupProps) {
    const [placement, popupProps] = splitPlacement(props);
    const [popup, setPopup] = useState<HTMLDivElement | null>(null);
    const scrollbars = useOverlayScrollbars(popup);

    return (
        <Autocomplete.Portal>
            <Autocomplete.Positioner className="popup-positioner" render={renderPositioner} {...placement} side={side} align={align} sideOffset={sideOffset}>
                <Autocomplete.Popup ref={mergeRefs(setPopup, ref)} className={withClass('menu-popup min-w-(--anchor-width)', className)} {...popupProps} />
                {scrollbars}
            </Autocomplete.Positioner>
        </Autocomplete.Portal>
    );
}

/* A list's rows, or a function that draws the row of each item (or group) the field still shows. */
export type ComboboxListProps = Omit<PartProps<'div'>, 'children'> & {
    children?: ReactNode | ((item: any, index: number) => ReactNode);
};

export function ComboboxList(props: ComboboxListProps) {
    const { t } = useTranslation('ui');

    return <Autocomplete.List aria-label={t('combobox.suggestions')} {...props} />;
}

export type ComboboxItemProps = PartProps<'div'> & {
    value?: unknown;
    disabled?: boolean;

    /* Its place among every item, for a list that draws only the rows in view. */
    index?: number;

    icon?: ReactNode;

    /* The first to give way when the row is narrow. */
    hint?: ReactNode;

    description?: ReactNode;

    /* Before the shortcut. */
    trailing?: ReactNode;

    shortcut?: Shortcut;

    /* Keeps only what makes it an option, for a row that lays out itself. */
    unstyled?: boolean;
};

/* Base UI clicks the row for Enter, so a modifier held with Enter is read in the field's `onKeyDown` instead. */
export function ComboboxItem({ icon, hint, description, trailing, shortcut, unstyled = false, className, children, ...props }: ComboboxItemProps) {
    if (unstyled) {
        return (
            <Autocomplete.Item className={className} {...props}>
                {children}
            </Autocomplete.Item>
        );
    }

    const label = <span className="min-w-0 truncate">{children}</span>;

    return (
        <Autocomplete.Item className={withClass(clsx('menu-item', description !== undefined && 'items-start'), className)} {...props}>
            {icon !== undefined && <span className="flex h-lh shrink-0 items-center text-text-faint">{icon}</span>}
            {description === undefined ? (
                label
            ) : (
                <span className="flex min-w-0 flex-col">
                    {label}
                    <span className="truncate text-xs text-text-faint">{description}</span>
                </span>
            )}
            {hint !== undefined && <span className="min-w-0 shrink-1000 truncate text-xs/[inherit] text-text-faint">{hint}</span>}
            {(trailing !== undefined || shortcut !== undefined) && (
                <span className="ml-auto flex h-lh shrink-0 items-center gap-2 pl-3">
                    {trailing}
                    {shortcut !== undefined && <Kbd shortcut={shortcut} />}
                </span>
            )}
        </Autocomplete.Item>
    );
}

export type ComboboxGroupProps = PartProps<'div'> & {
    /* The items of the group, which its `Combobox.Collection` draws. */
    items?: readonly unknown[];
};

export function ComboboxGroup(props: ComboboxGroupProps) {
    return <Autocomplete.Group {...props} />;
}

export function ComboboxGroupLabel({ className, ...props }: PartProps<'div'>) {
    return <Autocomplete.GroupLabel className={withClass(MENU_LABEL, className)} {...props} />;
}

export interface ComboboxCollectionProps {
    children(item: any, index: number): ReactNode;
}

/* Draws a row for each item of the group around it that the field still shows. */
export function ComboboxCollection(props: ComboboxCollectionProps) {
    return <Autocomplete.Collection {...props} />;
}

/* Its children show only while the list has no rows. Needs `items` on the root. */
export function ComboboxEmpty({ className, ...props }: PartProps<'div'>) {
    return <Autocomplete.Empty className={withClass(LIST_NOTE, className)} {...props} />;
}

/* Read out as it changes. It stays mounted; only its children come and go. */
export function ComboboxStatus({ className, ...props }: PartProps<'div'>) {
    return <Autocomplete.Status className={withClass(LIST_NOTE, className)} {...props} />;
}
