import {
    Select as EngineSelect,
    SelectContent,
    SelectEmpty,
    SelectGroup as EngineGroup,
    SelectGroupLabel,
    SelectInput,
    SelectItem as EngineItem,
    SelectList,
    SelectTrigger
} from '@ui-sdk/react/select';
import clsx from 'clsx';
import { ChevronDown, Search } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { popupContainer, useEngineStyles } from './engine.ts';
import { Icon } from './Icon.tsx';
import { MENU_LABEL } from './menu/parts.tsx';
import { PopupSurface } from './popup-surface.tsx';
import { RowContent, RowFrame } from './select-row.tsx';
import { isGroup, rowClassName, selectTriggerRender, triggerClassName, type SelectGroup, type SelectItem, type SelectProps } from './select-shared.ts';
import { useOverlayScrollbars } from './useOverlayScrollbars.tsx';

/* The `Select` with a search field on top of its options, for lists too long to scan. The field filters the rows by their labels. */
export function SelectSearch<T extends string>({
    value,
    onValueChange,
    items,
    label,
    placeholder,
    searchPlaceholder,
    size = 'md',
    variant = 'outlined',
    disabled,
    align = 'start',
    truncateValue = true,
    className,
    ref
}: SelectProps<T>) {
    const { t } = useTranslation('ui');
    const [query, setQuery] = useState('');
    const groups = items.length > 0 && isGroup(items[0]!) ? (items as SelectGroup<T>[]) : null;
    const flat = groups ? groups.flatMap((group) => group.items) : (items as SelectItem<T>[]);
    const selected = value === null ? null : (flat.find((item) => item.value === value) ?? null);
    const searchLabel = searchPlaceholder ?? t('select.search');
    const [list, setList] = useState<HTMLDivElement | null>(null);
    const scrollbars = useOverlayScrollbars(list);

    useEngineStyles();

    const renderRow = (item: SelectItem<T>) => (
        <RowFrame key={item.value} item={item}>
            <EngineItem className={rowClassName(item)} value={item.value} label={item.label} disabled={item.disabled}>
                <RowContent item={item} picked={item.value === value} text={<span className="truncate">{item.label}</span>} />
            </EngineItem>
        </RowFrame>
    );

    return (
        <EngineSelect<T>
            items={flat.map((item) => ({ value: item.value, label: item.label }))}
            value={value}
            disabled={disabled}
            query={query}
            onQueryChange={setQuery}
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
                className="menu-popup flex max-h-96 flex-col"
                render={(engineProps, state) => <PopupSurface {...engineProps} open={state.open} tag="div" state={state} layer scrollbars={false} />}
            >
                <label className="flex shrink-0 items-center gap-2 border-b border-border px-3">
                    <Icon icon={Search} size={14} className="shrink-0 text-text-faint" />
                    <SelectInput
                        aria-label={searchLabel}
                        placeholder={searchLabel}
                        className="h-9 min-w-0 flex-1 bg-transparent text-sm text-text outline-none placeholder:text-text-faint"
                    />
                </label>
                <SelectEmpty className="px-3 py-4 text-center text-xs text-text-faint empty:hidden">{t('select.noMatch', { query })}</SelectEmpty>
                {/* Out to the popup's edge on the right, so the bar lies where a menu's does. */}
                <div className="relative -mr-1 flex min-h-0 flex-col">
                    <SelectList ref={setList} className="min-h-0 overflow-auto pr-1">
                        {groups
                            ? groups.map((group) => (
                                  <EngineGroup key={group.label}>
                                      <SelectGroupLabel className={MENU_LABEL}>{group.label}</SelectGroupLabel>
                                      {group.items.map(renderRow)}
                                  </EngineGroup>
                              ))
                            : flat.map(renderRow)}
                    </SelectList>
                    {scrollbars}
                </div>
            </SelectContent>
        </EngineSelect>
    );
}
