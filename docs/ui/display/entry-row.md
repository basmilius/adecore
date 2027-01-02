# EntryRow and NowLine

An `EntryRow` is an entry of a list in order of time, such as an agenda or a history: a mark, a title, one line about it and when. A `NowLine` stands between what was and what is to come.

```tsx
import { EntryRow, NowLine } from '@adecore/ui';
```

<Demo src="display/entry-row" />

The row is a button. Pass `render` to make it a link.

`timeAt="start"` gives the times a column of their own, for a list read from one time to the next. At the end, the default, the time is something you look up. Format it with [`formatClock`](/ui/formatting/), or write a word such as "now".

`selected` marks the entry that is open. It is a look only, so set the ARIA attribute that fits, such as `aria-expanded`, yourself. `muted` dims an entry that is switched off or not certain yet.

## Props

| Prop | Type | Default | |
| --- | --- | --- | --- |
| `icon` | `ReactNode` | | Required. 14 pixels wide. |
| `title` | `ReactNode` | | Required. |
| `detail` | `ReactNode` | | One line, truncated. |
| `time` | `ReactNode` | | |
| `timeAt` | `'start' \| 'end'` | `'end'` | |
| `selected` | `boolean` | `false` | |
| `muted` | `boolean` | `false` | |
| `render` | `ReactElement` | `<button>` | What the row is. |

`EntryRow` also takes the props of a `<button>`. `NowLine` takes the time as `children`, a `className` and a `ref`. `EntryRowProps` and `NowLineProps` are exported types.
