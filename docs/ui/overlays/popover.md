# Popover

A popup of content anchored to a trigger, as a compound component. For a list of actions, use a [`Menu`](/ui/menus/menu).

```tsx
import { Popover } from '@adecore/ui';
```

<Demo src="overlays/popover" />

## Parts

| Part | What it is |
| --- | --- |
| `Popover.Root` | Holds the open state: `open` and `onOpenChange`, or `defaultOpen`. |
| `Popover.Trigger` | The button that opens it. |
| `Popover.Popup` | The popup, over the page and lined up with its trigger. |
| `Popover.Title` | A heading, which names the popup for a screen reader. |
| `Popover.Description` | A sentence that describes it. |
| `Popover.Close` | A button that closes it. |

## Variants

`variant` sets the card. `menu`, the default, is the padded menu card. `picker` runs content to the edges, such as a search field over a list. `plain` draws no card, so you style the popup yourself.

<Demo src="overlays/popover-picker" />

## Placement

A popover opens 8 pixels under its trigger, start-aligned. `Popover.Popup` takes the [placement props](/ui/guide/parts#placement), and `initialFocus` and `finalFocus` to say where the [focus](/ui/guide/parts#focus) goes.

## Keyboard

Focus moves into the popup on open. Escape closes it and focuses the trigger.

`PopoverPopupProps` and `PopupVariant` are exported types.
