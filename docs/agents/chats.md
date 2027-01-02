# Chats and turns

A chat is one CLI session with a thread. `ChatCore` keeps a `ChatSession` per chat, which owns the CLI process, the thread items, the queue and the open requests. The requests below are those of the [contracts](/agent-contracts/requests), and `host.chats` has a method for each.

## Creating and attaching

`chat.create` makes a chat or loads it from disk. Defaults for a new chat:

| Setting | Default |
| --- | --- |
| `provider` | Claude Code |
| `cwd` | The environment's `HOME`, else the user's home |
| Model | The catalog's default |
| Account | The CLI's default, or the one last picked |
| `runtimeMode` | `full-access` |

Set all of them in an app. A loaded chat keeps its provider, folder, account and model. Change those with `chat.configure`, which runs `admit` and `runtimeModeFor` again.

The CLI starts on the first message, not on create, and stays up between turns. A CLI that went down restarts with its session on the next message. `chat.attach` returns the thread and streams its events to that client.

## Sending

`chat.send` returns `{ queued, turnId }`. During a turn, a message waits in `info.queue` (`delivery: "queue"`, the default). With `delivery: "steer"` it joins the running turn, and the reply carries that turn's id. Slash commands, active goals and backends without `steerTurn` still queue.

A client that names a `requestId` may repeat a send whose answer it lost. The message keeps the id, so a repeat after the host restarted answers as the first one did and sends nothing twice.

`ChatSession.sendInput` delivers what a person sends. `ChatSession.send` queues the host's own follow-ups for a new turn. `chat.unqueue` takes a message back for editing, or fails with `request-not-found` when it already went. `chat.sendNow` hands a queued message to the agent at once: it steers it into the running turn, or, where that turn cannot take it, moves it to the front and stops the turn. Stopping a turn or hitting the usage limit can pause the queue (`queuePaused`), so check the info before you count on the rest going out.

### A message sent into the turn

Until the CLI takes it, a steered message is in `info.queue` with `steering: true`, ahead of the tasks. `chat.send` waits a few seconds for the CLI and then answers `queued: true`. Once taken, the message leaves the queue and is in the thread under `steeredItemId(message.id)`.

- When the turn ends before the CLI took the message, it goes out in a turn of its own ahead of the next task. Several go out in the order they were sent. It is no task, so a list the person paused or that waits for an answer does not hold it. That list waits on after its turn.
- After a stop, an error or a limit nothing sends it by itself. It stays in the queue with `undelivered: "unsent"`.
- When the CLI never confirmed it, or the host restarted meanwhile, the agent may have it. It stays with `undelivered: "unsure"`, and nothing sends it again by itself.

`chat.sendNow` sends an undelivered message and `chat.unqueue` drops it. Both refuse one the CLI is taking in at that moment. Tasks do not wait for an undelivered message.

### A list of tasks

Messages that queue during a turn go out one per turn, so a person can write the next tasks while the agent works on the first. `info.queueStarted` keeps what went out, with how each turn ended, until nothing waits and the last one is over.

- `chat.moveQueued` changes the order, and `chat.stopQueue` pauses the list after the running turn or lets it go on. The pause survives a restart, a `chat.sendNow` and a message to the agent.
- A task counts as finished once its turn ended and no subagent or workflow it left in the background still works. Background commands hold nothing, since a server never ends. Claude Code opens a turn of its own to report on that work, and the list waits for it.
- A question the CLI asks through its own tool holds the turn, so the list waits by itself. One the agent only writes has no signal in any CLI. The session reads the last line of the turn's last reply: when it ends in a question mark, or the reply offers a choice in a UI block, it sets `info.queueAsked` and sends nothing. A question with more text after it counts as none.
- While the list waits for the person, what they send goes to the agent ahead of it, and the list goes on once that turn is done. With `listed: true` the message joins the list instead. `chat.sendNow` on the next task goes on without an answer.
- A stop, an error or a limit pauses the list. There a message joins the back and lets the list go on, unless it is sent with `delivery: "steer"`, which goes to the agent first.

Claude Code reads a steer only once its running tool call returned. When a person steers and a shell command of the main agent has run for 10 seconds, or gets there while the steer waits, the Claude backend asks the CLI to move that command to the background. The command runs on, is in `info.background` where `chat.stopTask` stops it, and its end wakes the agent. A shorter command, a command of a subagent and a CLI with background tasks turned off keep the steer waiting. Another call of the same step that still runs, such as a web fetch or an MCP call, does too, even once the command moved. So does a message through `steerMessages`, which never moves a command. A backend of your own reads `byPerson` on the `TurnInput` to tell the two apart.

