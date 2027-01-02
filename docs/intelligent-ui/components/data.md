# Data

Compare values and records. Give numbers as numbers, never as text, so a renderer can align, format and chart them.

<Demo src="intelligent-ui/data" />

```ui
<Stats>
<Stat label="Cold start" value={1.42} previous={1.9} unit="s" tone="success" trend={[1.9, 1.84, 1.71, 1.52, 1.42]}/>
<Stat label="Bundle" value={812} unit="kB"/>
</Stats>
<EntityList>
<Entry label="Branch">main</Entry>
<Entry label="Runner">macOS arm64</Entry>
<Entry label="Took" as="duration">262000</Entry>
</EntityList>
<Table sort="size desc" rows={[{"file": "src/chat.ts", "size": 31877, "time": 830, "state": "passed"}, {"file": "src/app.ts", "size": 48213, "time": 1250, "state": "failed"}]}>
<Column key="file" title="File" as="file"/>
<Column key="size" title="Size" as="bytes"/>
<Column key="time" title="Build time" as="duration"/>
<Column key="state" title="State" as="tag" tones={{"passed": "success", "failed": "danger"}}/>
</Table>
<Chart kind="bar" unit="s" title="Seconds per day" data={[{"label": "Mon", "build": 41, "test": 63}, {"label": "Tue", "build": 38, "test": 59}, {"label": "Wed", "build": 44, "test": 71}]}/>
```

## Layouts

