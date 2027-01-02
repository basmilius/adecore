# DayStrip

A row of days with seven in view, the month above it and a button back to today. A person scrolls it, drags it with the mouse or walks it with the arrow keys.

```tsx
import { DayStrip } from '@adecore/ui';
```

<Demo src="inputs/day-strip" />

Every day is a string such as `2027-01-07`. The strip knows no time zone: you decide which day a moment falls on and which one `today` is.

`min` and `max` are the first and last day a person can reach. The strip draws every day between them, which suits a range of months, not of years.

`marks` puts a dot under a day. Its `label` joins the name a screen reader reads, as in "Thursday, January 7, Today, needs you".

`onVisibleChange` reports the first and last day in view, for a list that loads its history as a person goes back.

## Keyboard

It is a `radiogroup` with one tab stop, the picked day. The arrow keys pick the day before or after, Page Up and Page Down the same day a week away. The strip scrolls along.

The language and region of [`@adecore/ui/format`](/ui/formatting/) write the weekdays, the month and the numbers, and the region decides on which day a week starts.

## Props

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `value` | `string` | | Required. |
| `onValueChange` | `(day: string) => void` | | Required. |
| `today` | `string` | | Required. |
| `min` | `string` | | Required. |
| `max` | `string` | | Required. |
| `label` | `string` | | Required. The accessible name of the group. |
| `marks` | `Readonly<Record<string, DayMark>>` | | `{ tone, label }` by day. `tone` is `needsYou`, `error` or `accent`. |
| `onVisibleChange` | `(first: string, last: string) => void` | | |
| `className` | `string` | | |
| `ref` | `Ref<HTMLDivElement>` | | |

`DayStripProps` and `DayMark` are exported types.
