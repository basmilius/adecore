# Flyout

A card beside a panel that shows one row of it, with an arrow to that row. The same card turns into a large dialog over the whole page. Everything in it stays mounted, so a draft or a scroll position survives.

```tsx
import { Flyout } from '@adecore/ui';
```

<Demo src="overlays/flyout" fill />

Use a [`Popover`](/ui/overlays/popover) for a popup anchored to one trigger, and a [`Dialog`](/ui/overlays/dialog) for something a person finishes before going on. Behind a flyout that is not expanded the page keeps working.

## Parts

| Part | What it is |
| --- | --- |
| `Flyout.Root` | Holds the open state, the panel and whether the card is expanded. |
| `Flyout.Popup` | The portal, the positioner, the arrow, the backdrop and the card in one part. |
| `Flyout.Title` | Names the card for a screen reader. |
| `Flyout.Close` | A button that closes it. |

## The panel and the row

`beside` is the panel. The card stands 10 pixels from its edge, whatever the row's own inset. A press on a control in the panel does not close the card, so a click on another row can hand it that row through `anchor`. A press on an empty spot of the panel closes it, like one on the page.

The card follows the row while the list scrolls or sorts itself. The arrow goes once the row is out of view, and the card stays. A row that left the page leaves the card where it was.

A card that does not fit beside the panel moves over it.

## Closing

A press on the page and Escape ask to close through `onOpenChange`. A press in a menu, a dialog or a toast does not ask. With `dismissible={false}` a press on the page does not either, for a card that holds a form.

The card keeps what it showed while it fades out, so the page can drop its contents and its row in the same change that closes it.

## Focus

The focus moves into the card when it opens. Pass `initialFocus={false}` to leave it on the row, so the arrow keys keep walking the list. `finalFocus` takes an element or a function for where it goes afterwards.

## Expanded

`expanded` turns the card into a dialog in the middle of the page, at most `expandedWidth` wide. It opens and closes the way a `Dialog` does, with the same shade over the page and the panel, and it holds the focus until it closes. A press on the shade asks to close, unless `dismissible` is off.

## Props

`Flyout.Root` takes the props of Base UI's `Popover.Root` except `modal` and `defaultOpen`, and these:

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `open` | `boolean` | | Required. |
| `beside` | `Element \| null` | | Required. Nothing shows while it is `null`. |
| `expanded` | `boolean` | `false` | |
| `dismissible` | `boolean` | `true` | Whether a press on the page asks to close. |

`Flyout.Popup` takes the props of Base UI's `Popover.Popup`, and these:

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `anchor` | `Element \| null` | | Required. Without a row the card has no arrow. |
| `side` | `'left' \| 'right'` | `'left'` | The side of the panel the card stands on. |
| `width` | `number` | `480` | In pixels. |
| `expandedWidth` | `number` | `920` | In pixels. |

It lies on `--z-flyout`, under every dialog and menu. `FlyoutRootProps` and `FlyoutPopupProps` are exported types.
