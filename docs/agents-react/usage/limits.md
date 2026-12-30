# Plan limits

What is left of each plan: the session and weekly windows of every CLI and account, as the host last read them.

```tsx
import { UsageLimits, UsageLimitsCard } from '@adecore/agents-react/usage';
```

<Demo src="agents/usage-limits" />

`UsageLimits()` is a section with a card per account: a bar and reset time per window, or why an account has no numbers, with sign-in when the host has `openLogin`. It reads the scope in context. The Limits tab of the [usage page](/agents-react/usage/usage-page) shows the same cards.

`UsageLimitsCard({ side, open, children })` shows the same numbers in a hover card over your own trigger. It asks the host only once opened, and says so when that read failed, above the last known numbers if it has any. `side` is `'top'` by default; `'left'` opens it beside a trigger at the window's right edge. `open` holds the card open while it is `true`, beside the hover, such as while a key of your own is down.

```tsx
<UsageLimitsCard>
    <Button variant="secondary">Plan limits</Button>
</UsageLimitsCard>
```

## An account in a menu

`AccountMenuItem({ kind, account?, mark, name, children?, value?, disabledReason?, onClick? })` is a menu row for an account: its name, the percent of its fullest window and a ring for at most three windows, the fullest ones. A tooltip beside the menu lists every window with its use, pace and time to reset, on hover and on keyboard focus. Numbers older than ten minutes, such as those of an account nobody used lately, show their age on the row and in the tooltip. After a failed read the row shows no ring, and the tooltip says so above the last known numbers and their age.

<Demo src="agents/account-menu" />

```tsx
<Menu.Popup>
    <AccountMenuItem kind="claude" account="claude-work" mark={<AccountDot color="amber" />} name="Work" onClick={start} />
</Menu.Popup>
```

- `account` is the account's id; without it the row is the CLI's own account. `mark` is what stands before the name, `children` what follows it, such as a tag.
- `value` makes the row a choice inside a `Menu.RadioGroup`.
- `disabledReason` disables the row, and its tooltip then gives that reason instead of the limits.

`AccountMenuItemProps` is its exported type. The row asks the host of the scope in context for its limits when it mounts, so mount it only while its menu is open, as the children of a `Menu.Popup` are.

## Reading the limits

`useUsageLimits()` returns the scope's `UsageLimitsSnapshot`, or `null` until the host answers. All views of a host share one read of `usage.limits` and follow `usage.limitsChanged` for as long as one of them is open. With every view closed the events go by, and the next view to open reads the limits again. After the last read or refresh failed, its entries carry `unavailable` with the reason `failed` beside their last known windows.

`useLimitGroups(limits)` groups the windows per CLI with the scope's accounts, one group per CLI, so a signed-out account still gets a row. It marks the entries of the snapshot you pass in the same way. A window without a reading is unknown, not room left.

## Lists

`LimitsList({ limits, now, compact? })` lists every CLI with its windows; `compact` suits a hover card. `AccountLimitsList({ groups, now, folded, onFoldedChange })` is a flat list of accounts for a hover card, each folding to a ring per window, with their age once they are older than ten minutes, or to "Last known numbers" after a failed read; the caller holds which are folded. `WindowBar({ window, now, compact, lastKnown? })` is one bar with usage and reset time; set `lastKnown` for a window from before a failed read.

A window past its reset time counts as empty in every view until the next read gives it new numbers. After a failed read it keeps the use it was last read at instead, without a reset time. A window with a reset and a length marks where an even pace would stand by now, and its `aria-valuetext` says whether usage is ahead or behind. `evenPace(window, now)` from [`@adecore/agent-contracts/usage`](/agent-contracts/usage) returns the mark in whole percent and `ahead`, `behind` or `even`, or `null` without timing.
