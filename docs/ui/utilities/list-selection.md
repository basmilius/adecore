# List selection

Several rows of a list picked the way a list on the Mac picks them: ⌘-click adds or drops a row, ⇧-click picks the rows from the anchor to the click, ⌘A picks every row and ⇧↑ or ⇧↓ grows the range one row at a time. These are pure functions. The app keeps the selection in its own state and wires them to its own click and key handlers.

```tsx
import { extendInList, NO_LIST_SELECTION, selectAllInList, selectInList, selectionGestureOf, type ListSelection } from '@adecore/ui';
```

<Demo src="utilities/list-selection" />

## The selection

A `ListSelection` holds the picked `keys` in the list's order, the `anchor` a ⇧-click extends from, and the `range` the last ⇧-click added. `NO_LIST_SELECTION` is the empty one. Every function takes `order`, the list's keys as drawn, and drops a picked key that left the list.

## Clicks

`selectionGestureOf(event, apple)` reads a click as a `SelectionGesture`. `'extend'` means ⇧ is held, `'toggle'` means the platform's modifier is held (⌘ on a Mac, Ctrl elsewhere), and `'only'` is a plain click. Pass `isApplePlatform()` as `apple`.

`selectInList(order, selection, key, gesture)` returns the selection after that click on `key`. A plain click picks the row alone and a toggle adds or drops it. Both make the row the anchor. An extend picks the rows from the anchor to `key`. A second extend from the same anchor replaces the range of the first and keeps the rows picked with the modifier. Without an anchor in the list, an extend picks the row alone.

`selectAllInList(order, selection)` picks every row and keeps the anchor, or makes the first row the anchor when there was none.

## Shift and an arrow

`extendInList(order, selection, focus, step)` answers ⇧↑ (`step` `-1`) and ⇧↓ (`1`) from the row with the focus. It returns the next `selection` and the row the `focus` moves to. The range grows away from the anchor and shrinks back toward it. Without an anchor in the list it starts at the focus. At the end of the list, or from a row not in it, nothing changes.