Several components have more than one shape. Each picks one by what it holds, and `layout` says which where that is not the one you want. The instructions for the agent name `layout` only on [EntityList](#entitylist-and-entry) [yet](/intelligent-ui/host/compilation#components-the-agent-does-not-know).

<Demo src="intelligent-ui/layouts" />

## Stats and Stat

A small set of key numbers. `Stats` holds only `Stat`. A `Stat` stands only inside `Stats` and has no children.

| Stats prop | Type   | Required | Notes                                                                                                |
| ---------- | ------ | -------- | ---------------------------------------------------------------------------------------------------- |
| `layout`   | string | No       | `lead` or `rows`; without it, `rows` once a Stat has a `trend` or there are more than four, else `lead` |

With `lead` the first number is large and the rest stands beside it. With `rows` each has a line, with its trend and its change in columns.

| Prop       | Type             | Required | Notes                                                                            |
| ---------- | ---------------- | -------- | -------------------------------------------------------------------------------- |
| `label`    | string           | Yes      |                                                                                  |
| `value`    | number or string | Yes      | A number, or a value in words that is shown as written and compares with nothing |
| `previous` | number           | No       | The value to compare with; a row shows the change                                |
| `unit`     | string           | No       | Stands apart from the number, in smaller type; a percent sign stays attached     |
| `tone`     | `UiTone`         | No       | Colors the value, the change and the trend; without it all stay neutral          |
| `trend`    | array of numbers | No       | 2 to 64 numbers that say how the value moved, oldest first                       |

A row shows the change as a tag, `-0.48`. With `lead` the value it had stands under it, `was 1.9`, and no trend draws. A value in words shows no unit and no change. A `trend` draws as a line before the value, on a scale of its own, and a screen reader hears its first and last number.

## Meter

A value against a limit, such as a context window or a coverage target. Its children are the label. Unlike [Progress](/intelligent-ui/components/status#progress), a Meter says nothing about work that runs.

| Prop     | Type     | Required | Notes                                                               |
| -------- | -------- | -------- | ------------------------------------------------------------------- |
| `value`  | number   | Yes      |                                                                     |
| `max`    | number   | No       | Above zero; 100 without it, and then only the value is written      |
| `mark`   | number   | No       | A line across the bar, such as a target, named under it             |
| `unit`   | string   | No       | Written after the value and the max, a percent sign without a space |
| `tone`   | `UiTone` | No       | Colors the value and the bar                                        |
| `detail` | string   | No       | A muted line under the bar                                          |

```ui
<Meter value={142} max={200} mark={160} unit="k" detail="Compacts at 160k">Context</Meter>
<Meter value={71} unit="%" mark={80} tone="warning" detail="Target 80%">Coverage</Meter>
```

A screen reader hears the label, the value against the max, the mark and the tone in words.

## Parts and Part

How a whole divides, as one bar. `Parts` holds only `Part`, one to six of them. A `Part` stands only inside `Parts`; its children are its label.

| Prop   | Type   | Required | Notes                                   |
| ------ | ------ | -------- | --------------------------------------- |
| `unit` | string | No       | Written after each value                |
| `layout` | string | No     | `rows` or `bar`; `rows` without one     |

| Part prop | Type     | Required | Notes                                                   |
| --------- | -------- | -------- | ------------------------------------------------------- |
| `value`   | number   | Yes      | Zero or more                                            |
| `tone`    | `UiTone` | No       | The color of the part; the next chart color without one |

```ui
<Parts unit="tokens">
<Part value={6100000}>Large model</Part>
<Part value={2400000}>Small model</Part>
</Parts>
```

Each part is a row with its value, its share of the sum and a bar against the largest part. With `bar` they divide one bar, over a legend with the same words.

## EntityList and Entry

Labeled facts about one thing. `EntityList` holds only `Entry`. An `Entry` stands only inside `EntityList`; its children are the value.

| Prop     | Type   | Required | Notes                                                                        |
| -------- | ------ | -------- | ---------------------------------------------------------------------------- |
| `layout` | string | No       | `tiles` or `list`; without it, a list once a value is longer than 24 characters, else two columns of tiles |

| Entry prop | Type   | Required | Notes                                                                   |
| ---------- | ------ | -------- | ----------------------------------------------------------------------- |
| `label`    | string | Yes      |                                                                         |
| `as`       | string | No       | What the value is, one of the kinds a [Column](#table-and-column) takes |

An Entry with `as` formats its value the way a table cell of that kind does, so `<Entry label="Took" as="duration">262000</Entry>` reads as a duration. A value the kind cannot read shows as written.

## Table and Column

Rows with named columns. `Table` holds only `Column`, which describes a field of the rows. Without Columns, the table shows the row keys.

| Prop   | Type             | Required | Notes                                                      |
| ------ | ---------------- | -------- | ---------------------------------------------------------- |
| `rows` | array of records | Yes      | At most 1,000 rows                                         |
| `sort` | string           | No       | A column key, with ` desc` behind it for the largest first |
| `note` | string           | No       | The key of a note on each row, under its first cell        |
| `total` | record          | No       | The last row, by column key; no sort moves it              |

| Column prop | Type   | Required | Notes                                                                     |
| ----------- | ------ | -------- | ------------------------------------------------------------------------- |
| `key`       | string | Yes      | The field of each row, 1 to 256 characters                                |
| `title`     | string | No       | The heading; the key without one                                          |
| `unit`      | string | No       | Written after each number                                                 |
| `as`        | string | No       | `text`, `number`, `bytes`, `duration`, `date`, `file`, `tag` or `percent` |
| `tones`     | record | No       | A `UiTone` per value of the column, such as `{"failed": "danger"}`        |
| `check`     | boolean | No      | Draws yes, partly and no as marks                                         |

A `duration` is in milliseconds. A `percent` is the number before the sign, so `12.5` reads as 12.5%. A `date` is milliseconds since the epoch or an ISO string. A `file` is a path in mono text. A value of the wrong kind reads as text, and a missing one as nothing.

The table arrives in the order of `sort`; a key that is no column is ignored. A person sorts by any column from its heading, and a second press turns the order around. Numbers, bytes, durations, percentages and dates sort by value, and text by the reader's language. Empty cells come last in either direction. Every heading says its order to a screen reader with `aria-sort`.

`tones` colors the tags of an `as="tag"` column by their text. A text it does not name stays gray.

A column with `check` draws `yes`, `partly` and `no` as marks, also written as `true` and `false`. Words after a colon or a comma stand beside the mark, as in `partly: read only`. Any other value reads as text.

```ui
<Table note="why" total={{"feature": "Works", "phone": "1 of 2"}} rows={[{"feature": "Read", "phone": "yes"}, {"feature": "Write", "phone": "partly: notes only", "why": "The rest needs a keyboard."}]}>
<Column key="feature" title="Feature"/>
<Column key="phone" title="Phone" check/>
</Table>
```

The instructions for the agent do not name `note`, `total` and `check` [yet](/intelligent-ui/host/compilation#components-the-agent-does-not-know), nor the `target` and `targetLabel` of a Chart.

A table written as Markdown between the parts of a block reads as a Table. Its cells are plain text, so a link in one keeps only its words.

## Chart

Labeled numeric series. Each row of `data` has a `label` and up to six numeric series by name. Its children are an optional sentence that says what the chart shows.

| Prop    | Type             | Required | Notes                                                      |
| ------- | ---------------- | -------- | ---------------------------------------------------------- |
| `kind`  | string           | Yes      | `bar`, `hbar` (horizontal), `stacked`, `line` or `area`    |
| `data`  | array of records | Yes      | At most 1,000 rows of scalars                              |
| `unit`  | string           | No       | Written after each value                                   |
| `title` | string           | No       | What the chart shows                                       |
| `tones` | record           | No       | A `UiTone` per series name, such as `{"failed": "danger"}` |
| `target` | number          | No       | A dashed line across the plot, such as a goal or a limit   |
| `targetLabel` | string     | No       | What the line is called; the number without one            |
| `good`  | string           | No       | `below` or `above`: the side of `target` that is good news |
| `now`   | boolean          | No       | Marks the bar or point of this moment on the reader's clock |

`title` stands above the chart. A series named in `tones` wears that tone in place of its palette color, and the legend shows the tone's icon beside its name.

One series draws without an axis. Bars say their values, or only the highest one where there is no room. A line says its highest point. With `good`, the bars on that side of the target are green, the best one says its value, and the target is named over the chart instead of drawn. `now` needs labels that are hours (`13`), times or dates, in order. Several series draw against an axis, and `stacked` draws columns where every label fits and rows where not, both with their totals.

A sentence between the tags stands over the chart, which is then only a small shape under it.

The instructions for the agent do not name `target`, `targetLabel`, `good`, `now` and the sentence [yet](/intelligent-ui/host/compilation#components-the-agent-does-not-know).

An `area` starts at zero. A `line` takes the range its values run through. A value that is not a finite number is a gap. A chart without a usable series, or with numbers it cannot scale, draws as its data.

Bars and `hbar` grow from zero in either direction, so negative values work. Stacked data with a negative value draws as side-by-side bars, with a note. A drawing holds the first 60 rows and six series and names what it leaves out, with every value a press away. More than six series get `too_many_series`. The chart truncates labels that do not fit.

```ui
$weeks = [{"label": "W1", "opened": 12, "closed": 9}, {"label": "W2", "opened": 8, "closed": 14}]
<Chart kind="stacked" title="Issues per week" tones={{"closed": "success"}} data={$weeks}/>
```

## Shifts and Shift

Values before and after a change, each pair as two bars. `Shifts` holds only `Shift`, 1 to 24 of them. The children of a `Shift` are its label. The instructions for the agent do not name them [yet](/intelligent-ui/host/compilation#components-the-agent-does-not-know).

| Shifts prop   | Type   | Required | Notes                             |
| ------------- | ------ | -------- | --------------------------------- |
| `unit`        | string | No       | Written in the legend             |
| `beforeLabel` | string | No       | `before` without it               |
| `afterLabel`  | string | No       | `after` without it                |

| Shift prop | Type     | Required | Notes                                                   |
| ---------- | -------- | -------- | ------------------------------------------------------- |
| `before`   | number   | Yes      | Zero or more                                            |
| `after`    | number   | Yes      | Zero or more                                            |
| `detail`   | string   | No       | What it was measured under                              |
| `change`   | string   | No       | What the difference comes down to, in the agent's words |
| `tone`     | `UiTone` | No       | Colors the change                                       |

```ui
<Shifts unit="Mbit/s">
<Shift before={6.3} after={16.9} detail="20 Mbit/s, 1% loss" change="2.7x as fast" tone="success">Bad wifi</Shift>
<Shift before={48.2} after={48.1}>Cable</Shift>
</Shifts>
```

The two bars of a pair share a scale, and no pair shares one with another, so pairs of very different sizes stay readable.

## Weather

The weather at a place, with its children as the sentence beside the temperature.

| Prop          | Type             | Required | Notes                                                                                      |
| ------------- | ---------------- | -------- | ------------------------------------------------------------------------------------------ |
| `condition`   | string           | Yes      | `clear`, `partly`, `cloudy`, `fog`, `drizzle`, `rain`, `snow`, `thunder` or `wind` |
| `temperature` | number           | Yes      | In whole degrees, on the scale the person uses                                              |
| `facts`       | array of strings | No       | Up to four short remarks under it                                                          |

```ui
<Weather condition="partly" temperature={4} facts={["Wind SW 4", "Sunset 16:41"]}>Dry until 14:00, then rain</Weather>
```

## NowPlaying

Music, radio or video that plays. It only shows what plays and has no buttons.

| Prop       | Type                         | Required | Notes                                                    |
| ---------- | ---------------------------- | -------- | -------------------------------------------------------- |
| `title`    | string                       | Yes      |                                                          |
| `detail`   | string                       | No       | Such as the artist or the episode                        |
| `place`    | string                       | No       | Where it plays, such as a room or a device               |
| `kind`     | `music`, `radio` or `video` | No       | Picks the icon; `music` without it                       |
| `paused`   | boolean                      | No       |                                                          |
| `position` | number                       | No       | Seconds played; a bar shows once `duration` is there too |
| `duration` | number                       | No       | Seconds in all                                           |
| `ends`     | string                       | No       | Words in place of what is left, such as "Ends 23:20"     |

```ui
<NowPlaying title="Random Access Memories" detail="Daft Punk" place="Living room" position={740} duration={3480}/>
```
