# Combobox

A text field that suggests as you type, as a compound component. The text stays free; a suggestion only fills the field. To pick from a fixed set, use a [`Select`](/ui/inputs/select) with `searchable`.

```tsx
import { Combobox } from '@adecore/ui';
```

<Demo src="inputs/combobox" />

The demo completes a filter key, then its value. It holds `open` itself to keep the list open while the field has focus.

## Parts

Every part takes the attributes of the element it renders and [`render`](/ui/guide/parts#render); the library adds the styles, the portal and the placement.

| Part | What it is |
| --- | --- |
| `Combobox.Root` | Holds the text and the list. `value`, `defaultValue` and `onValueChange(value, details)` hold the text, `items` the suggestions, `filter` how they match (`null` when you filter yourself), and `itemToStringValue` the text of an item. `open`, `defaultOpen` and `onOpenChange(open, details)` hold the list. `autoHighlight` highlights the first match, `highlightItemOnHover={false}` leaves the highlight to the keys, and `onItemHighlighted(item)` follows it. |
| `Combobox.Input` | The field, drawn as an [`Input`](/ui/inputs/input) with `size`, `mono`, `icon` and `variant`. Inside a [`Field`](/ui/inputs/field) it takes the label and hint. |
| `Combobox.Popup` | The popup, over the page and lined up with the field. It opens 6 pixels under the field, at least as wide, and takes the [placement props](/ui/guide/parts#placement). |
| `Combobox.List` | The rows. Pass a function of an item to draw the filtered `items`. Accessible name "Suggestions" (`combobox.suggestions`). |
| `Combobox.Item` | One row, drawn as a menu row, with the `value` it stands for. Its children are the label. |
| `Combobox.Group`, `Combobox.GroupLabel`, `Combobox.Collection` | Rows under a label. Pass `items` as `{ value, items }` groups and draw each with a `Collection`. |
| `Combobox.Empty` | Shows its children while the list is empty. Needs `items` on the root. |
| `Combobox.Status` | A live line, such as a running search or a result count. |

`Empty` and `Status` take no room while empty.

## A row

| Prop | Type | |
| --- | --- | --- |
| `icon` | `ReactNode` | Before the label, such as a 14px [`Icon`](/ui/display/icon). |
| `hint` | `ReactNode` | Beside the label, smaller and fainter, and the first to truncate: the folder a file sits in. |
| `description` | `ReactNode` | A second line under the label. |
| `trailing` | `ReactNode` | At the end of the row: a state, a count. |
| `shortcut` | `Shortcut` | Printed as a [`Kbd`](/ui/display/kbd) at the end. |
| `unstyled` | `boolean` | Drops the row layout, for rows that lay out themselves. Highlight (`data-highlighted`), Enter and click still work. |

`onClick` runs on click and on Enter. A modifier held with Enter does not reach `onClick`; read Cmd+Enter in the field's `onKeyDown`, with the row from `onItemHighlighted`.

`details.reason` of `onValueChange` says why the text changed: `'input-change'` for typing, `'item-press'` for a picked row. See [Parts](/ui/guide/parts#why-a-value-changed).

## Suggestions from a request

Pass `filter={null}`, hold the text with `value` and `onValueChange`, and pass the last answer as `items`. Keep it until the next answer lands so the list does not flicker. `Combobox.Status` can say the search is running.

<Demo src="inputs/combobox-async" />

## Keyboard

Typing opens the list. The arrows move the highlight while the caret stays in the field. Enter takes the highlighted row and Escape closes the list. With `autoHighlight`, the first row is highlighted on open.

## Types

`ComboboxInputProps`, `ComboboxPopupProps` and `ComboboxItemProps` are exported types.
