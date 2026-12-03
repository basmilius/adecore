import {
    Select as EngineSelect,
    SelectContent,
    SelectGroup,
    SelectGroupLabel,
    SelectItem as EngineItem,
    SelectList,
    SelectTrigger
} from '@ui-sdk/react/select';
import clsx from 'clsx';
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { popupContainer, useEngineStyles } from './engine.ts';
import { Icon } from './Icon.tsx';
import { MENU_LABEL } from './menu/parts.tsx';
import { PopupSurface } from './popup-surface.tsx';
import { RowContent, RowFrame } from './select-row.tsx';
import {
    isGroup,
    rowClassName,
    selectTriggerRender,
    triggerClassName,
    type SelectGroup as Group,
    type SelectItem,
    type SelectItemAction,
    type SelectProps
} from './select-shared.ts';
import { SelectSearch } from './SelectSearch.tsx';
import { useOverlayScrollbars } from './useOverlayScrollbars.tsx';

export type { Group as SelectGroup, SelectItem, SelectItemAction };

function Row<T extends string>({ item, picked }: { item: SelectItem<T>; picked: boolean }) {
    return (
        <RowFrame item={item}>
            <EngineItem className={rowClassName(item)} value={item.value} label={item.label} disabled={item.disabled}>
                <RowContent item={item} picked={picked} text={<span>{item.label}</span>} />
            </EngineItem>
        </RowFrame>
    );
}

/* A long list can ask for a search field, which brings the same trigger and rows. */
export function Select<T extends string>(props: SelectProps<T>) {
    const { searchable, items } = props;
    const count = items.length > 0 && isGroup(items[0]!) ? (items as Group<T>[]).reduce((sum, group) => sum + group.items.length, 0) : items.length;
    const search = searchable === true || (typeof searchable === 'number' && count >= searchable);

    return search ? <SelectSearch {...props} /> : <PlainSelect {...props} />;
}

function PlainSelect<T extends string>({
    value,
    onValueChange,
    items,
    label,
    placeholder,
    size = 'md',
    variant = 'outlined',
    disabled,
    align = 'start',
    truncateValue = true,
    className,
    ref
}: SelectProps<T>) {
    const { t } = useTranslation('ui');
    const groups = items.length > 0 && isGroup(items[0]!) ? (items as Group<T>[]) : null;
    const flat = groups ? groups.flatMap((group) => group.items) : (items as SelectItem<T>[]);
    const selected = flat.find((item) => item.value === value) ?? null;
    const [list, setList] = useState<HTMLDivElement | null>(null);
    const scrollbars = useOverlayScrollbars(list);

    useEngineStyles();

    return (
        <EngineSelect<T>
            items={flat.map((item) => ({ value: item.value, label: item.label }))}
            value={value}
            disabled={disabled}
            onValueChange={(next) => {
                if (next !== null) {
                    onValueChange(next);
                }
            }}
        >
            <SelectTrigger ref={ref} aria-label={label} className={triggerClassName(size, variant, className)} render={selectTriggerRender}>
                {selected?.icon}
                <span className={clsx(truncateValue && 'truncate')}>{selected?.label ?? placeholder ?? t('action.select')}</span>
                <span className="ml-auto flex shrink-0 pl-1">
                    <Icon icon={ChevronDown} size={14} />
                </span>
            </SelectTrigger>
            <SelectContent
                side="bottom"
                align={align}
                sideOffset={6}
                alignItemWithTrigger={false}
                container={popupContainer()}
                className="menu-popup"
                render={(engineProps, state) => <PopupSurface {...engineProps} open={state.open} tag="div" state={state} layer scrollbars={false} />}
            >
                {/* The list takes the popup's side padding as its own: a separator reaches into it, and outside the list's box it would make the list scroll sideways. */}
                <div className="relative -mx-1 flex min-h-0 flex-col">
                    <SelectList ref={setList} className="max-h-80 overflow-auto px-1">
                        {groups
                            ? groups.map((group) => (
                                  <SelectGroup key={group.label}>
                                      <SelectGroupLabel className={MENU_LABEL}>{group.label}</SelectGroupLabel>
                                      {group.items.map((item) => (
                                          <Row key={item.value} item={item} picked={item.value === value} />
                                      ))}
                                  </SelectGroup>
                              ))
                            : flat.map((item) => <Row key={item.value} item={item} picked={item.value === value} />)}
                    </SelectList>
                    {scrollbars}
                </div>
            </SelectContent>
        </EngineSelect>
    );
}
