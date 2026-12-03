import { createContext, useContext, type KeyboardEvent, type RefObject } from 'react';
import { skipBuiltInHandler } from '../part-props.ts';

/*
 * What a field with suggestions shows, worked out here rather than in the engine: the engine's lists
 * hold text, while a caller's items are any value, filtered by its own function and drawn by its own
 * rows. The engine gets the rows that are left and keeps the keys, the highlight and the popup.
 */

export interface SuggestionGroup<ItemValue> {
    readonly items: readonly ItemValue[];
}

export type SuggestionItems<ItemValue> = readonly ItemValue[] | readonly SuggestionGroup<ItemValue>[];

export type SuggestionFilter<ItemValue> = ((item: ItemValue, query: string) => boolean) | null;

export const isSuggestionGroup = (entry: unknown): entry is SuggestionGroup<unknown> =>
    entry !== null && typeof entry === 'object' && Array.isArray((entry as { items?: unknown }).items);

/* Letters without their accents and case, so "cafe" finds "Café". */
const folded = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();

export function textOf<ItemValue>(item: ItemValue, itemToStringValue: ((item: ItemValue) => string) | undefined): string {
    if (itemToStringValue !== undefined) {
        return itemToStringValue(item);
    }

    return typeof item === 'string' || typeof item === 'number' ? String(item) : '';
}

/*
 * The items the field still shows for `query`. A group stays with only its matching items, and goes once none
 * is left. Without a filter of its own an item matches when its text holds the query.
 */
export function filterSuggestions<ItemValue>(
    items: SuggestionItems<ItemValue> | undefined,
    query: string,
    filter: SuggestionFilter<ItemValue> | undefined,
    itemToStringValue: ((item: ItemValue) => string) | undefined
): readonly (ItemValue | SuggestionGroup<ItemValue>)[] {
    if (items === undefined) {
        return [];
    }

    const needle = folded(query.trim());

    const keeps = (item: ItemValue): boolean => {
        if (filter === null) {
            return true;
        }

        if (filter !== undefined) {
            return filter(item, query);
        }

        return needle === '' || folded(textOf(item, itemToStringValue)).includes(needle);
    };

    return (items as readonly (ItemValue | SuggestionGroup<ItemValue>)[]).flatMap((entry): (ItemValue | SuggestionGroup<ItemValue>)[] => {
        if (!isSuggestionGroup(entry)) {
            return keeps(entry as ItemValue) ? [entry] : [];
        }

        const kept = (entry.items as readonly ItemValue[]).filter(keeps);

        return kept.length === 0 ? [] : [{ ...entry, items: kept }];
    });
}

/* Every item of a filtered list, in the order its rows come. */
export const flatSuggestions = <ItemValue>(entries: readonly (ItemValue | SuggestionGroup<ItemValue>)[]): ItemValue[] =>
    entries.flatMap((entry) => (isSuggestionGroup(entry) ? ([...entry.items] as ItemValue[]) : [entry as ItemValue]));

const objectKeys = new WeakMap<object, string>();
let objectCount = 0;

/* The text the engine knows an item by. An object keeps its key for as long as it lives. */
export function suggestionKey(value: unknown): string {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) {
        return `${typeof value}:${String(value)}`;
    }

    let key = objectKeys.get(value);

    if (key === undefined) {
        key = `object:${objectCount++}`;
        objectKeys.set(value, key);
    }

    return key;
}

export interface Suggestions {
    /* The engine the parts render: suggestions under a field, or a list right under the field of a palette. */
    readonly engine: 'autocomplete' | 'command';

    readonly filtered: readonly unknown[];

    /* Whether the root has items, and none of them matches. */
    readonly empty: boolean;

    readonly labelOf: (item: unknown) => string;
    readonly highlightItemOnHover: boolean;
    readonly list: RefObject<HTMLDivElement | null>;
}

export const SuggestionsContext = createContext<Suggestions | null>(null);

export function useSuggestions(): Suggestions {
    const suggestions = useContext(SuggestionsContext);

    if (suggestions === null) {
        throw new Error('A part of a combobox or a command palette is outside its root.');
    }

    return suggestions;
}

/*
 * The keys every field with suggestions adds to the engine's: Enter clicks the highlighted row, so a
 * caller's `onClick` runs for the keys too. A modifier held with Enter is the field's own `onKeyDown`'s
 * to read, which `skipBuiltInHandler` keeps from picking the row.
 */
export function clickHighlightedOnEnter(listOf: () => HTMLElement | null, onKeyDown: ((event: KeyboardEvent<HTMLInputElement>) => void) | undefined) {
    return (event: KeyboardEvent<HTMLInputElement>): void => {
        onKeyDown?.(event);

        if (event.isDefaultPrevented() || event.key !== 'Enter' || event.nativeEvent.isComposing) {
            return;
        }

        const row = listOf()?.querySelector<HTMLElement>('[role="option"][data-highlighted]');

        if (row === null || row === undefined) {
            return;
        }

        skipBuiltInHandler(event);
        event.preventDefault();
        row.click();
    };
}

/* The attribute a row carries its key in, so a palette can highlight the row that took the focus. */
export const SUGGESTION_KEY = 'data-suggestion-key';

/* The items a `Combobox.Group` draws through its `Combobox.Collection`. */
export const GroupItemsContext = createContext<readonly unknown[]>([]);
