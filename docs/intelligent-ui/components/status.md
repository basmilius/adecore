# Status

Summarize a result or show progress. Use one leading Summary; its children are inline prose, never headings or tables.

<Demo src="intelligent-ui/status" />

```ui
<Summary tone="warning" badge="1 failing" detail="Build 4812 on main">The release build passed, one smoke test failed</Summary>
<Callout tone="info" title="Retried once">The test failed again on a clean runner.</Callout>
<Callout tone="danger" title="Do not publish">The failing test covers sign in.</Callout>
<Progress value={312} max={500} tone="warning" detail="188 tests left">Tests run</Progress>
<Steps>
<Step state="done" detail="2 min">Build</Step>
<Step state="failed" detail="login.spec.ts">Smoke tests</Step>
<Step state="pending">Publish</Step>
</Steps>
<Tag tone="danger">blocking</Tag>
<Timeline>
<Event at="14:02" tone="warning" detail="p95 above 2 s">Alert fired</Event>
<Event at="14:09" tone="info">Rolled back the release</Event>
<Event at="2026-10-14T14:14:00+02:00" tone="success">Recovered</Event>
</Timeline>
```

Every `tone` is a `UiTone`: `neutral`, `info`, `success`, `warning` or `danger`. A tone states a meaning. Never infer one from a number going up.

## Summary

The result in one sentence, as its children. A Summary that opens the block is the head of its card and names it for a screen reader; later ones are subheadings. A block without one takes its name from the component it is about, such as `Findings`, when there is one.

| Prop     | Type     | Required | Notes                              |
| -------- | -------- | -------- | ---------------------------------- |
| `tone`   | `UiTone` | No       | The color of the badge             |
| `badge`  | string   | No       | How it stands, over the sentence   |
| `detail` | string   | No       | A line under the sentence          |

A `badge` of up to 32 characters is the large head of the block, in the tone, and the sentence explains it. A longer one is as small as the sentence. Without a badge the sentence is the head.

## Callout

A note that needs attention. Its children are the note.

| Prop    | Type     | Required | Notes                                    |
| ------- | -------- | -------- | ---------------------------------------- |
| `tone`  | `UiTone` | No       | The icon and the color; `info` without one |
| `title` | string   | No       | What to notice, over the note            |

The icon and the title have the color of the tone, and the note never does. A screen reader hears a success, a warning and a danger as a word before the note.

## Tag

A short status label. Its children are the label. A Tag may stand inside text.

| Prop   | Type     | Required | Notes |
| ------ | -------- | -------- | ----- |
| `tone` | `UiTone` | No       |       |

## Progress

Progress with a label. Its children are the label. Without `value` the progress is indeterminate; without `max` the value reads as a percentage.

| Prop     | Type     | Required | Notes                                           |
| -------- | -------- | -------- | ----------------------------------------------- |
| `value`  | number   | No       | Zero or more                                    |
| `max`    | number   | No       | Above zero                                      |
| `tone`   | `UiTone` | No       | Colors the count and the bar                    |
| `detail` | string   | No       | A muted line under the bar                      |
| `layout` | string   | No       | `count` or `segments`; `count` without one      |

