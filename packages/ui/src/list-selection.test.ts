import { describe, expect, test } from 'bun:test';
import {
    extendInList,
    NO_LIST_SELECTION,
    selectAllInList,
    selectInList,
    selectionGestureOf,
    type ListSelection,
    type SelectionGesture
} from './list-selection.ts';

const ORDER = ['a', 'b', 'c', 'd', 'e'];

function click(selection: ListSelection, key: string, gesture: SelectionGesture): ListSelection {
    return selectInList(ORDER, selection, key, gesture);
}

function arrow(selection: ListSelection, focus: string, step: -1 | 1) {
    return extendInList(ORDER, selection, focus, step);
}

describe('selectInList', () => {
    test('a plain click picks only that row and makes it the anchor', () => {
        expect(click({ keys: ['a', 'c'], anchor: 'c', range: [] }, 'd', 'only')).toEqual({ keys: ['d'], anchor: 'd', range: [] });
    });

    test('a toggle adds or drops a row, keeps the list order and moves the anchor', () => {
        const added = click(click(NO_LIST_SELECTION, 'd', 'only'), 'b', 'toggle');
        const dropped = click(added, 'd', 'toggle');

        expect(added).toEqual({ keys: ['b', 'd'], anchor: 'b', range: [] });
        expect(dropped).toEqual({ keys: ['b'], anchor: 'd', range: [] });
    });

    test('extending picks the rows between the anchor and the click, both ways', () => {
        const down = click(click(NO_LIST_SELECTION, 'b', 'only'), 'd', 'extend');
        const up = click(click(NO_LIST_SELECTION, 'd', 'only'), 'b', 'extend');

        expect(down.keys).toEqual(['b', 'c', 'd']);
        expect(down.anchor).toBe('b');
        expect(up.keys).toEqual(['b', 'c', 'd']);
        expect(up.anchor).toBe('d');
    });

    test('a second extend from the same anchor replaces the first range but keeps toggled rows', () => {
        const toggled = click(click(NO_LIST_SELECTION, 'a', 'only'), 'c', 'toggle');
        const wide = click(toggled, 'e', 'extend');
        const narrow = click(wide, 'd', 'extend');

        expect(wide.keys).toEqual(['a', 'c', 'd', 'e']);
        expect(narrow.keys).toEqual(['a', 'c', 'd']);
    });

    test('extending without an anchor in the list picks only the row', () => {
        expect(click({ keys: ['gone'], anchor: 'gone', range: [] }, 'c', 'extend')).toEqual({ keys: ['c'], anchor: 'c', range: [] });
    });

    test('rows that left the list fall out of the selection', () => {
        expect(click({ keys: ['gone', 'b'], anchor: 'b', range: [] }, 'd', 'toggle').keys).toEqual(['b', 'd']);
    });
});

describe('selectAllInList', () => {
    test('picks every row and keeps the anchor', () => {
        expect(selectAllInList(ORDER, { keys: ['c'], anchor: 'c', range: [] })).toEqual({ keys: ORDER, anchor: 'c', range: [] });
        expect(selectAllInList(ORDER, NO_LIST_SELECTION).anchor).toBe('a');
    });
});

describe('extendInList', () => {
    test('grows the range away from the anchor and moves the focus with it', () => {
        const once = arrow(click(NO_LIST_SELECTION, 'b', 'only'), 'b', 1);
        const twice = arrow(once.selection, once.focus, 1);

        expect(once).toEqual({ selection: { keys: ['b', 'c'], anchor: 'b', range: ['b', 'c'] }, focus: 'c' });
        expect(twice.selection.keys).toEqual(['b', 'c', 'd']);
        expect(twice.focus).toBe('d');
    });

    test('shrinks back toward the anchor and grows past it the other way', () => {
        const down = arrow(arrow(click(NO_LIST_SELECTION, 'c', 'only'), 'c', 1).selection, 'd', 1);
        const back = arrow(down.selection, down.focus, -1);
        const home = arrow(back.selection, back.focus, -1);
        const past = arrow(home.selection, home.focus, -1);

        expect(back.selection.keys).toEqual(['c', 'd']);
        expect(home.selection.keys).toEqual(['c']);
        expect(past.selection.keys).toEqual(['b', 'c']);
        expect(past.selection.anchor).toBe('c');
    });

    test('keeps the rows picked with the modifier', () => {
        const toggled = click(click(NO_LIST_SELECTION, 'a', 'only'), 'c', 'toggle');
        const grown = arrow(arrow(toggled, 'c', 1).selection, 'd', 1);
        const shrunk = arrow(grown.selection, grown.focus, -1);

        expect(grown.selection.keys).toEqual(['a', 'c', 'd', 'e']);
        expect(shrunk.selection.keys).toEqual(['a', 'c', 'd']);
    });

    test('starts at the focus when the anchor is not in the list', () => {
        expect(arrow({ keys: [], anchor: 'gone', range: [] }, 'b', -1).selection).toEqual({ keys: ['a', 'b'], anchor: 'b', range: ['a', 'b'] });
    });

    test('changes nothing at the end of the list or from a row not in it', () => {
        const selection = click(NO_LIST_SELECTION, 'e', 'only');

        expect(arrow(selection, 'e', 1)).toEqual({ selection, focus: 'e' });
        expect(arrow(selection, 'gone', -1)).toEqual({ selection, focus: 'gone' });
    });
});

describe('selectionGestureOf', () => {
    test('the modifier of the platform toggles, shift extends', () => {
        const none = { metaKey: false, ctrlKey: false, shiftKey: false };

        expect(selectionGestureOf(none, true)).toBe('only');
        expect(selectionGestureOf({ ...none, metaKey: true }, true)).toBe('toggle');
        expect(selectionGestureOf({ ...none, ctrlKey: true }, true)).toBe('only');
        expect(selectionGestureOf({ ...none, ctrlKey: true }, false)).toBe('toggle');
        expect(selectionGestureOf({ ...none, shiftKey: true, metaKey: true }, true)).toBe('extend');
    });
});