Clients get deltas joined into fewer events. The host's thread always holds the whole text. `chat.status` goes to every client with the chat's info and a summary of open requests. A turn is `running`, `done`, `aborted` or `error`. `info.running` only says whether the process lives. An idle chat can still run a background shell or subagent.

## Approvals and questions

A pending approval or question is an item with a `requestId`. `chat.approve` answers with `allow`, `allow-always` or `deny`, plus an optional reason. `allow-always` grants the rule the CLI proposed, nothing wider. `chat.answer` answers a question by question id. `chat.dismiss` leaves an `async` question by item id. A request already settled elsewhere fails with `request-not-found`.

Stopping a turn settles its open requests. Optional Codex questions outlive their turn and keep the chat at `needs-you` until answered or dismissed. The answer starts a new turn if Codex has finished.

For a question the CLI never asked, such as a card a context command waits on, call `holdForPerson(chatId, key)`. The chat shows `needs-you` while its turn runs, and `releaseHold(chatId, key)` clears it once the last key is released. The card, its answer and its timeout stay with your app.

`relocate(chatId, cwd, during?)` moves a loaded chat to another folder on the same conversation:

- The CLI ends before `during` runs, so your app can move files freely.
- `admit` checks the new folder first. A refusal leaves the CLI running.
- Messages sent meanwhile queue and go out in the new folder. Outbox wakes are turned away.
- It resolves with the chat's info once the new record is on disk, then emits an info event.
- A throw from `during` or the write keeps the old folder.
- It fails with `chat-busy` while a turn, background work, an open request, a hold, an active goal, a start or another relocation holds the chat.
- Until it settles, `clear`, `restart`, `compact` and account changes fail with `chat-busy`, and `kill` waits. Check `isRelocating(chatId)` before your own forks and copies. An outbox handler that opens a turn answers `wait` while `WakeChat.relocating?.()` is true, as `deliverMessageHandler` does.

## Subagents

`chat.subagent` reads a delegated agent's conversation from the CLI's transcript, a page at a time. With `watch: true` it sends `chat.subagentChanged` as it grows. `chat.stopSubagent` stops a subagent a task opened, and its parent and siblings go on. It fails with `subagent-stale` during a turn of another process. Otherwise it only marks the row stopped. `chat.stopTask` stops one background shell, monitor or MCP call, where the CLI supports it. An MCP call Claude Code moved to the background is in `info.background` with the kind `monitor`. A Claude skill with `context: fork` that a person runs has no tool call behind it, so its row carries the agent's own id as `toolUseId`.

A subagent row with `origin: HOST_TASK_ORIGIN` and a `childId` reads that child's chat instead of a CLI transcript. Stored children load on demand. Watches report changes against the parent row, go along when `syncTaskRow` says the task went to another agent, and end when the client disconnects or releases the watch, or when the parent is cleared or removed. A watched parent stays in memory, also when nobody has it attached. `subagentItems` reads the full child conversation. Pass `stopNode(nodeId, reason)` as the third argument of `stopSubagent` to stop host-managed work; the host decides how a node stops. A fork copies the rows of its original and they are never written again. Give the optional `taskOf(taskId)` hook, and a row reads and stops the child its task has now, a settled task is left alone, and a stop from a chat that did not give the task is refused with `task-of-other-chat`. A task the hook does not know gives `task-not-found`. A task whose child has no stored chat remains a host operation.

### Task rows

The core writes the row of each task a chat gave, so a host writes none. The `taskRows(chatId)` hook returns the chat's `Task`s. The core lays a row for each when the chat opens and `syncTaskRow(task)` rewrites one when its task changes. A row is a background subagent item with the id `taskRowId(task.id)` (`task-<id>`), which is also its `toolUseId`, and `origin: HOST_TASK_ORIGIN`. A client reads the task back from a row with `taskIdOfRow(row)`, which is `null` for a row the CLI opened itself. A cancelled task also gets one warning note; `ChatCoreOptions.taskRemovedReason` words the reason when the task has no result, and defaults to "it was removed".

A clear hides the rows of the tasks the chat gave at that moment for good. The core keeps those ids in the record's extras as `clearedTaskIds`, so a reload and a later `syncTaskRow` leave the rows hidden.