The count leads over a thin bar. With `segments` the share does, over one segment for each step of the whole, up to twenty. A screen reader hears the tone as a word after the reading. The instructions for the agent do not name `layout` [yet](/intelligent-ui/host/compilation#components-the-agent-does-not-know).

For a value against a limit that is no work in progress, use a [Meter](/intelligent-ui/components/data#meter).

## Steps and Step

An ordered sequence. `Steps` has no props and holds only `Step`. A `Step` stands only inside `Steps`; its children are the step's label.

| Prop     | Type   | Required | Notes                                                                      |
| -------- | ------ | -------- | -------------------------------------------------------------------------- |
| `state`  | string | No       | `done`, `running`, `pending`, `failed` or `skipped`; `pending` without one |
| `detail` | string | No       | Muted text under the label, such as a file or a time                       |
| `until`  | string | No       | What makes the step done, on a line under it                               |

The steps stand on one rail with their state as an icon, under how many of them are done. A `skipped` step, and one that failed or runs without a detail, also says its state in a word; a screen reader hears the state of every step. A `running` step spins while the block streams or reads live data, and is a still dot after that. The instructions for the agent do not name `until` [yet](/intelligent-ui/host/compilation#components-the-agent-does-not-know).

A list of tasks written as Markdown (`- [x] Build`) between the parts of a block reads as Steps.

## Timeline and Event

Events in time order. `Timeline` has no props and holds only `Event`, at least one. An `Event` stands only inside `Timeline`; its children are the title.

| Prop     | Type     | Required | Notes                                                                  |
| -------- | -------- | -------- | ---------------------------------------------------------------------- |
| `at`     | string   | Yes      | `HH:MM[:SS]`, `YYYY-MM-DD` or an ISO date-time with an optional offset |
| `tone`   | `UiTone` | No       | The color of the dot; the tone is also spoken to a screen reader       |
| `detail` | string   | No       | Muted text under the title                                             |

Events with a date and a time are grouped by day, under a heading such as "Today", so each row shows only its time. Where no event has a time, each row names its day.

The host formats the time for the reader's language and region, with the year when it is not the current one. Without an offset, a time, date or date-time reads as written in every time zone. A lone `HH:MM:SS` keeps its seconds; fractions are dropped. With an offset (`Z`, `+02:00`, from `-12:00` to `+14:00`), it is an instant shown in the reader's time zone. Other offsets are refused.

An `at` in no known format still draws as written, with an `unreadable_time` warning for the agent. Events draw in the order written, so the agent sorts them.

`time` is an alias of `at`: the compiler reads it as `at` with a `renamed_prop` warning, or refuses it with `refused_prop` when `at` is written too.

A screen reader hears each row's time, title, tone (unless neutral) and detail. A `Timeline` that draws no `Event`, also after `Each` or `Show`, fails as a whole and shows as text.

A host that draws an `Event` itself reads `at` with `parseUiEventTime(at)` from `@adecore/intelligent-ui/event-time`. It returns a `UiEventTime`, or `null` for unknown text, which the host shows as written. `kind` is `time`, `date` or `datetime`, and `date` is a `Date`. `seconds` is true when a lone time wrote seconds. When `written` is true there was no offset, and `date` holds the written parts in UTC: format it with `timeZone: 'UTC'` from `@adecore/ui/format`. When it is false, `date` is an instant for the reader's zone.

The instructions for the agent do not name the components below [yet](/intelligent-ui/host/compilation#components-the-agent-does-not-know). A block that holds one compiles and draws.

<Demo src="intelligent-ui/work" />

## Flow and Hop

How something works, as numbered hops in order. `Flow` has no props and holds only `Hop`, 1 to 32 of them. The children of a `Hop` are its title.

| Hop prop | Type   | Required | Notes                                                |
| -------- | ------ | -------- | ---------------------------------------------------- |
| `at`     | string | No       | When it happens, as written, in a column of its own  |
| `detail` | string | No       | What happens, under the title                        |
| `aside`  | string | No       | The way it goes otherwise, on a line of its own      |

```ui
<Flow>
<Hop at="0 s" detail="This happens on every train ride.">The phone reports a new network</Hop>
<Hop at="+2 s" aside="With an answer nothing changes">The app asks whether the route still works</Hop>
</Flow>
```

## Countdown

The time left until a moment, counted by the reader's clock, so it stays right in a block that was written hours ago. Its children say what it leads to.

| Prop    | Type   | Required | Notes                                                                                |
| ------- | ------ | -------- | ------------------------------------------------------------------------------------ |
| `until` | string | Yes      | `HH:MM` for today, `YYYY-MM-DD`, or both with a `T` between and an optional offset  |
| `from`  | string | No       | The start of the period, written the same way; with it the block shows how far it is |

A period of up to two hours is drawn as blocks of about ten minutes, a longer one as a bar.

```ui
<Countdown until="2027-01-29" from="2026-12-01">The site goes live</Countdown>
```

## Schedule and Run

What is planned or runs by itself, a line per run. `Schedule` has no props and holds only `Run`, 1 to 50 of them. The children of a `Run` are its title.

| Run prop | Type                                                       | Required | Notes                                                          |
| -------- | ---------------------------------------------------------- | -------- | -------------------------------------------------------------- |
| `at`     | string                                                     | Yes      | A time or date as an [Event](#timeline-and-event) takes, or words |
| `state`  | `planned`, `running`, `done`, `failed` or `paused` | No       | `planned` without it, which only a screen reader hears         |
| `detail` | string                                                     | No       | At the end of the line                                         |
| `project` | string                                                    | No       | The id of its [Project](/intelligent-ui/components/links#projects-and-project), as a chip |

```ui
<Schedule>
<Run at="03:00" state="running">Backups</Run>
<Run at="Every Monday" detail="read only">Dependency updates</Run>
</Schedule>
```

## Lines and Line

A few short remarks, a line each behind an icon. `Lines` has no props and holds only `Line`, 1 to 20 of them. The children of a `Line` are the remark.

| Line prop | Type     | Required | Notes                                                                                                     |
| --------- | -------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `icon`    | string   | No       | `calendar`, `clock`, `commit`, `merge`, `message`, `moon`, `person`, `release` or `sun`; else that of the tone |
| `tone`    | `UiTone` | No       | Colors the icon                                                                                           |

```ui
<Lines>
<Line tone="success">The release is live</Line>
<Line icon="merge">Six pull requests merged</Line>
</Lines>
```

## Checks and Check

What was checked after a piece of work, and what was not. `Checks` has no props and holds only `Check`, 1 to 100 of them. The children of a `Check` say what it covers.

| Check prop | Type    | Required | Notes                               |
| ---------- | ------- | -------- | ----------------------------------- |
| `done`     | boolean | No       | `true` without it                   |
| `detail`   | string  | No       | Why it was not done, or what it saw |

```ui
<Checks>
<Check>Unit tests</Check>
<Check done={false} detail="No machine at hand">Windows</Check>
</Checks>
```

What was not done stands first, in sight. What was done folds under its count, unless nothing was left out.

## Findings and Finding

What a review or an investigation turned up. `Findings` has no props and holds only `Finding`, 1 to 50 of them. The children of a `Finding` describe it.

| Finding prop | Type    | Required | Notes                                                      |
| ------------ | ------- | -------- | ---------------------------------------------------------- |
| `title`      | string  | Yes      | The finding in one line                                    |
| `state`      | string  | No       | `confirmed`, `unexplained`, `accepted` or `fixed`          |
| `fix`        | string  | No       | What solves it                                             |
| `path`       | string  | No       | Where it is; a link like a [File](/intelligent-ui/components/links#file) |
| `line`       | integer | No       | From 1                                                     |
| `size`       | string  | No       | How much work the fix is                                   |
| `open`       | boolean | No       | `true` for a finding that starts open                      |

```ui
<Findings>
<Finding title="The picture shares a channel with the terminal" state="confirmed" fix="Send the picture over a channel of its own" path="src/channel.ts" line={40} size="M">A lost frame holds the terminal up.</Finding>
<Finding title="The first reading is late" state="unexplained">Seen twice in ten runs.</Finding>
</Findings>
```

Each finding is a line with its state, which opens on the rest.
