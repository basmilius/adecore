# Charts and tiles

The parts of the [usage page](/agents-react/usage/usage-page), drawn from a summary. Fold it first with `deriveUsage(summary, metric)`.

```tsx
import { deriveUsage, labelEveryFor, useMoney } from '@adecore/agents-react/usage';
import { formatTokens } from '@adecore/ui/format';
```

<Demo src="agents/usage-parts" />

```tsx
const derived = deriveUsage(summary, metric);
const money = useMoney();

<UsageSummary metric={metric} costUsd={derived.costUsd} totals={derived.totals} sessions={summary.sessions} providers={derived.providers} />
<UsageChart slots={derived.slots} providers={derived.active} format={metric === 'cost' ? money : formatTokens} labelEvery={labelEveryFor(derived.slots.length)} />
<UsageTiles totals={derived.totals} cacheSavingsUsd={derived.cacheSavingsUsd} />
<UsageBreakdown summary={summary} metric={metric} providers={derived.active} />
```

- `UsageSummary` is the total of the period with its calls and sessions, and a legend row per CLI.
- `UsageChart` stacks a bar per slot by CLI, every slot of the period, an empty one included. `format` writes the values; `labelEvery` says which slots get a label.
- `UsageTiles` are the tokens processed, uncached and cached input, cache writes, output, and what the cache saved.
- `UsageBreakdown` cuts the period three ways behind tabs: by model, by folder and by day.

`deriveUsage` returns the chart's `slots`, the totals per CLI (`providers`), the CLIs with activity (`active`), and the period's totals, cost and cache savings. A slot is one bar with what each CLI put in it and the height of the stack. A total per CLI is a `ProviderTotal`, one row of the legend. `niceScale(max, ticks?)` returns the round step and top of the axis.

## Money and numbers

Every price is in dollars. `useMoney()` returns the formatter of the chosen currency at the summary's rate. `formatTokens` and the other [number](/ui/formatting/numbers) and [date](/ui/formatting/dates) formatters come from `@adecore/ui/format`.
