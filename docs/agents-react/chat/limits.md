# Limits

When a turn stops on the plan's usage limit or on an overloaded model, the chat says so until the next turn. The composer draws `LimitDock` itself; `LimitPill` is for a header that shows the chat without its thread.

```tsx
import { LimitDock, LimitPill, ResumeCompactionDock } from '@adecore/agents-react/chat/ui';
```

<Demo src="agents/limits" />

## LimitDock and LimitPill

`LimitDock({ chatId, info })` sits at the top of the composer. It says what stopped the turn and when the limit lifts, with a switch to resume then. `LimitPill({ chatId })` says the same in a few words, from the status every client gets. Both draw nothing while a turn runs or after a normal stop. `limitView(info, now)` returns their words: a pill, a title and when it goes on.

`chatStateOf(info)` from `@adecore/agents-react/chat` answers where a chat belongs in a list, as a `ChatState`: `needs-you`, `failed`, `paused`, `working` or `finished`. A usage limit is `paused`, and so is an overload the host tries again (`resumeAt`). An overload nobody tries again is `failed`. How the last turn ended comes before commands and subagents that still run beside the turns.

The switch sets the chat's `resumeAtReset` through `configure`, and shows only while the host's `useResumeAtReset(scopeId)` allows it. The host decides whether and when the chat resumes.

When another account of the CLI is on, signed in and has room, the dock offers to continue there (`continueOn`). The host decides whether that takes the chat over or forks it. The button names the account with the most session left; with several, a chevron opens a menu of all of them. Numbers older than ten minutes show their age on the button, as they do in the menu. In a composer under 320px only the tooltip and the label of the button say the age, which leaves the room to the account name. The menu marks an account that cannot read the conversation as continuing in a fork. Nothing switches without a press. While another account has no numbers yet, the dock asks the host for them once the link is up, with five minutes between two reads and at most three in a row. The chats of a host share those reads. A chat that comes on screen an hour after the last read starts a new row.

## ResumeCompactionDock

`ResumeCompactionDock({ tokens, onCompact, onDismiss })` offers to compact a long context before an idle chat resumes. The composer shows it past `RESUME_COMPACTION_TOKENS` after `RESUME_COMPACTION_IDLE_MS` without a turn, on a CLI that can compact; `resumeCompactionOffer` decides. Sending without answering keeps the whole history.
