import { Command, CommandInput, CommandList } from '@ui-sdk/react/command';
import clsx from 'clsx';
import { Search } from 'lucide-react';
import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { withClass } from '../class-name.ts';
import { SuggestionRows, type ComboboxListProps, type SuggestionProps } from '../combobox/parts.tsx';
import {
    clickHighlightedOnEnter,
    filterSuggestions,
    flatSuggestions,
    SUGGESTION_KEY,
    suggestionKey,
    SuggestionsContext,
    textOf
} from '../combobox/suggestions.ts';
import { DialogPopup, DialogRoot, type DialogPopupProps, type DialogRootProps } from '../dialog/parts.tsx';
import { changeDetailsOf, useRender } from '../engine.ts';
import { Icon } from '../Icon.tsx';
import { Kbd } from '../Kbd.tsx';
import { mergeRefs } from '../merge-refs.ts';
import { skipBuiltInHandler, type PartProps } from '../part-props.ts';
import { KEY_SHORTCUTS } from '../shortcut.ts';
import { useOverlayScrollbars } from '../useOverlayScrollbars.tsx';
import { CommandOptionsContext, PaletteRefsContext, type CommandOptions } from './context.ts';

/* A palette asks for a few words and shows rows of one line; a search whose rows are lines of source needs the wider one. */
const SIZE = {
    md: 'w-[576px]',
    lg: 'w-[760px]'
} as const;

export type CommandPaletteRootProps<ItemValue> = SuggestionProps<ItemValue> &
    Pick<DialogRootProps, 'open' | 'defaultOpen' | 'onOpenChange' | 'onOpenChangeComplete'> & {
        /* For a `CommandPalette.VirtualList`, which draws only the rows in view. */
        virtualized?: boolean;
    };

/*
 * `open` and its handlers are the dialog's; the rest is the field's. The first row stays highlighted while the
 * pointer leaves the list, which is what Enter runs, and a new query starts from the first row again.
 */
export function CommandPaletteRoot<ItemValue>({
    open,
    defaultOpen,
    onOpenChange,
    onOpenChangeComplete,
    autoHighlight = 'always',
    highlightItemOnHover = true,
    items,
    filter,
    itemToStringValue,
    value,
    defaultValue,
    onValueChange,
    onItemHighlighted,
    virtualized = false,
    children
}: CommandPaletteRootProps<ItemValue>) {
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const virtualScroll = useRef<((index: number, reason: string) => void) | null>(null);
    const [own, setOwn] = useState(defaultValue ?? '');
    const query = value ?? own;
    const filtered = filterSuggestions(items, query, filter, itemToStringValue);
    const flat = flatSuggestions(filtered);
    const keys = flat.map(suggestionKey);
    const byKey = new Map(flat.map((item, index) => [keys[index]!, item]));
    // A highlight belongs to the query it was made under.
    const [picked, setPicked] = useState<{ key: string | null; query: string }>({ key: null, query });
    const highlight = picked.query === query && picked.key !== null && byKey.has(picked.key) ? picked.key : autoHighlight === false ? null : (keys[0] ?? null);
    // The latest handler, for the effect that reports a highlight the keys did not move.
    const latest = useRef(onItemHighlighted);

    useLayoutEffect(() => {
        latest.current = onItemHighlighted;
    });

    const highlightedItem = highlight === null ? undefined : byKey.get(highlight);

    useEffect(() => {
        latest.current?.(highlightedItem);
    }, [highlightedItem]);

    // A new query shows its first rows, whoever set it.
    useLayoutEffect(() => {
        if (listRef.current !== null) {
            listRef.current.scrollTop = 0;
        }

        virtualScroll.current?.(0, 'none');
    }, [query]);

    const highlightRow = (row: Element): void => {
        const key = row.getAttribute(SUGGESTION_KEY);

        if (key !== null) {
            setPicked({ key, query });
        }
    };

    const options: CommandOptions = {
        query,
        highlight,
        onQueryChange: (next, details) => {
            setOwn(next);
            onValueChange?.(next, changeDetailsOf(details));
        },
        onHighlight: (next, details) => {
            if (next === null || (!highlightItemOnHover && details.reason === 'item-hover')) {
                return;
            }

            setPicked({ key: next, query });

            if (virtualScroll.current !== null) {
                const reason = details.reason === 'item-hover' ? 'pointer' : 'keyboard';
                queueMicrotask(() => virtualScroll.current?.(details.index, reason));
            }
        },
        // The engine walks the rows a virtual list has not drawn through their data.
        items: virtualized ? flat.map((item, index) => ({ value: keys[index]!, label: textOf(item, itemToStringValue) })) : undefined
    };

    const suggestions = {
        engine: 'command' as const,
        filtered,
        empty: items !== undefined && flat.length === 0,
        labelOf: (item: unknown) => textOf(item as ItemValue, itemToStringValue),
        highlightItemOnHover,
        list: listRef
    };

    return (
        <DialogRoot open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange} onOpenChangeComplete={onOpenChangeComplete}>
            <PaletteRefsContext value={{ input: inputRef, list: listRef, highlight: highlightRow, virtualScroll }}>
                <SuggestionsContext value={suggestions}>
                    <CommandOptionsContext value={options}>{children}</CommandOptionsContext>
                </SuggestionsContext>
            </PaletteRefsContext>
        </DialogRoot>
    );
}

