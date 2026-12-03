import {
    Autocomplete,
    AutocompleteContent,
    AutocompleteInput,
    AutocompleteItem,
    AutocompleteList,
    createAutocompleteController
} from '@ui-sdk/react/autocomplete';
import { CommandItem } from '@ui-sdk/react/command';
import clsx from 'clsx';
import type { LucideIcon } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState, type ComponentProps, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { withClass } from '../class-name.ts';
import { changeDetailsOf, placementOf, popupContainer, useRender, useEngineStyles } from '../engine.ts';
import { fieldControlProps, useFieldControl } from '../field-context.ts';
import { Icon } from '../Icon.tsx';
import { Kbd } from '../Kbd.tsx';
import { MENU_LABEL } from '../menu/parts.tsx';
import { mergeRefs } from '../merge-refs.ts';
import { skipBuiltInHandler, type ChangeDetails, type OpenProps, type PartProps, type PopupPlacement } from '../part-props.ts';
import { splitPlacement } from '../placement.ts';
import { PopupSurface } from '../popup-surface.tsx';
import type { Shortcut } from '../shortcut.ts';
import {
    clickHighlightedOnEnter,
    filterSuggestions,
    flatSuggestions,
    GroupItemsContext,
    SUGGESTION_KEY,
    suggestionKey,
    SuggestionsContext,
    textOf,
    useSuggestions,
    type SuggestionFilter,
    type SuggestionItems
} from './suggestions.ts';

/* It takes no room while it has nothing to say. */
const LIST_NOTE = 'text-center text-xs text-text-faint not-empty:px-3 not-empty:py-4';

/** What a field with suggestions holds and shows, shared by `Combobox.Root` and `CommandPalette.Root`. */
export interface SuggestionProps<ItemValue> {
    /* A flat list, or groups of `{ value, items }`. Any object with `items` is a group. */
    items?: SuggestionItems<ItemValue>;

