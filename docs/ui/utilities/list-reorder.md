# List reorder

Rows of a list that a person drags into another order with the pointer, or moves one place at a time with Alt+↑ and Alt+↓ on the row with the focus. The drag works like a [pointer drag](./pointer-drag): a press becomes a drag after 4px, Escape lets go, and the click a drag ends with does not reach the row.

```tsx
import { moveItem, useListReorder } from '@adecore/ui';
```

<Demo src="utilities/list-reorder" />

## The hook

`useListReorder(options)` takes `ListReorderOptions` and returns a `ListReorder`.

- `count` is how many rows the list has, so Alt+↓ stops at the last.
- `onReorder(from, to)` runs once per move. `to` counts after the row left `from`, so `moveItem(list, from, to)` gives the new order.
- `handle` makes the rows drag by a handle inside them instead of anywhere.

Spread `rowProps(index)` (`ListReorderRowProps`) on every row. Each list gets its own id, so a row never lands in another list, even one with the same items. While a row is dragged, the row it lands beside gets a straight line in `--accent` from the theme, halfway the gap to the row above it and drawn as the row's `::after`. `rowProps` carries a `style` with the line's offset, so merge it with a style of the row's own. A row that clips its overflow cuts the line off. `dragging` holds the index of the dragged row, for a row that should fade while it moves.

With `handle`, spread `handleProps(index)` on the handle. Alt and an arrow still work on the row and on anything focusable inside it.

A row can also be a [drop target](./pointer-drag#drop-targets) for another kind of drag: put the `ref` of `useDropTarget` on the same element.

## Moving an item

`moveItem(list, from, to)` returns a copy of `list` with the item at `from` moved to `to`. It accepts the indexes `onReorder` gives.