export type CommandPalettePopupProps = Omit<DialogPopupProps, 'size'> & {
    size?: keyof typeof SIZE;
};

/* It hangs from a fixed line near the top: the list changes height with every key, and a centered popup would walk up and down. */
export function CommandPalettePopup({ size = 'md', initialFocus, className, children, ...props }: CommandPalettePopupProps) {
    const { t } = useTranslation('ui');
    const refs = useContext(PaletteRefsContext);
    const options = useContext(CommandOptionsContext);

    return (
        <DialogPopup
            aria-label={t('palette.label')}
            initialFocus={initialFocus ?? refs?.input}
            className={withClass(clsx('top-[18vh] flex flex-col [translate:-50%_0]', SIZE[size]), className)}
            {...props}
        >
            {/* The field and the list share the engine's root, which lays out as if it were not there. */}
            <Command
                className="contents"
                query={options?.query}
                onQueryChange={options?.onQueryChange}
                value={options?.highlight}
                onValueChange={options?.onHighlight}
                items={options?.items}
                filter={false}
                autoHighlight={false}
            >
                {children}
            </Command>
        </DialogPopup>
    );
}

export type CommandPaletteInputProps = Omit<PartProps<'input'>, 'className'> & {
    /* In front of the text instead of the magnifier: the mark of a mode, a button back. */
    leading?: ReactNode;

    /* After the text, before the Escape hint: toggles of a search, a button that uses the text. */
    trailing?: ReactNode;

    /* The Escape key at the end of the field. Off where Escape does something else first. */
    escapeHint?: boolean;

    /* A pattern or a path read back letter by letter. */
    mono?: boolean;

    /* Goes to the row around the field; `ref` stays on the input. */
    className?: string;
};

/* It keeps the keys while the arrows move the highlight; a control beside it should not take the focus on a click. */
export function CommandPaletteInput({ leading, trailing, escapeHint = true, mono = false, className, ref, onKeyDown, ...props }: CommandPaletteInputProps) {
    const refs = useContext(PaletteRefsContext);

    // Escape closes the palette at once rather than clearing the text first, and Backspace in an empty field is the caller's.
    const keys = (event: KeyboardEvent<HTMLInputElement>): void => {
        onKeyDown?.(event);

        if (event.key === 'Escape' || (event.key === 'Backspace' && event.currentTarget.value === '')) {
            skipBuiltInHandler(event);
        }
    };

    return (
        <div className={clsx('relative flex shrink-0 items-center gap-2 border-b border-border px-3', className)}>
            {leading ?? <Icon icon={Search} size={14} className="shrink-0 text-text-faint" />}
            <CommandInput
                ref={mergeRefs(ref, refs?.input)}
                spellCheck={false}
                className={clsx('h-11 min-w-0 flex-1 bg-transparent text-sm text-text outline-none placeholder:text-text-faint', mono && 'font-mono text-code')}
                {...props}
                onKeyDown={clickHighlightedOnEnter(() => refs?.list.current ?? null, keys)}
            />
            {trailing}
            {escapeHint && <Kbd shortcut={KEY_SHORTCUTS.escape} variant="inline" className="shrink-0" />}
        </div>
    );
}

/* It scrolls on its own, so the field and the footer stay put. */
export function CommandPaletteList({ className, ref, onFocus, children, ...props }: ComboboxListProps) {
    const { t } = useTranslation('ui');
    const refs = useContext(PaletteRefsContext);
    const [list, setList] = useState<HTMLDivElement | null>(null);
    const scrollbars = useOverlayScrollbars(list);

    return (
        <div className="relative flex min-h-0 flex-col">
            <CommandList
                ref={mergeRefs(ref, refs?.list, setList)}
                aria-label={t('palette.results')}
                className={withClass('max-h-[50vh] min-h-0 overflow-y-auto overscroll-contain scroll-py-1.5 not-empty:p-1.5', className)}
                {...props}
                onFocus={(event) => {
                    onFocus?.(event);
                    const row = (event.target as Element).closest('[role="option"]');

                    if (row === null || !event.currentTarget.contains(row) || refs?.input.current == null) {
                        return;
                    }

                    refs.highlight(row);
                    refs.input.current.focus({ preventScroll: true });
                }}
            >
                <SuggestionRows>{children}</SuggestionRows>
            </CommandList>
            {scrollbars}
        </div>
    );
}

export type CommandPaletteFooterProps = PartProps<'div'>;

export function CommandPaletteFooter({ render, className, ref, ...props }: CommandPaletteFooterProps) {
    return useRender({
        render,
        ref,
        defaultTagName: 'div',
        props: { ...props, className: clsx('flex shrink-0 items-center gap-3 border-t border-border px-3 py-2 text-xs text-text-faint', className) }
    });
}