### Sidecars

A sidecar is what a host keeps per chat beside its record, as a `ChatSidecar` with three optional members. `owns(name)` says whether a file in the chats folder is one of its files, so the chat list skips it. `removeChat(chatId)` removes what is kept when the chat is cleared, deleted or removed. `copyChat(from, to, kept)` gives a fork its part, where `ForkKept` says which messages (`item`) and visuals (`visual`) the fork took over. The core registers its bookmarks and visuals itself; pass the rest in `ChatCoreOptions.sidecars` and fork with `core.copySidecars`.

```ts
const plans: ChatSidecar = {
    owns: (name) => name.endsWith('.plans.json'),
    removeChat: (chatId) => rm(planFile(chatId), { force: true }),
    copyChat: (from, to) => copyFile(planFile(from), planFile(to))
};

new ChatCore({ ...options, sidecars: [plans] });
```

## Goals

`/goal <objective>` sets a goal and `/goal` alone shows its state. `/goal pause`, `/goal resume` and `/goal clear` act on it. The goal is `info.goal`. Claude Code pursues it within one turn. Its check sees only the CLI's own background work, so while a task the chat gave still owes it a wake (`taskRows`), the turn ends at the check instead of sending the agent on, and the goal stays active until the wake's turn checks it again. When Claude Code ends a turn because its Stop hooks sent the agent back too many times in a row, the goal is paused with a note, and the next message takes it up again. Codex opens further turns itself until the goal is met. Stopping a Codex turn pauses its goal first.

While a goal is active, messages queue, `delivery: "steer"` included. `chat.goal` pauses, resumes or clears without a turn on a CLI with goal calls. Otherwise it sends `/goal` as a turn and fails with `chat-busy` during a turn. A met goal clears from `info.goal` on the next message.

## Searching and resuming

`searchThreadItems(items, query, { limit })` from `@adecore/agents/chat` returns up to `limit` hits, each with a snippet, for the user and assistant messages that match. The newest hits come first. A message is matched as it reads once drawn, without Markdown marks or link targets, and any run of white space counts as one space. An address (`https://example.com`, `example.com/docs`) also finds the messages that link to it, and a query with `*`, `_` or a backslash the messages whose source holds it, such as `src/__tests__/lexer.ts`. A UI block is matched by its text fallback.

`findClaudeSession(projectsDir, sessionId, cwd?)` returns the path of a Claude session's transcript, searching `cwd`'s project folder first. It caches the location, so call it as often as you need.

`listClaudeSessions` and `listCodexSessions` from `@adecore/agents/chat` list CLI sessions started outside your app, newest first, as `ExternalSession` records. They read through a `SessionFs`, and `nodeSessionFs()` reads the real disk. Both reject when the sessions folder is there but cannot be read, so show that to the user instead of an empty list. Both leave out Codex forks and subagents (`isForkOrSubagent`).

## Visuals

A [visual](/agent-contracts/visuals) is a page an agent publishes in a chat, through a command of your app. That command calls `host.chats.publishVisual(chatId, { title, html, maxHeight?, layout?, heights?, turnId? })` and gets the `ChatVisual` back. The chat need not be loaded. A visual published during a turn belongs to it unless the input names another. `listVisuals(chatId)` returns the visuals in publish order, and `chat.removeVisual` removes one.

`VisualStore` keeps the list in `chats/<id>.visuals.json` and each page as an attachment, so `host.chats.attachment(chatId, visualId)` returns it as `text/html`. Publishing injects the bootstrap of `injectVisualBootstrap` and checks `VISUAL_LIMITS`. A page that breaks one fails with `visual-invalid` or `visual-too-large` and a message for the agent. Changes reach attached clients as `chat.visuals`, and `chat.attach` returns the list too.

