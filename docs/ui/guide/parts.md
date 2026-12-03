# Parts

What the parts of the compound components (`Menu`, `Dialog`, `Popover`, `Tabs`, `Combobox` and the rest) and the single-element components share: the props they take, the events they send, and the attributes they set for your styles. These are the library's own, so the engine under the parts can change without your code changing. Import every part from `@adecore/ui`.

```tsx
import { skipBuiltInHandler, type ChangeDetails, type PartProps, type RenderProp } from '@adecore/ui';
```

## Render

A part that renders one element takes the attributes of that element, its `ref`, and `render`, which swaps the element for another. `render` is an element, whose props merge with the part's, or a function that gets the part's props and returns the element:

```tsx
<Menu.Trigger render={<IconButton icon={Ellipsis} label="More" />} />
<Table.Head render={({ className, children }) => <th className={className}>{children}</th>} />
```

`RenderProp<State>` is the type of `render`; the function gets the props as `RenderedProps` and the part's state second. `PartProps<Tag>` is the type of a part that renders a `Tag`: `PartProps<'div'>` is the attributes of a `<div>`, its ref and `render`. Use it for a component of your own that wraps a part:

```tsx
function Toolbar({ className, ...props }: PartProps<'div'>) {
    return <Surface className={clsx('flex gap-1', className)} {...props} />;
}
```

`className` is a string. A part styles its state through the [state attributes](#state-attributes), never through a function of the state.

## Open and close

A part that opens takes `open`, `defaultOpen` and `onOpenChange(open, details)`, the props of `OpenProps`. A dialog adds `onOpenChangeComplete(open)`, which runs once it has finished animating.

### Why a value changed

The second argument of `onOpenChange`, and of `onValueChange` on a combobox or a command palette, is `ChangeDetails`: `reason`, a `ChangeReason`, and the DOM `event` behind it.

| Reason | When |
| --- | --- |
| `'trigger-press'`, `'trigger-hover'`, `'trigger-focus'` | The trigger was pressed, hovered or focused. |
| `'item-press'` | A row was picked. |
| `'input-change'`, `'input-clear'`, `'input-press'` | The text of a field was typed, cleared or the field pressed. |
| `'close-press'`, `'clear-press'`, `'chip-remove-press'` | A close, clear or remove button was pressed. |
| `'outside-press'` | A press outside the popup. |
| `'escape-key'` | Escape. |
| `'focus-out'` | The focus left the popup. |
| `'list-navigation'` | The arrow keys moved through a list or into a submenu. |
| `'sibling-open'`, `'cancel-open'` | Another menu of the same bar opened, or a hover ended before the delay. |
| `'disabled'` | The part became disabled while open. |
| `'imperative-action'`, `'none'` | The app changed it, or nothing in particular did. |

```tsx
<Popover.Root open={open} onOpenChange={(next, details) => !next && close(details.reason === 'escape-key')}>
```

## Placement

A popup part (`Menu.Popup`, `Popover.Popup`, `PreviewCard.Popup`, `Combobox.Popup`) takes the props of `PopupPlacement`:

| Prop | Type | |
| --- | --- | --- |
| `side` | `'top' \| 'bottom' \| 'left' \| 'right' \| 'inline-start' \| 'inline-end'` | Which side of the trigger it opens on. |
| `align` | `'start' \| 'center' \| 'end'` | How it lines up along that side. |
| `sideOffset` | `number` | The gap to the trigger, in pixels. |
| `anchor` | `PopupAnchor` | Something else to line up with than the trigger. |
| `collisionBoundary` | `Element \| 'clipping-ancestors'` | What it stays inside. The default is the clipping ancestors of the trigger; the root element keeps it inside the window. |
| `collisionPadding` | `number \| { top?, right?, bottom?, left? }` | How far it keeps from that boundary. |

A `PopupAnchor` is an element, a ref to one, a `VirtualAnchor` (an object with `getBoundingClientRect()`, for a range of text or a point on a canvas), a function that returns one of those, or `null`. `Tooltip` takes `anchor` too.

## Focus

`Dialog.Popup` and `Popover.Popup` take `initialFocus`, and they and `Menu.Popup` take `finalFocus`: where the focus goes as the popup opens and closes. A `FocusTarget` is `true` for the default, `false` to leave the focus where it is, a ref to an element, or a function that returns one of those when it happens.

## Skipping a part's own handler

A part runs its own handler after yours. Call `skipBuiltInHandler(event)` in your handler to keep the part from acting on that event:

```tsx
<ContextMenu.Trigger
    onContextMenu={(event) => {
        if (rowAt(event) === null) {
            skipBuiltInHandler(event);
        }
    }}
/>
```

A right click between the rows opens no menu then, a click on a tab that opens it elsewhere does not select it, and Cmd+Enter in a `CommandPalette.Input` does not run the row. It leaves the browser's default alone, and does nothing on an event of an element that is not a part. Calling `event.preventDefault()` in your handler also keeps the part from acting on that event, since it reads the event as handled.

## Popups

Every popup, menu, dialog and tooltip opens in the browser's top layer, at the end of `<body>`, so the CSS around its trigger never reaches it and no `z-index` lifts something over it. `Toasts` and `ShortcutHints` stay above them.

## State attributes

A part says its state with `data-*` attributes, set while the state holds and absent otherwise. Style on them (`data-[active]:text-text`, `data-highlighted:bg-surface-hover`); they are part of the public API, and a part keeps setting them whatever engine runs it.

| Part | Attributes |
| --- | --- |
| `Menu.Trigger`, `ContextMenu.Trigger`, `Popover.Trigger`, `PreviewCard.Trigger`, `Dialog.Trigger` | `data-popup-open` while its popup is open. `Menu.Trigger` and `Popover.Trigger` add `data-pressed` and `data-disabled`. |
| `Menu.Popup`, `ContextMenu.Popup`, `Popover.Popup`, `PreviewCard.Popup`, `Combobox.Popup`, the `Tooltip` popup | `data-open` or `data-closed`; `data-starting-style` and `data-ending-style` while it animates in and out; `data-side` and `data-align` for where it opened. The tooltip adds `data-instant` when it opened without its delay. |
| `Dialog.Popup` | `data-open` or `data-closed`, `data-starting-style`, `data-ending-style`, and `data-nested-dialog-open` while a dialog is open over it. |
| `Menu.Item`, `Combobox.Item`, `CommandPalette.Item` | `data-highlighted` on the row the keys or the pointer are on, `data-disabled`. |
| `Menu.CheckboxItem`, `Menu.RadioItem` | `data-checked` or `data-unchecked`, `data-highlighted`, `data-disabled`. |
| `Menu.SubmenuTrigger`, `Menu.RowSubmenuTrigger` | `data-popup-open` while the submenu is open, `data-highlighted`, `data-disabled`. |
| `Tabs.Tab` | `data-active` on the picked tab, `data-disabled`, `data-orientation`. A pinned tab adds `data-pinned`. |
| `Tabs.Panel` | `data-hidden` while another tab is picked (with `keepMounted`), `data-orientation`. |
| `Tabs.Root`, `Tabs.List` | `data-orientation`. |
| `Select` items | `data-selected` on the chosen value, `data-highlighted`, `data-disabled`. The trigger has `data-popup-open`. |
| `Checkbox`, `Switch`, `ChoiceCards` | `data-checked` or `data-unchecked`, `data-disabled`. `Checkbox` adds `data-indeterminate`. |
| `Slider` | `data-dragging` while a thumb is held, `data-disabled`, `data-orientation`. |

`<html>` carries `data-popup-open` while any popup of the library is open, which the theme reads to turn the window's drag regions off.
