# Spinner

Work in progress: two bodies that circle each other on a tilted orbit, the one on the far side smaller and fainter, while the orbit itself slowly turns. It takes the color of the text around it, and with reduced motion the bodies stand still on the orbit.

```tsx
import { Spinner } from '@adecore/ui';
```

<Demo src="display/spinner" />

It comes in the sizes of an [`Icon`](/ui/display/icon), 12, 14, 16 and 20 pixels.

Without a `label` it is hidden from screen readers, for a spinner next to words that say what runs. Give it a `label` when it stands on its own.

```tsx
<Tooltip label="Running">
    <Spinner size={12} label="Running" className="text-accent" />
</Tooltip>
```

The `calm` variant circles three equal bodies at a slower pace on an orbit that stays put, for work that may run a long while in plain sight.

```tsx
<Spinner variant="calm" />
```

A spinner moves in steps of a fifteenth of a second, so the window does not redraw at the display's full rate while something runs. Under a `UIProvider` one timer moves every spinner, so spinners that mount at different moments move together and the window draws one frame for a step of all of them. Between two steps the browser has nothing to compute. The timer runs on the main thread, so a spinner stands still while a script blocks the page. An app puts its own looping CSS animations on that clock by their `@keyframes` name. Only an animation that loops and never restarts on purpose belongs there: a one-off animation would start long over. Give it steps of a fifteenth of a second too, or a multiple of that: a step that falls between two of the spinner's is a frame of its own.

The theme's `animate-spin` turns an icon in the same steps on the same clock.

```tsx
import { syncAnimations } from '@adecore/ui';

syncAnimations(['status-pulse']);
```

An [`IconButton`](/ui/actions/icon-button), an [`EmptyState`](/ui/status/empty-state) and a [`PanelEmpty`](/ui/status/panel-empty) draw one in place of their icon with `busy`.

## Props

`Spinner` takes every prop of a `<span>` except `children`, plus:

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `size` | `number` | `16` | In pixels: 12, 14, 16 or 20. |
| `label` | `string` | | The name a screen reader reads. Without it the spinner is hidden. |
| `variant` | `'default' \| 'calm'` | `'default'` | `calm` circles three bodies at a slower pace on an orbit that stays put. |

`SpinnerProps` is an exported type.