Clear and `chat.kill` remove a chat's visuals. A core of your own that forks chats copies them with `visuals.copyChat(fromChatId, toChatId, keep?)`. `removeChat(chatId)` cleans up after a failed fork. Never serve an attached `text/html` file on your app's own origin (see [Serving a page](/agent-contracts/visuals#serving-a-page)).

## Stopping and removing

| Request                                 |                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `chat.cancel`                           | Stops the turn and keeps the conversation. With `subagents`, also ends the agents the chat opened. |
| `chat.clear`                            | Starts the chat over. Refused with `chat-busy` during a turn, unless `force`.                    |
| `chat.compact`                          | Folds the context, natively or by prompt, as the CLI's `compaction` capability says. Either way it opens a turn without a message of the person, which leaves one `compaction` item and moves `usage` to the size after the fold. Refused with `chat-unsupported` while the chat still owes a new CLI session its earlier conversation as text (a fork to another CLI, a conversation the CLI lost), since that goes along with the next message. |
| `chat.restart`                          | Ends the CLI and keeps the conversation. The next message resumes it in a fresh process that reloads skills, plugins and servers. Fails with `chat-busy` while a turn, request or background work holds the process. |
| `chat.kill`                             | Removes the chat (record, log, attachments, bookmarks, visuals) and ends its CLI.               |
| Detaching or disconnecting              | Stops streaming to that client. The chat goes on.                                                |
| `ChatCoreOptions.unloadAfterMs`         | Takes a chat out of memory once nobody read it or watched one of its tasks for that long and it has no turn, request, hold, move or owed resume, and its CLI holds no background work or goal. A CLI left idle ends with it. Its info stays in `chat.list`; the next create, attach or note loads it from its record, as after a restart, and the next message resumes the conversation in a new process. `unloadIdle(chatId)` does it at once. Needs a store. |
| `ChatCoreOptions.releaseProcessAfterMs` | Ends the idle CLI of a chat that said nothing for that long, whoever reads it, under the conditions of `releaseProcess`. The chat stays, and its next message resumes the conversation in a new process. A CLI that still holds work is asked again after the next thing the chat says. |
| `releaseProcess(chatId)`                | Ends the CLI of a loaded chat under the same conditions and keeps the chat in memory, for a host that knows a chat's work is over. Answers whether a process ended. |
| `host.close()`, `ChatCore.shutdown()`   | Writes every thread, ends every CLI and settles once they exited. Loading a chat is refused with `host-closing` from the start. A record that is being read for a load is waited for; a callback of the host, such as `opened`, is not. |

Ending a CLI closes its input, then sends SIGTERM and SIGKILL to its process group. `chat.kill` does not wait. `shutdown` does. Process groups are POSIX, so check ending on every platform you ship.

## Restarts

A turn running when the host went down loads as aborted, with a note from `notResumedNote`. If `onInterruptedRun` returns `true`, the host owes a resume instead and calls `recoverInterrupted()` and `resumeRun(chatId, turnId, attempt)` when ready. `endedAt`, `unownedReason` and `resumeWords` mark deliberate stops and word the resume.

A Claude Code turn that failed because the login no longer works leaves one error note that names the account and carries `signIn`. The next message starts a new process, which reads the renewed login. A refused API key keeps the CLI's own error, since logging in does not replace it.

The MCP servers that Claude Code could not start, or that need a login of their own, share one warning per start of the process. It gains names when more servers fail and drops those that connected, and a later start names only servers the chat has not named yet. A claude.ai connector that needs a login is left out, since Claude Code lists every connector, also the ones nobody logged in to.

A message the CLI had not taken yet goes out again as it was, with its attachments, instead of the prompt of `resumeWords`. The turn says so with `deliveryPending` until the CLI takes the prompt. A message whose history Codex refused waits the same way until a new thread takes it. A CLI that had just taken it without confirming it hears the message twice.

Messages that waited behind a turn nobody resumes stay in the queue, which loads as paused. One that was on its way into the turn loads as `undelivered: "unsure"`. A message that only waited for background work to end (`queueHeld`) goes out once the chat has loaded, since that work ended with the host.

A turn that hit the usage limit or an overloaded model ends as an `error` turn with a `limit`. Resuming it when the limit lifts needs `limitResume` on the core, which `AgentHost` does not install. `resumeAtReset` on a chat turns it off for that chat. `stop(chatId, reason)` on the core drops the resume; with `{ keepResume: true }` the chat keeps it and still shows its time, for a host that only puts the chat away and runs the owed work once it is back. Moving the chat to another account is always the person's choice.

Background work goes down with the host too. A chat that loads after a restart tells its agent in one note what it lost: the turn it was in, every command and monitor by its full text, and every subagent and workflow, with the advice to restart what is still needed. A resumed turn hears that note with its resume prompt. `recoverInterrupted()` also loads a chat that still listed commands in the background or whose queue waited for background work. When no turn of such a chat is taken up again, the core hands the `LostWork` to the `lostWork` hook. A host that wants the agent to hear it right away owes the chat a turn, and checks `owesRestartWake(noteId)` on the session before opening it.

A turn that was running when the host went down is an `InterruptedRun`: the chat, the turn and the attempt that would take it up. A session decides which turn it takes up, or why that turn ends. `ResumeWords` say how: what the CLI is told and the note a person reads. Let your own prompt tell the agent to check whether its last step went through before it repeats it, as the default one does.

### Replacing the host during a turn

A host that is replaced, such as by an update, can leave its CLIs running. Give the core a `runner` (`BackendRunner`) that runs the backends in a process of its own:

- `create(chat, launch, host)` makes the backend of a chat. It relays the calls and the events, and has `handOver(state)`: keep the CLI and `state`, and hold back what the CLI says from then on.
- `handsOver()` answers, as the host goes down, whether another one comes. `shutdown()` then hands over every chat with a running turn or background work and ends the idle CLIs, whose next message resumes the conversation anyway.
- `carriedChats()` and `carried(chatId)` give the next host what was left. A `CarriedBackend` has the `state`, `adopt(calls, host)` to go on with it and `drop()` to end it. `BackendCalls` are the callbacks of the launch the CLI may still use. Events reach `host` after `adopt` returned, the missed ones first.

`recoverInterrupted()` takes these chats up before it looks for interrupted turns, and `takeUpCarried()` does only that. The turn, its open tool calls and its requests go on where they were. A chat whose state came from an incompatible version, or whose CLI just got a prompt it did not confirm, falls back to the resume above. `outlivesHost(chatId)` says whether a chat would go on if the host were replaced now.

Make the backend in the other process with `createClaudeProvider` or `createCodexProvider`. Both launch by the version of their CLI, which `detectedVersion()` of the host's own provider gives: pass it as `installedVersion` to Claude and as `version` to Codex.

A runner passes errors on as they were, since a session acts on two of them. It starts a CLI once more after an `AgentTimeoutError`. A `ResumeFailedError` says the CLI did not take up its session, with what the CLI said as its `cause`; the second one for the same session starts a new session.

`limitedTurn(items)` returns the last turn of a thread when it stopped on a limit. `limitResumeAt(items, turn, now)` returns when the host takes it up again, or `null`: a usage limit at its reset, an overload after 1, 5 and 15 minutes. A session also needs the host's switch, a clock and a way to owe the resume.

## A lost session

A CLI can lose the session of a chat: its transcript is gone, or the API refuses the history Codex kept. The chat goes on in a new session by itself. The new session reads the thread as text in front of the person's message, through [`boundedTranscript`](/agents/tools#chat-transcripts) with 24 KB. The thread gets a note with the CLI's reason and one with that text. When a Codex thread or an ACP session is missing, a slash command goes out without the text, and the next message carries it.

Codex and ACP agents can also refuse a resume. A Codex thread that is missing, empty or damaged is lost, and so is an ACP session the agent does not have. The backend takes an archived Codex thread out of the archive and resumes it, and it is lost only if that fails. Any other failure may pass, such as an overload, a silence or an exit. The turn then fails with the CLI's message and the chat keeps its session. If the next message meets a failed resume too, it goes on in a new session.

## Parts of the core

These are the pieces a host meets when it assembles a core or a backend of its own:

- `PromptNotes` is what a host says in front of the next prompt, and `ChatReferences` the chats a person attached to a message and what the agent is told about them. It is handed the ids and, as `names`, how the text spells each where the client said so: that may be `Plan 2` for a view called `Plan`, so name it that way to the agent. Its own optional `names`, by id, stay with the message as `referenceNames`, so a rename leaves the chip in its sentence; a spelling the client sent wins over them. `ChatSendExtras.brief`, and `brief` on `ChatSession.wake`, is the host's instruction for that one prompt: it comes to `PromptNotes.next(brief)`, which places it among the rest (without notes it is heard as it is). A slash command hears nothing in front of it, so there the session puts the brief after the command, as `<command>\n\n---\n<brief>`, and the thread shows that message. A brief queued with its message goes out with it and no other, and is not kept across a restart.
- `ChatThread` is the state of one chat as a client sees it. Every change returns the event that describes it, so the host sends exactly what it applied.
- A backend gets a `TurnInput` per turn, answers an approval with an `ApprovalDecision` (`allow`, `allow-always` or `deny`), and reports to a `BackendHost` through `onEvent`.
- `ChatSpawnOptions` start a CLI with `spawnChatProcess`, and a `ChatChild` wraps one. A backend talks to the part of the child process that moves lines in and out, takes a signal and reports an exit, which a test replaces with a CLI in the same process.
- The two built-in backends take options of their own. `CodexClientInfo` is how the host names itself to the Codex app-server.
- `forkThreadOnce(spec, params)` forks a Codex thread up to a turn in a process of its own (`CodexProcessSpec`) and returns the new id.
- `ClaudeTitleReader` reads the title Claude Code gave a session from its transcript; a title a person set with `/rename` wins. `claudeProjectSlug(cwd)` is the folder name Claude Code gives a working folder. `suggestChatTitle` asks a CLI in its one-shot mode for a title, from a `ChatTitleInput`, and returns `null` when none answers in time.
- `runningInBackground(items)` returns the work a CLI goes on with after its turn ended: background subagents and workflows.
- `chatOpener(deps)` returns a function that opens the chat a turn is owed in.
- `ComposerPreference` is a stored runtime mode and model selection.
- `ChatErrorCode` is the union of the codes a `ChatError` carries; [Error codes](/agents/errors) explains them.

## Visual working files

`VisualStore.writeSource(chatId, name, html)` saves a source in `<home>/chats/<encodedChatId>.visuals/`, apart from the published page. The name ends in `.html` and has no folder. Sources share the visual byte limit. `writePreview(chatId, png)` writes a preview there.

`workspacePath(chatId)` returns the folder, and `prepareWorkspace(chatId)` creates it, owner-readable only. `removeChat` removes sources and previews with the visuals. Forks copy only published pages.

## Live UI sources

`ChatCoreOptions.uiFenceLanguage` sets the fence info string sessions compile (default `UI_FENCE_LANGUAGE`), and `core.uiFence` reads the name back. Write the agent's session note (`uiSessionNote`) with that name, so the note and the compiler cannot disagree. `ChatCoreOptions.intelligentUi` takes a `ChatUiHost` from `@adecore/agents/chat`. The host records what the writing chat may read and registers a fixed list of `ChatUiSource` entries. Each has argument and result schemas, `authorize`, and an abortable read. `authorize` checks both the recorded and the current rights, also before serving a cached value. Throw a `ChatUiRefusal(code, reason)` to give a refusal or failed read a stable code.

`ChatUiQueries` compiles against those schemas and freezes the first results and text fallback in the reply. It answers `ui.query` only for a client attached to that chat, after checking the stored block and bound inputs. Reads are rate limited and slow sources time out. Nothing refreshes in the background.

The recorded access lives in the chat record under `uiAccess` and never reaches a client. A fork records its own rights. After a restart, a read without complete saved access fails. `ChatCore.choose` passes only host-issued query values, and a client read id grants nothing.

A reply that drew UI keeps the block source in its `text`. `readableAssistantText(item)` from `@adecore/agents/chat` returns the text with each block replaced by its fallback. Use it wherever your app hands a reply to another agent, a notification or a search index.

`ChatUiHost.link` checks File, Diff, Commit and Node targets against what the writer could reach then and now. `ui.link` answers only for a stored, visible node in an attached chat. A missing or refused link stays plain text. `ChatUiHost.diff` reads the change an open Diff shows, from a `ChatUiDiffRequest`, and `ui.diff` answers it under the same checks. [Live queries](/intelligent-ui/host/queries) and [Links](/intelligent-ui/host/links) cover both sides.

## Choosing how a chat is named

Without a host policy, native titles stay native, and a CLI that names nothing itself (Codex, Grok and the other CLIs with a one-shot mode) uses `ChatCoreOptions.nameChat` after its first successful turn. A host that chooses a writer can also provide `titlePolicy(chatId, provider)`, returning `generated` or `native`. The callback is read when a title arrives or a generation begins, so an already open chat follows a changed choice.

Under `generated`, `nameChat` can name any provider's newly unnamed chat. Native backend titles and transcript reads wait for that result. A null result or a failed request allows an available native title afterward; it starts no second writer. Existing titles are retained. A clear invalidates pending generation and transcript reads, even before a backend reports a session id. Without `nameChat`, native titles remain available under either policy.

`buildTitlePrompt(prompt, answer)` and `parseTitle(output)` let a host use its own bounded, account-aware generator while keeping the package's title format. They cap the conversation input and accept a JSON title object; output without a valid title returns null.