    /* Which items match the text; `null` shows every item, for a list the caller filters itself. */
    filter?: SuggestionFilter<ItemValue>;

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

/* What the popup lines up with: the box around a field with an icon, or else the field. */
const AnchorContext = createContext<{ readonly anchor: HTMLElement | null; set(anchor: HTMLElement | null): void }>({ anchor: null, set: () => {} });

/* The field keeps free text: its suggestions only offer text, and a picked one puts its text in the field. */
export function ComboboxRoot<ItemValue>({
    items,
    filter,
    itemToStringValue,
    value,
    defaultValue,
    onValueChange,
    autoHighlight = false,
    highlightItemOnHover = true,
    onItemHighlighted,
    open,
    defaultOpen,
    onOpenChange,
    children
}: ComboboxRootProps<ItemValue>) {
    const [own, setOwn] = useState(defaultValue ?? '');
    const [shown, setShown] = useState(defaultOpen ?? false);
    const [controller] = useState(createAutocompleteController);
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const list = useRef<HTMLDivElement | null>(null);
    const query = value ?? own;
    const filtered = filterSuggestions(items, query, filter, itemToStringValue);
    const flat = flatSuggestions(filtered);
    const byKey = new Map(flat.map((item) => [suggestionKey(item), item]));
    const first = flat.length === 0 ? null : suggestionKey(flat[0]);

    useEngineStyles();

    // The engine highlights the first match only for a typed query; `always` does so as the list opens too.
    useEffect(() => {
        if (autoHighlight === 'always' && (open ?? shown) && first !== null) {
            controller.highlight(first);
        }
    }, [autoHighlight, open, shown, first, controller]);

    const suggestions = {
        engine: 'autocomplete' as const,
        filtered,
        empty: items !== undefined && flat.length === 0,
        labelOf: (item: unknown) => textOf(item as ItemValue, itemToStringValue),
        highlightItemOnHover,
        list
    };

    return (
        <SuggestionsContext value={suggestions}>
            <AnchorContext value={{ anchor, set: setAnchor }}>
                <Autocomplete
                    controller={controller}
                    value={query}
                    onValueChange={(next, details) => {
                        setOwn(next);
                        onValueChange?.(next, changeDetailsOf(details));
                    }}
                    open={open}
                    defaultOpen={defaultOpen}
                    onOpenChange={(next, details) => {
                        setShown(next);
                        onOpenChange?.(next, changeDetailsOf(details));
                    }}
                    filter={false}
                    autoHighlight={autoHighlight !== false}
                    onHighlight={(key) => onItemHighlighted?.(key === null ? undefined : byKey.get(key))}
                >
                    {children}
                </Autocomplete>
            </AnchorContext>
        </SuggestionsContext>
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

export function ComboboxInput({ size = 'md', mono = false, variant = 'field', icon, className, id, onKeyDown, ...props }: ComboboxInputProps) {
    const field = useFieldControl();
    const { list } = useSuggestions();
    const setAnchor = useContext(AnchorContext).set;
    const small = size === 'sm';
    const bare = variant === 'bare';
    // The engine holds the field's text itself, from the root.
    const control = { ...fieldControlProps(field, id), ...props, onKeyDown: clickHighlightedOnEnter(() => list.current, onKeyDown) } as ComponentProps<
        typeof AutocompleteInput
    >;

    if (icon === undefined) {
        return (
            <AutocompleteInput {...control} className={clsx('field', small && 'field-sm', bare && 'field-bare', mono && 'font-mono text-code', className)} />
        );
    }

    // The popup lines up with the box around the icon and the field, so a list under it is as wide as the whole box.
    return (
        <div ref={(element) => setAnchor(element)} className={clsx('field relative flex p-0', small && 'field-sm', bare && 'field-bare', className)}>
            <Icon
                icon={icon}
                size={small ? 12 : 14}
                className={clsx('pointer-events-none absolute top-1/2 -translate-y-1/2 text-text-faint', small ? 'left-2' : 'left-2.5')}
            />
            <AutocompleteInput
                {...control}
                className={clsx(
                    'min-w-0 flex-1 bg-transparent outline-none placeholder:text-text-faint',
                    small ? 'pr-2 pl-7' : 'pr-2.5 pl-8',
                    mono && 'font-mono text-code'
                )}
            />
        </div>
    );
}

export type ComboboxPopupProps = PartProps<'div'> & PopupPlacement;

export function ComboboxPopup({ side = 'bottom', align = 'start', sideOffset = 6, className, render, ...props }: ComboboxPopupProps) {
    const [placement, popupProps] = splitPlacement(props);
    const { anchor } = useContext(AnchorContext);

    return (
        <AutocompleteContent
            {...placementOf({ ...placement, anchor: placement.anchor ?? anchor, side, align, sideOffset })}
            container={popupContainer()}
            className={withClass('menu-popup min-w-(--anchor-width)', className)}
            render={(engineProps, state) => <PopupSurface {...engineProps} open={state.open} tag="div" callerRender={render} state={state} layer scrollbars />}
            {...popupProps}
        />
    );
}

/* A list's rows, or a function that draws the row of each item (or group) the field still shows. */
export type ComboboxListProps = Omit<PartProps<'div'>, 'children'> & {
    children?: ReactNode | ((item: any, index: number) => ReactNode);
};

/* Each item, or group, the field still shows, drawn by the caller's function. */
export function SuggestionRows({ children }: { children: ComboboxListProps['children'] }): ReactNode {
    const { filtered } = useSuggestions();

    if (typeof children !== 'function') {
        return children;
    }

    return filtered.map((entry, index) => children(entry, index));
}

export function ComboboxList({ ref, children, ...props }: ComboboxListProps) {
    const { t } = useTranslation('ui');
    const { list } = useSuggestions();

    return (
        <AutocompleteList ref={mergeRefs(ref, list)} aria-label={t('combobox.suggestions')} {...props}>
            <SuggestionRows>{children}</SuggestionRows>
        </AutocompleteList>
    );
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

/* Enter clicks the row, so a modifier held with Enter is read in the field's `onKeyDown` instead. */
export function ComboboxItem({
    value,
    icon,
    hint,
    description,
    trailing,
    shortcut,
    unstyled = false,
    className,
    children,
    onMouseDown,
    onPointerMove,
    ...props
}: ComboboxItemProps) {
    const { engine, labelOf, highlightItemOnHover } = useSuggestions();
    // Both engines take the same props for a row.
    const Item = (engine === 'command' ? CommandItem : AutocompleteItem) as typeof AutocompleteItem;

    const key = suggestionKey(value);

    const rowProps = {
        value: key,
        label: labelOf(value) || undefined,
        [SUGGESTION_KEY]: key,
        // A press on a row keeps the caret in the field.
        onMouseDown: (event: MouseEvent<HTMLDivElement>) => {
            onMouseDown?.(event);
            event.preventDefault();
        },
        onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
            onPointerMove?.(event);

            if (!highlightItemOnHover) {
                skipBuiltInHandler(event);
            }
        },
        ...props
    };

    if (unstyled) {
        return (
            <Item className={className} {...rowProps}>
                {children}
            </Item>
        );
    }

    const label = <span className="min-w-0 truncate">{children}</span>;

    return (
        <Item className={withClass(clsx('menu-item', description !== undefined && 'items-start'), className)} {...rowProps}>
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
        </Item>
    );
}

export type ComboboxGroupProps = PartProps<'div'> & {
    /* The items of the group, which its `Combobox.Collection` draws. */
    items?: readonly unknown[];
};

/* A group is named by its `Combobox.GroupLabel`. */
const GroupLabelIdContext = createContext<string | undefined>(undefined);

export function ComboboxGroup({ items = [], render, ref, children, ...props }: ComboboxGroupProps) {
    const labelId = useId();
    const group = useRender({ render, ref, defaultTagName: 'div', props: { role: 'group', 'aria-labelledby': labelId, ...props, children } });

    return (
        <GroupItemsContext value={items}>
            <GroupLabelIdContext value={labelId}>{group}</GroupLabelIdContext>
        </GroupItemsContext>
    );
}

export function ComboboxGroupLabel({ className, render, ref, ...props }: PartProps<'div'>) {
    const id = useContext(GroupLabelIdContext);

    return useRender({ render, ref, defaultTagName: 'div', props: { id, ...props, className: withClass(MENU_LABEL, className) } });
}

export interface ComboboxCollectionProps {
    children(item: any, index: number): ReactNode;
}

/* Draws a row for each item of the group around it that the field still shows. */
export function ComboboxCollection({ children }: ComboboxCollectionProps) {
    const items = useContext(GroupItemsContext);

    return items.map((item, index) => children(item, index));
}

/* Its children show only while the list has no rows. Needs `items` on the root. */
export function ComboboxEmpty({ className, render, ref, children, ...props }: PartProps<'div'>) {
    const { empty } = useSuggestions();

    return useRender({
        render,
        ref,
        defaultTagName: 'div',
        props: { role: 'status', 'aria-live': 'polite', ...props, className: withClass(LIST_NOTE, className), children: empty ? children : null }
    });
}

/* Read out as it changes. It stays mounted; only its children come and go. */
export function ComboboxStatus({ className, render, ref, ...props }: PartProps<'div'>) {
    return useRender({
        render,
        ref,
        defaultTagName: 'div',
        props: { role: 'status', 'aria-live': 'polite', ...props, className: withClass(LIST_NOTE, className) }
    });
}
