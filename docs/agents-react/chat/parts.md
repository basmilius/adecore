# Chat parts

Smaller pieces of the thread and composer, for a header, card or chat list of your own. Each reads the chat from its scope.

<Demo src="agents/chat-parts" />

| Component                              | Import                         |                                                                                                       |
| -------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `ChatActivity({ chatId })`             | `@adecore/agents-react/chat/ui` | The line over the composer: the chat's subagents and its background commands, each with a flyout. Nothing while there are none. |
| `BackgroundCommand({ chatId, task, running, onBack?, header?, fill? })` | `@adecore/agents-react/chat/ui` | A background command opened: its whole command with a copy button, how long it runs and the end of its output, read every second while `running`. `ChatActivity` opens it from a row of its flyout. `header={false}` leaves its name to a frame of your own, and `fill` lets the output take the height that is left. |
| `StatusIcon({ word })`                 | `@adecore/agents-react/chat/ui` | The mark of a `StatusWord`: `running`, `paused`, `done`, `failed` or `cancelled`.                     |
| `AccountPill({ chatId })`              | `@adecore/agents-react/chat/ui` | The account a chat runs under, only while its CLI has a choice of accounts.                           |
| `UploadThumb({ upload, lit?, label? })`| `@adecore/agents-react/chat/ui` | An image the composer holds, drawn from a thumbnail made in the page. `lit` draws the accent around it, for a picture whose pill in the text is under the pointer or the focus. `label` is what it is called in place of its name, such as with its number where two files share a name. |
| `ImageThumb({ source, ... })`        | `@adecore/agents-react/chat/ui` | An image that opens in a lightbox. `source` is `{ url, failure }`; without a URL it shows its `failure`. `aspect` (width over height) reserves its space before the bytes arrive, `menu` adds what the image offers on a right-click and in the lightbox, where copying it is always offered, `actions` go in the lightbox header, and `open` with `onOpenChange` control it. |
| `WelcomeGreeting({ chatId, now? })`    | `@adecore/agents-react/chat/ui` | The greeting over an empty chat, by the part of the day.                                              |

`backgroundTaskName(task)` and `backgroundTaskTime(task, now)` from `@adecore/agents-react/chat` say what a `ChatThreadBackgroundTask` does and how long it runs, the way the flyout's rows do.

`statusLookOf(word)` returns the look of a `StatusWord`: its icon, tone and whether it spins. `taskStatusWord(task)` returns a task's word (`paused` while it waits out a limit), from the task's status and whether it is paused.

`imageForDisplay(blob)` from `@adecore/agents-react/images` converts HEIC or HEIF to PNG and returns other blobs as they are. Call it before making a display URL or reading pixels; the decoder loads lazily.

`DisplayImage` from `@adecore/agents-react/chat/ui` takes native image props and decodes HEIC or HEIF when the browser cannot. Remote images must allow cross-origin reads.
