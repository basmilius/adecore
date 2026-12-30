# Conversation

A chat is a `ChatInfo` and a list of `ChatItem`s. The info says what the chat is and does. The items are its thread.

```ts
import { ChatInfoSchema, ChatItemSchema, type ChatInfo, type ChatItem } from '@adecore/agent-contracts/chat';
```

## ChatInfo

The fields a client reads most:

| Field                                   |                                                                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `chatId`                                | Chosen by the client. Any nonempty string.                                                               |
| `provider`, `account`                   | The CLI that answers and its account. No `account` is the CLI's default account.                         |
| `cwd`                                   | The folder the chat works in, on the host's machine.                                                     |
| `selection`, `model`                    | The model and options asked for, and the model the CLI reported. An alias can make them differ.          |
| `runtimeMode`, `effectiveRuntimeMode`   | The permission policy asked for, and the one the running CLI confirmed (absent until then).              |
| `status`                                | `running`, `needs-you`, `idle`, `error` or `exited`.                                                     |
| `running`, `activeTurnId`               | Whether the CLI process is alive, and the turn in flight. A live process can be idle between turns.      |
| `queue`, `queuePaused`                  | Messages sent during a turn, in send order, each a `ChatQueuedMessage`.                                  |
| `queueHeld`                             | Set while the queue waits for work of the process to end before a change to the chat applies. Its `task` is the background task in the way, when it is one. Set too while the last task of a list still has subagents or a workflow at work. |
| `queueStarted`                          | The list so far: each message that went out of the queue while others wait, and the one the list began behind, oldest first, as a `ChatStartedTask` (`ChatStartedTaskSchema`) with its `state`. Absent without a list. Its text is cut at `CHAT_STARTED_TASK_LIMITS.text`. |
| `queueStops`                            | A person paused the queue: the running turn goes on, and nothing goes out after it.                      |
| `queueAsked`                            | The turn whose reply ended with a question, while the queue waits for the answer.                        |
| `background`, `delegating`              | Shell commands and monitors the CLI keeps running, each a `ChatBackgroundTask` (`ChatBackgroundTaskSchema`), and whether its own subagent still works. |
| `subagents`                             | The subagents at work and those that settled since the last message, in thread order, each a `ChatSubagentSummary` (`ChatSubagentSummarySchema`), at most `CHAT_SUBAGENT_LIMITS.perChat`. Past that number the oldest settled ones go first. A nested one names the call of its parent in `parentToolUseId`. A running one has `native` once its CLI named it. |
| `requests`                              | The approvals and questions waiting on a person, oldest first, at most `CHAT_REQUEST_LIMITS.perChat`.    |
| `usage`                                 | `ChatUsage` (`ChatUsageSchema`): context tokens, context window, cost, turns and an estimated context `breakdown`. `cacheTtlMs` and `cacheExpiresAt` give the prompt cache lifetime when the CLI reports it. `contextPending` is set after a compaction whose CLI named no size: the context tokens read 0 until the next count. |
| `limit`, `resumeAt`, `resumeAtReset`    | The limit the last turn stopped on, when the host resumes, and the chat's switch for that.               |
| `failure`                               | `ChatFailure` (`ChatFailureSchema`): set while the last turn is one that ended on an error. See [Failures](#failures). |
| `goal`                                  | `ChatGoal`: the objective, its status and progress. Absent without a goal.                               |
| `thinking`                              | `{ tokens }` while the model thinks: the CLI's running estimate, also for thinking it shows no text of. Absent otherwise, and from a CLI that gives no estimate. |
| `forkOf`, `hidden`, `suggestedTitle`    | Where a fork came from, a chat no list should show, and the CLI's session title.                         |

Read absent optional arrays (`queue`, `background`, `skills`, `subagents`, `requests`) as empty. The `breakdown` is a `ChatContextBreakdown` (`ChatContextBreakdownSchema`): an estimate of how many context tokens are tool output, files read, conversation and system, scaled to add up to the context size.

A wakeup the CLI scheduled for itself (Claude Code's `ScheduleWakeup`) is a `monitor` in `background` until its turn starts. Its time rides in the id: `scheduledWakeupId(ref, scheduledFor)` builds one, and `scheduledWakeupAt(task)` reads the time back, or `null` for any other task. A client that does not know wakeups still shows the row and its stop.

`holdsConversation(info)` says whether the CLI holds a conversation for the chat: it named a session or a turn is in flight. While it does, the chat cannot switch to a CLI or account that cannot read its transcripts. A clear frees the chat again, although `usage.turns` still counts earlier turns.

`chatActivity(info)` is the one answer to whether a chat is busy, from its `ChatInfo`: `waiting` while a person is asked, `working` while a turn is open, `delegating` while a subagent or workflow still works, `background` while only commands the CLI started run, `holding` while a request is open, a goal is active or messages are queued, and `settled` otherwise. A host picks the levels its question counts: keeping a machine awake counts `working` and `delegating`, a restart waits for `working`, `waiting` and `delegating`, and a step that follows a chat's last turn waits for `settled`. `@adecore/agents/chat` re-exports it.

## Items

`ChatItemSchema` is a union on `kind`. Every item has an `id`, a `createdAt` in milliseconds and a `turnId`, which is `null` outside a turn.

| `kind`       | Type and schema | What it is |
| ------------ | --- | --- |
| `user`       | `ChatUserItem`, `ChatUserItemSchema` | A message, with the `mentions`, `skills`, `chats` and `attachments` the person picked. |
| `assistant`  | `ChatAssistantItem`, `ChatAssistantItemSchema` | A reply. `streaming` is true while text still arrives. |
| `thinking`   | `ChatThinkingItem`, `ChatThinkingItemSchema` | A stretch of the model thinking before it answers; `endedAt` is `null` while it runs. |
| `tool`       | `ChatToolItem`, `ChatToolItemSchema` | A tool call: `input`, `output`, `state`, `progress`, file `changes` and a `workflow`. |
| `subagent`   | `ChatSubagentItem`, `ChatSubagentItemSchema` | An agent the chat delegated to: its prompt, `status`, `result` and `usage`. |
| `approval`   | `ChatApprovalItem`, `ChatApprovalItemSchema` | A permission request and its `decision`. |
| `question`   | `ChatQuestionItem`, `ChatQuestionItemSchema` | One or more questions, their `answers` once given, and a `state`. |
| `turn`       | `ChatTurnItem`, `ChatTurnItemSchema` | A run of the agent: `state` (`running`, `done`, `aborted`, `error`), cost, checkpoints, and the `limit` it hit. |
| `note`       | `ChatNoteItem`, `ChatNoteItemSchema` | Information, a warning or an error from the host, by `level`. |
| `compaction` | `ChatCompactionItem`, `ChatCompactionItemSchema` | The moment the context was folded, with the token count before it (`preTokens`) and after it (`postTokens`) when known. |
| `secret`     | `ChatSecretItem`, `ChatSecretItemSchema` | What became of a request for a secret: the `label` of what was asked for, the `outcome` (`saved`, `declined`, `timed-out`, `cancelled`) and the names of the values in `fields` when it asked for several. The host appends it; the value never appears, and the CLI never receives the item. |

The parts of an item have their own types:

- A tool's `state` is a `ChatToolState` (`ChatToolStateSchema`): `running`, `done` or `error`. Its `progress` is a `ChatToolProgress` (`ChatToolProgressSchema`): when it started, what the CLI says it does, and the output so far. Each of its `changes` is a `ChatFileChange` (`ChatFileChangeSchema`), `{ path, kind, diff }`.
- A tool that runs a workflow carries a `ChatWorkflow` (`ChatWorkflowSchema`), with its `phases` (`ChatWorkflowPhase`, `ChatWorkflowPhaseSchema`) and the `agents` it started (`ChatWorkflowAgent`, `ChatWorkflowAgentSchema`).
- A subagent's `status` is a `ChatSubagentStatus` (`ChatSubagentStatusSchema`): `running`, `done` or `failed`. Its `usage` is a `ChatSubagentUsage` (`ChatSubagentUsageSchema`): total tokens, tool uses and duration.
- An approval's `decision` is a `ChatApprovalDecision` (`ChatApprovalDecisionSchema`): `pending`, `allow`, `allow-always`, `deny` or `cancelled`.
- A question item holds `ChatQuestion`s (`ChatQuestionSchema`): an `id`, a `header`, the `question`, its `choices` and whether more than one may be picked.
- A turn's `limit` is a `ChatTurnLimit` (`ChatTurnLimitSchema`), see [Limits](#limits).
- A note about a message that waits may name in `stops` the background task it waits for. Offer to stop it (`chat.stopTask`) while `background` still lists that task.
- A note may carry the `message` another chat sent this one, a `ChatNoteMessage` (`ChatNoteMessageSchema`) with who sent it, their title and the text.
- A note about a turn that failed because the CLI's login no longer works has `signIn`, with the `account` id the turn ran under. Its text names the account and says to log in again. Offer that login where the client can start one.
- A note about a request a limit refused has that `limit`, a `ChatTurnLimit`, and the `parentToolUseId` of the subagent that made the request. Many can come at once, so gather them.
- A note about MCP servers whose tools the chat runs without names them in `mcpServers`. Keep it in sight after its turn. The list is empty once every server connected, and then the note may fold away.

`mcpOutcomeOf(answer)` reads how a call of an MCP tool ended from the envelope around its answer, an MCP result or Grok's: `ok`, `failed`, or `unknown` for an outcome of Grok's that it does not know. An agent may report such a call as completed either way.

`toolFileEdit(name, input)` reads the file an `Edit`, `Write` or `MultiEdit` call changes from its `input`, as a `ToolFileEdit`: the `path`, whether the call is a `write` of the whole file, and its `pieces` (`ToolFileEditPiece`, `{ before, after }`, one per edit). It returns `null` for any other tool, for a call without a `file_path` and for a `MultiEdit` without an `edits` list. It does not read the diffs a provider reports in `changes`. The thread's diffs, the summary of an approval and a host that tracks who wrote which line all read their edits through it, and `@adecore/agents/chat` re-exports it.

A running tool's `progress.output` holds only the last `TOOL_OUTPUT_TAIL` UTF-16 units. A tool `delta` carries only the new text, so grow the output with `appendToolOutput(output, text)`, which cuts it as the host does. Once the call settles, `output` replaces the progress.

A tool in `error` with `stopped` was cut off: a person stopped it, or its turn or process ended while it ran. It did not fail. Draw it neutral and leave it out of a count of failed calls; a client that ignores the field shows it as failed.

A tool in `done` with `outcomeUnknown` ended with an outcome the host does not know. It is no failure, but nothing says it went well either.

A subagent in `failed` with `stopped` was cut off the same way, on its item and in `ChatInfo.subagents`. Draw it as stopped and leave it out of a count of failures. A canceled task of the host carries no `stopped`; the task itself says it was canceled.

A `thinking` item with `stopped` was cut off: the turn was stopped or failed, or the process ended, before the thought finished. Say so where it shows how long it thought; a client that ignores the field shows it as a finished thought.

An `assistant` or `tool` item with a `parentToolUseId` is a subagent's work. Draw it under that subagent, not as the chat's answer. A subagent item's `itemsTruncated` means the thread holds only the start, and `chat.subagent` reads the rest. A workflow's agent has no call of its own, so `chat.subagent` names it as `workflowAgentRef(agentId)`. `workflowAgentIdOf(ref)` reads the id back, or returns `null`.

A person started every turn without `origin`. An agent turn with `taskFailed` was woken by a subagent that failed, and its `label` is that subagent's description. An agent turn with `wakeup` is one a wakeup the agent scheduled for itself started; a turn that ran before the wakeup's time gets it only once its end shows the wakeup started it. The host aborts a turn a restart could not resume and adds a warning note from `notResumedNote(reason)`. `abortedByMachine(turn, items)` tells it from a person's stop. A turn the host ended because the opening agent was stopped gets a note whose id starts with `ENDED_NOTE_PREFIX`, which `abortedByEnd(turn, items)` recognizes.


## Attachments

A client sends an upload, a `ChatAttachmentUpload` `{ name, mime, data }`, with `data` as base64 without a `data:` prefix. `ChatAttachmentUploadsSchema` checks the uploads of one message together. The thread keeps a `ChatAttachment` (`ChatAttachmentSchema`), `{ id, name, mime, size, path }`, where `path` is absolute on the host's machine.

| Limit                                  |                                       |
| -------------------------------------- | ------------------------------------- |
| `CHAT_ATTACHMENTS_MAX_COUNT`           | 8 per message                         |
| `CHAT_ATTACHMENT_MAX_BYTES`            | 10 MiB per attachment                 |
| `CHAT_ATTACHMENTS_MAX_BYTES`           | 10 MiB for all of a message together  |
| `name`, `mime`                         | 1 to 255 characters each              |
| `mentions`                             | At most 64                            |
| `skills`, `chats`                      | At most 16 each                       |

The limits count decoded bytes. The port enforces no frame size, so the transport must. `ChatSendPayloadSchema` requires nonblank text or at least one attachment. Its optional `delivery` is a `ChatDelivery` (`ChatDeliverySchema`, `"steer"` or `"queue"`), queueing by default. Steering returns the active turn id, queueing a new one. `listed: true` puts the message on the list wherever a message would go to the agent otherwise: behind a turn the CLI opened itself, and behind a queue that waits for the person.

A queued message with `steering` set was sent into a turn and is no task of the list. It has no item in the thread until the agent has it, and then one with the id `steeredItemId(message.id)`, so a client can draw one row before and after. `undelivered` says that it goes out only when the person sends it: `unsent` after a stop, an error or a limit, `unsure` where the agent may have it already. A client that knows neither field shows it as a queued message.

`attachmentBytes(data)` is the decoded size of base64. `attachmentImageMime({ name, mime })` returns `image/png`, `image/jpeg`, `image/webp`, `image/gif` or `null`. It trusts the declared type and checks the extension only for an empty or generic binary type. It never reads the bytes.

### Files named in the text

A person can name an attached file at its place in the sentence. On the wire that place is a readable label in the user text: `[Image #N]` for a picture, where N counts the pictures among the message's attachments in their order, and `[File #N]` for any other file, where N counts the attachments that are no picture. The two kinds count apart, so `[Image #1]` and `[File #1]` can stand in one message. No field carries the link, so a reader that does not know a label sees a plain sentence and the files as before.

```ts
imageToken(2); // '[Image #2]'
fileToken(1); // '[File #1]'
numberedImages(attachments); // the pictures, in the order their label counts them
numberedFiles(attachments); // every other attachment, in the order its label counts them
attachmentTokenRanges(text, { images: 2, files: 1 }); // [{ from, to, n, kind }]
```

`isChatImage({ mime })` is true for every `image/*` type, HEIC and SVG included, even where a provider takes no image block for it. Everything else is a file, also a type no client has an icon for and an attachment without a type. A `ChatAttachmentKind` is `image` or `file`.

`attachmentTokenRanges(text, { images, files })` returns every whole label in the text (`ChatAttachmentTokenRange`: UTF-16 offsets, the number and the kind), in reading order, whose number names one of the attachments of its kind. Anything else, such as `[File #3]` beside two files or `[File #1]` beside pictures alone, stays text: a mismatch never refuses a message. A label after a backslash, `\[Image #1]`, is text as well; a composer sends a label a person typed that way. That is all a machine needs to tell a model which file a label means.

Where a label is drawn as a pill is up to the reader that draws the message as Markdown, from its own parse of the text: never in code, a quote or a link. A name spelled like a label, such as `[Image #2]: https://example.com`, defines nothing, so a label never turns into a link by a number that changes with the order the files are named in.

### Quotes in a message

A message that quotes carries `quotes`, a list of `ChatQuote` (`ChatQuoteSchema`), on a send, an edit of a queued message, a queued message and a user item. The text stays the whole message as Markdown, so a reader that does not know `quotes` shows everything. One that does never has to guess what a blockquote is.

```ts
const text = '> Which port?\n\nKeep 4210.\n\n---\n\nThe rest is fine.';
const quotes: ChatQuote[] = [{ from: 0, to: 13, answer: { from: 15, to: 25 }, source: { kind: 'reply', itemId: 'item-7' } }];

messageParts(text, quotes); // the quote with its words, then { kind: 'text', from: 32, to: 49 }
quotedText(text, quotes[0]); // 'Which port?'
```

- `from` and `to` are UTF-16 offsets of the blockquote. `answer` is the text that answers it, and is absent for a quote without one.
- `source` (`ChatQuoteSourceSchema`, `ChatQuoteSource`) says what the quote is from. The only `kind` is `reply`, an assistant item of the chat by its `itemId`. A reader drops a source of a kind it does not know and keeps the quote.
- `QUOTE_BREAK` is the rule (`---`) between an answer and text that answers no quote. `messageParts(text, quotes)` returns the message in reading order as `ChatMessagePart`s, without that rule.
- `messageLine(text, quotes)` is the message for one line of a list: its first answer, or its first question while none is answered. A `ChatStartedTask` has that line as its `text`.
- `standingQuotes(text, quotes)` returns the quotes whose ranges fit the text and do not overlap. The host stores no others, and removes a source that names no assistant item of the chat. A wrong quote never refuses a message.

A host reads stored chats and queues that still have `quoteSource` as `quotes`, and writes only `quotes`.

## Approvals and questions

```ts
import { ChatAnswerPayloadSchema, ChatApprovePayloadSchema } from '@adecore/agent-contracts/chat';

const approval = ChatApprovePayloadSchema.parse({ chatId: 'chat-1', requestId: 'permission-1', decision: 'deny', message: 'Use the fixture instead.' });
const answer = ChatAnswerPayloadSchema.parse({ chatId: 'chat-1', requestId: 'question-1', answers: { layout: 'Compact' } });
```

A decision is `allow`, `allow-always` or `deny`. Offer `allow-always` only when the item has `canAllowAlways`, meaning the CLI proposed a rule and lets the person keep it. `allowAlways` holds its label and description. `reason` is why the CLI asks, in its own words, such as a path outside the chat's folder; it is absent when the CLI gave none, and `ChatRequestApproval` carries it too. A denial reason reaches the agent only when the provider's capabilities include `denyReason`. An answer maps question ids to text, and a picked choice's answer is its label, so keep both whole. Only an `async` question may be dismissed, with `chat.dismiss` and its item id.

A request may settle elsewhere first, from another client or the CLI's own prompt. The host then refuses with `request-not-found`, and the client reads the state again.

`ChatRequestSummary` (`ChatRequestSummarySchema`) is the shortened request in `ChatInfo.requests`. Its `kind` is a `ChatRequestKind` (`ChatRequestKindSchema`), `approval` or `question`. An approval carries a `ChatRequestApproval` (`ChatRequestApprovalSchema`): the tool, a one-line subject, and the file and file count of a change. `CHAT_REQUEST_LIMITS` says where the host cuts its texts. The schema has no `max`, so a bad cut never fails a whole `chat.list`. `truncated` marks a cut command or diff, and the thread keeps the whole call. `clipText(text, max)` cuts on a visible character boundary, never inside a surrogate pair.

## Bookmarks

A bookmark, a `ChatBookmark` (`ChatBookmarkSchema`), hangs on an item id, with an optional `name` and an `excerpt` of the message, within `CHAT_BOOKMARK_LIMITS`. Adding a bookmark to an item that has one keeps it and sets the name if given. Renaming to an empty name removes the name. Removing a missing bookmark is no error. Every change sends the whole list (`ChatBookmarksSchema`) to attached clients as `chat.bookmarks`.

## Visuals

A visual is a page an agent published, shown in the thread at its `at` time. It is no item. The list comes with `chat.attach` and as `chat.visuals`, and `chat.removeVisual` removes one. See [Visuals](/agent-contracts/visuals).

## Checkpoints and forks

A turn's `checkpointDiff`, a `ChatCheckpointDiff` (`ChatCheckpointDiffSchema`), lists the files changed since the turn started. Each is a `ChatCheckpointFile` (`ChatCheckpointFileSchema`) with `path`, `kind` (`add`, `update`, `delete`), lines `added` and `deleted`, and a unified `diff`. `omitted` says why a diff is empty (`binary` or `too-large`). `truncated` means more files changed than the list holds. `chat.turnDiff` returns `{ diff: null }` without a checkpoint, such as outside a repository. The contracts run no git.

A host may store values past `CHAT_PAYLOAD_INLINE_BYTES` apart from the thread. The item then carries the beginning and a `ChatPayloadRef` (`ChatPayloadRefSchema`), `{ id, bytes }`. On a tool it is `outputRef`, and on a turn `checkpointDiffRef`, whose diff lists every file but empties the later diffs. `id` is opaque. `chat.toolOutput { chatId, itemId }` returns the whole `{ output }`, and `chat.turnDiff` the whole diff. A client that ignores the refs shows the beginning.

`chat.fork` starts a new chat with the history up to a turn. It takes an optional `title` (at most `CHAT_FORK_TITLE_MAX`), a worktree on a new branch, and another provider, model or account. `chat.forkInfo` returns what a fork dialog offers: whether the folder is a repository, the branches taken, and a free one to suggest. `chat.continueOn` moves a chat that stopped on a limit to another account of its CLI. Where a fork lands is the app's business (see [Requests and events](/agent-contracts/requests#turns-and-forks)).

## Limits

A usage limit or an overloaded model is an `error` turn with `limit: { kind: 'usage' | 'overload', resetsAt? }`. `resetsAt` is absent when the CLI named no time. `ChatInfo.limit` repeats it for the header until the next turn opens.

## Failures

A turn that ends on an error leaves its chat `idle` while the CLI still runs, so the status alone reads as finished. `ChatInfo.failure` says otherwise: `at` is when the turn ended, and `kind` is `usage` or `overload` for a turn that stopped on a limit and `error` for anything else. It goes when the next turn opens. A turn a person stopped leaves none, and neither does an error outside a turn. A client gets it with `chat.status`, and it survives a restart of the host.

## Goals

`/goal` gives a CLI an objective it pursues over turns until met. `ChatInfo.goal` is a `ChatGoal` (`ChatGoalSchema`) with:

- `objective`.
- `status`, a `ChatGoalStatus` (`ChatGoalStatusSchema`): `active`, `paused`, `blocked`, `usage-limited`, `budget-limited` or `complete`.
- What the CLI counts: `checks` and `lastCheck`, or `tokensUsed`, `tokenBudget` and `secondsUsed`.

`chat.goal` (`ChatGoalPayloadSchema`, `ChatGoalPayload`) applies a `ChatGoalAction` (`ChatGoalActionSchema`: `pause`, `resume`, `clear`) without a turn. The `goals` capability says which actions a CLI takes.

## Generated images

A tool named `ImageGeneration` stores a `GeneratedImageInput` (`GeneratedImageInputSchema`): an optional attachment, the revised prompt and whether the image is transparent. `generatedImageAttachment(item)` returns the attachment or `null`. A failed generation keeps its error in the tool output. Image bytes never go in a chat item. An attachment may carry `width` and `height` in pixels. An assistant item may carry the provider's `phase`, such as `commentary` or `final_answer`.

## Waiting notes

`WAITING_NOTE_PREFIX` starts the note a parent gets when a delegated child waits on a question or approval. Recognize such notes by this prefix.


## UI blocks

An assistant item may carry blocks of components, and a few requests act on them. See [UI blocks in replies](/agent-contracts/ui-replies).
