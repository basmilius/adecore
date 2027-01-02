# UsagePage

What the agent CLIs of a host cost over a period: the figures, a chart per day or hour, the projects, models and providers behind them, and the plan limits. The host scans the transcripts; the page only asks.

```tsx
import { UsageDialog, UsagePage, useMoney } from '@adecore/agents-react/usage';
```

<Demo src="agents/usage-page" />

```tsx
<UsageDialog open={open} onOpenChange={setOpen}>
    <ErrorBoundary label="Usage">
        <UsagePage key={scope.id} />
    </ErrorBoundary>
</UsageDialog>
```

`UsageDialog` is the frame; its content mounts only while open. `UsagePage` is the body and reads the host of its scope. Give it a `key` per host, since a picked account belongs to one host.

## What it shows

The figures are the switch of the chart: cost, tokens, sessions, output and cache savings. Pointing at a day, or reaching it with the arrow keys, puts that day in the large figure and the legend. An entry of the legend is a filter for the chart and the rows. Pointing at it dims the rest, and pressing it keeps the filter.

The tabs hold the projects, the models, the providers with their accounts, and the limits. A tab or a split of the chart with a single part is left out, and so is Limits on a host without plans. The chart draws at most six models or projects and folds the rest into one.

## Projects

Projects are off until you set `projects`, since folders mean nothing in every app. The rows take their name and mark from `useProjectLook` of the [host](/agents-react/guide/host). Work outside any folder, or in a folder that was removed, closes the list as Other. That row has no menu.

Every project has a menu, behind the button on its row and under a right click. It holds "Show in chart", and what `projectActions` returns above that:

```tsx
<UsagePage
    projects
    projectActions={(project) => (
        <Menu.Item onClick={() => openProject(project.folder)}>
            <Icon icon={FolderOpen} size={14} />
            Open project
        </Menu.Item>
    )}
/>
```

Return `null` for a project without actions. Usage outside any folder is not passed to `projectActions`.

## What it asks

While mounted, the page sends `usage.subscribe`, asks `usage.summary` for the period on screen, asks again on every `usage.changed`, and sends `usage.unsubscribe` on unmount. After every answer it asks `usage.summary` once more for the days right before, to say how much the figure moved. Today has no such comparison. A failed request keeps the old numbers and says so. Without a connection it shows the last numbers or an empty state.

A host from before the optional fields of the [summary](/agent-contracts/usage#summaries) still works. The page leaves out what such a host does not report: sessions per day and per row, projects in the chart, accounts under a provider, and the models in the bar of a project.

| Choice   | Values                                                  | Kept      |
| -------- | ------------------------------------------------------- | --------- |
| Period   | `today` (per hour), `7d`, `30d`, `90d` (per day)        | Yes, `7d` |
| Metric   | `cost`, `tokens`, `sessions`, `output`, `savings`       | Yes, `cost` |
| Currency | `USD`, `EUR` at the rate the summary carries            | Yes, `USD` |
| Account  | All, or one account once a CLI has several              | No        |

The period follows the viewer's calendar days and time zone. `windowFor(period)` builds that window, and `dayOf(date)` writes a date as the viewer's own `YYYY-MM-DD`. A period is a `UsagePeriod` and a metric a `UsageMetric`. The price table is in dollars, and the page can also show euros.

## Props

| Prop      | Type                             |                                                                                          |
| --------- | -------------------------------- | ---------------------------------------------------------------------------------------- |
| `pickers` | `ReactNode`                      | Controls of your own, first in the header, such as a picker of the host.                 |
| `notice`  | `(stale: boolean) => ReactNode`  | A line over the numbers about the host; `stale` is true while older numbers show. |
| `projects` | `boolean` | Adds the projects tab and the split of the chart per project. Off by default. |
| `projectActions` | `(project: UsageProject) => ReactNode` | The `Menu.Item`s of your app in the menu of a project. |

## UsagePane

The usage section of the settings dialog: the currency and a button to the page. `onOpenPage` lets your app swap the settings for the usage dialog.

<Demo src="agents/usage-pane" />

```tsx
<UsagePane onOpenPage={() => openUsage()} />
```

## Money and axes

Every price is in dollars. `useMoney()` returns the formatter of the chosen currency at the summary's rate, for an amount of your own beside the page. `niceScale(max, ticks?)` returns the round step and top of an axis. The other [number](/ui/formatting/numbers) and [date](/ui/formatting/dates) formatters come from `@adecore/ui/format`.

## State

`useUsageStore` holds the three [stored](/agents-react/guide/persistence) choices and, per scope, the summary, its request, its loading or failed state and the plan limits. A row always has `limitsTurn`, the place of the last settled read of the limits in the order they were asked. The page draws a picked host as a scope of its own, so browsing another host's spend never moves the limit bars outside it.
