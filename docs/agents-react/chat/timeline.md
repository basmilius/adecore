# Timeline

The thread of one chat, with the composer docked under it. It needs a [`ChatScopeContext`](/agents-react/getting-started#a-scope) and a chat opened in that scope.

```tsx
import { Timeline } from '@adecore/agents-react/chat/ui';
```

<Demo src="agents/chat" />

```tsx
<Timeline chatId={chatId} composer={<Composer chatId={chatId} info={info} {...composerProps} />} />
```

The timeline fills its parent and scrolls on its own. Every flex parent down to it needs `min-h-0`, or it has no height. An empty chat shows the model and folder, or a greeting when the host's `useWelcome` says so.

## What it draws

- A turn opens with a header: a spinner and the time while it runs, a pause while it waits on the person, and what it did once it is done ("Worked, 2m 12s", "7 steps · 1 thought · 1 error"). A finished turn folds behind it. A turn that failed before it said anything keeps its last error in sight, and one that only replied gets no header.
- Consecutive calls fold into one line ("2 files, 1 command"), with the thought that led to them as its title. A running call counts in that line from its start: the line names it with its time (under a thought only the time), says how many run when there are more, and turns yellow while it waits for a permission. Opened it lists every call, and a running one opens to its output. A call opened that way stays open when others join it and once it settles. A failed call does not open its group; the closed line counts it ("1 failed").
- Requests a usage limit or an overloaded model refused gather on one line where it happened ("Hit the usage limit", "7 sub-agents failed"), also when they come from several turns and sub-agents. It counts sub-agents when each of them failed, and requests otherwise, since an agent can go on after a refused request. Opened it lists each failure with its time and the error as the CLI said it. Any other error keeps a line of its own.
- Color is a status: red for an error, yellow for what waits on the person. Everything that went well is gray.
- The files a turn changed gather in one card under its reply. A subagent's work hangs under its row.
- The to-do list an agent keeps during a turn is one card, where the agent began it, that follows every change. It stays in sight after the turn and closes once every step is done. A long list folds the finished steps and the ones further on. An agent without a list gets no card. Codex and the agents on [ACP](/agents/acp) report one.
- A page an agent published stands above its reply when the host draws [visuals](/agents-react/chat/visuals).
- A thought is one line, its heading or first sentence, and opens to the rest.
- An unknown tool draws with a wrench and the first string of its input.
- A call's line shows its command, file or pattern. Opened it shows its input (a shell command as itself, other input as `key value` lines) and its output in muted monospace. A failure says so in the error color, with the exit code where there is one.
- A question to the person is one row with its answer. The call that put it draws no line of its own and is no step of the turn.
- A shell command draws in the code theme, and code embedded in it (`bash -lc`, `python3 -c`, a heredoc) in its own language. `embeddedCode(command)` finds those stretches.
- A long path is cut in the middle ([`MiddleTruncate`](/ui/display/middle-truncate)), with the whole path on a tooltip.

The timeline draws only the rows on screen. The thread follows new text while scrolled to the end and loads older pages near the top. A scrubber along the edge marks every message and bookmark. Each mark is one of three kinds: a message of the person (`person`), a turn the host opened with the results of tasks (`wake`), or a message with a bookmark (`bookmark`).

A message sent into the running turn stands at the end of the thread from the start. Its bubble is a dashed outline until the agent has it, with a line under it that says it waits. A message with only files has that outline around the files. After a stop, an error or a lost confirmation that line says the agent does not have it, or may not, and offers Send and Remove. The `user` row then has `delivery` with the `state` and the `messageId` in the queue.

Code outside the thread can move it. `jumpToTimelineTurn(key, turnId, target)` scrolls a chat's thread to a turn, its prompt or its changed files (a `TurnTarget`, `prompt` or `changes`). It returns false when no thread of that chat is on screen, and the jump then waits for the next one. `stepTimelineMessage(key, direction)` moves to the previous or next message. A thread of your own takes jumps with `registerTurnJumper(key, jump)`, which returns its release.

Hovering a message shows bookmark, fork (with a host `fork`) and copy. A right click adds copy as code or Markdown, and the reading width in a view of its own. Selecting text in a reply offers to quote it into the composer, or to [reply per point](/agents-react/chat/composer#quoting-and-replying-per-point).

### Programs as tools

A shell call reads as `Bash` and its command. To draw a program of your own as a tool, hand the host a `commandLooks` list with one `CommandLook` per program. A call that runs it shows its `Mark`, its `brand`, the label `describe` returns and the command from word `detailFrom` on.

```tsx
import type { CommandLook } from '@adecore/agents-react';

const DEPLOY: CommandLook = {
    program: 'deploy',
    brand: 'Deploy',
    Mark: ({ size }) => <RocketIcon size={size} />,
    describe: ([target]) =>
        target === undefined
            ? null
            : {
                  label: target === 'preview' ? 'Preview' : 'Production',
                  detailFrom: 1,
                  group: { key: target, sentence: (count) => `Deployed ${count} times` },
                  fold: ['--message'],
                  languages: { '--query': 'sql' }
              },
    useNames: () => (word, option) => (word === 'web-1' && option === '--site' ? { name: 'Website' } : null)
};
```

A program matches only where the shell runs it, by its last path segment, so `grep deploy` stays a shell call. So does a command longer than `EMBEDDED_CODE_LIMIT`. The other programs of the line follow in a tag (`+ sleep, grep`).

- `fold` options get their value shortened, `languages` options get it highlighted.
- `useNames` is a hook. Its function gets each non-option word with the option before it, and may return a display name. The word stays on a tooltip and in find.
- Calls of one look with the same `group.key` read as that group's `sentence`. Calls under different keys use the look's own `sentence`.
- `sent` draws a call as a message the agent sent to another node, with the node's chip, its text and how it went, and the call one click away. The timeline asks it only for a line that is exactly that one call, with no word the shell fills in. Returning null leaves the call a tool line. A folded turn counts such messages in its summary.

The opened call still shows the whole command. `matchCommandLook(command, looks)` returns what a row draws, for a find of your own: the words a host may name come back as offsets into the detail.

`describe` returns a `CommandLookMatch`, and `useNames` a `CommandName` for a word: a `name`, an optional `icon`, and optionally the id of a node it stands for. `sent` gets a `CommandLookCall` (the words, a heredoc, the state and the output) and returns a `CommandLookSent`: the node it went to, the text and how it went.

### MCP servers as tools

An agent that calls a tool of your own MCP server shows the name its CLI gives it. To draw those calls as tools of your own, hand the host a `toolLooks` list with one `ToolLook` per server. `describe` gets the tool's name on its server and the arguments it got, and returns the label, a `lead` and the `fields` to show.

```tsx
import type { ToolLook } from '@adecore/agents-react';

const DEPLOY_SERVER: ToolLook = {
    server: 'deploy',
    brand: 'Deploy',
    Mark: ({ size }) => <RocketIcon size={size} />,
    describe: (tool) =>
        tool.startsWith('site_')
            ? {
                  label: 'Site',
                  lead: tool.slice(5),
                  fields: ['site', 'message'],
                  group: { key: 'site', sentence: (count) => `Deployed ${count} times` }
              }
            : null,
    useNames: () => (word, field) => (word === 'web-1' && field === 'site' ? { name: 'Website' } : null),
    sent: ({ tool, input, state }) =>
        tool === 'notify' && typeof input.to === 'string' && typeof input.text === 'string'
            ? {
                  to: input.to,
                  text: input.text,
                  state: state === 'running' ? 'sending' : state === 'error' ? 'failed' : 'delivered'
              }
            : null
};
```

A call of `site_deploy` reads `Deploy Site deploy`, and adds `site=Website message="Ship it"` while its line is hovered or focused, or while the find bar is on a hit. Each value is a word `useNames` may name, with its field as the option. A long value is cut after 40 characters, and an object reads as `{…}`.

- Every CLI's shape matches: `mcp__deploy__site_deploy`, `deploy/site_deploy`, a Grok `use_tool` call that names `deploy__site_deploy`, and an ACP call of an agent that marks no server, titled `deploy__site_deploy`, `deploy_site_deploy` or `deploy-site_deploy`. `mcpCallOf(item, servers)` reads the server, the tool and its arguments out of any of them, with the answer taken out of the envelope a CLI wraps it in.
- A name that says its server wins over a title: `mcp__other__write` titled `deploy-site_deploy` is no call of `deploy`. The timeline tries the servers longest name first, so `mcp__deploy__site__push` goes to a server `deploy__site` before `deploy`. A title only counts on a generic ACP row (`Tool`, or a `Read` without a `file_path`).
- `group`, `sentence` and `sent` work as they do for a `CommandLook`. `sent` gets the tool, its input, its state and its answer.
- `openedTasks` names the tasks a call opened, so the call gives way to their rows. See [Calls that open tasks](#calls-that-open-tasks).
- `runCard` draws a run of calls as one card of your own instead of a line for each, such as everything an agent did in one window. See [A run as one card](#a-run-as-one-card).
- A shell line goes to `commandLooks` first. `lookRunOf(item, commandLooks, toolLooks)` returns what a row draws for either.
- `describe` returns a `ToolLookMatch`, and `sent` gets a `ToolLookCall`. `mcpCallOf` returns the call read out of an item. A `Look` is either kind of look.
- `sentMessageOf(item, commandLooks, toolLooks?)` returns the message a call sent as its look reads it, or `null`. `summarizeGroup(tools, commandLooks?, toolLooks?)` returns the line for a run of calls: "4 files, 2 commands", or the `sentence` of a look all of them are runs of. In a mixed run each look's sentence stands between the counts, so keep it as short as they are.

### Calls that open tasks

A tool of yours that hands work to another agent would take two lines: the call, and the row of the task under it. Return the ids of the tasks a call opened from `openedTasks`, and the call draws no line and counts as no step. The ids are the ones you gave `taskRowId`.

```tsx
const CREW_SERVER: ToolLook = {
    server: 'crew',
    Mark: ({ size }) => <UsersIcon size={size} />,
    describe: (tool) => ({ label: tool }),
    openedTasks: ({ tool, output }) => {
        const lines = (output ?? '').split('\n');

        if (tool !== 'start' || lines.some((line) => line.startsWith('warning '))) {
            return null;
        }

        return lines.filter((line) => line.startsWith('task ')).map((line) => line.slice(5));
    }
};
```

- Return `null` for a call that opened nothing, such as one that lists tasks or was refused, and for an answer with something a person has to see. Those calls keep their line.
- A call also keeps its line while it runs, when it failed (also when only the envelope of the MCP answer says so), when its answer is cut off (`outputRef`), and until every task it opened has a row below it in the same turn. Without `openedTasks` every call keeps its line.
- `jumpToTimelineItem` with the id of such a call lands on the row of its first task. `taskCallsOf(items, toolLooks)` from `@adecore/agents-react/chat` gives these calls as a map from the id of the call to the id of that row, so a find of your own can leave the call out or point it at the row.

### A run as one card

`runCard` on a `ToolLook` replaces the lines of a run of calls with one component of yours, a `ToolRunCard`:

```tsx
const DEPLOY_CARD: ToolRunCard = {
    takes: (tool) => tool.startsWith('site_'),
    Card: ({ steps, latest, expanded, onToggle }) => (
        <DeployCard calls={steps.filter((step) => step.kind === 'call')} live={latest} open={expanded} onToggle={onToggle} />
    )
};
```

A run ends at a reply, at a call the card does not take and at the end of its turn. A thought between two calls does not end it: it becomes a step of the card once the next call arrives, and until then it stands under the card. An answered request to run one of the calls gets no row. The card folds away with its turn, and a thread that leaves out its tool lines draws none.

Set `gathers: true` for work an agent does in one place while it also does other things, so it stays one card. The run then goes on over other calls, short replies and requests a person allowed, once another call of the card follows them. The card gets each such stretch as an `aside` step: `content` draws the rows as the thread would, and `calls`, `failed` and `said` say what a closed card leaves out. Draw `content` when the card is open, or a person cannot reach those rows. A jump to a reply in the card opens it, and so does a command a person had open when the card went on over it. An error, a request a person turned down, a compaction, a reply with a code block or of 200 characters and up, and the reply a finished turn ends on still end the run.

`ToolRunCardProps` gives the `scopeId`, the `chatId` and the `steps`, each a `ToolRunStep`: a `call` with its tool, input, state and answer, a `thought` with its text, or an `aside` for a card that gathers. `latest` is true for the last such run of the thread, for a card that shows what goes on right now. The thread keeps `expanded` for you, so the card stays open while it scrolls out of view.

## Reading width

Inside a parent with the class `chat-column`, the rows and composer stand in a centered column. Its width is the person's reading width in the [chat preferences](/agents-react/guide/persistence): `narrow` (640px), `comfortable` (768px, default) or `full`. The right click menu offers them; a settings page can too, with `CHAT_READING_WIDTHS`, `readingWidthLabel`, `readingWidthHint` and `rememberReadingWidth` from `@adecore/agents-react/chat`. Without `chat-column` the thread takes the width it has. `SubagentTimeline` follows the same width.

## Props

| Prop      | Type        |                                                                                                    |
| --------- | ----------- | -------------------------------------------------------------------------------------------------- |
| `chatId`  | `string`    | The chat in the scope.                                                                             |
| `composer` | `ReactNode` | Docked at the bottom of the frame, over the end of the thread.                                    |
| `overlay` | `ReactNode` | Covers the thread down to the composer. The thread keeps its scroll position and the composer stays usable. |

The overlay is where a subagent's conversation goes. A row's open button sets the chat's trail (`useSubagentTrail`); draw a [`SubagentTimeline`](/agents-react/chat/subagents) for its last step:

```tsx
const { trail } = useSubagentTrail(chatId);
const open = trail.at(-1);

<Timeline chatId={chatId} composer={composer} overlay={open && <SubagentTimeline key={open.toolUseId} chatId={chatId} toolUseId={open.toolUseId} />} />;
```

## File references

A `FileRef` has a `path`, an optional one-based `line` and `column`, an inclusive `endLine` and `directory`. The host's `fileLinks.target(text, cwd, scopeId)` and `fileLinks.open(cwd, ref, scopeId)` get the thread's scope, or `null` outside a `ChatScopeContext`.

A file link records its place, scope and cwd, so the menu opens what the link pointed at even after the cwd changed. A subagent's conversation uses its own cwd. `useFileLinkCwd()` reads the cwd for a renderer of your own, and `openFileLink(cwd, ref, scopeId)` hands a link to the host.

## Streaming

The host's `useStreaming()` picks how a reply appears: a word at a time with a fade (`words`), a Markdown block at a time (`blocks`), or all at once (`whole`). An open code fence highlights as it grows. Only the growing reply's row redraws; see [reading the stores](/agents-react/guide/chat-client#reading-the-stores).

## Find

The thread has no find of its own. The host's `useTimelineFind(options)` gets the rows, refs to the frame, thread and scroller, and callbacks to open a fold and scroll to a row. It returns a `TimelineFind` with the bar to draw, the hit rows and the current hit. The options object stays stable until the rows change, so an effect may depend on it. A `FindReveal` opens a fold for a hit inside it, by item and `ChatFindField`: the line that always shows (`summary`), the text of a message (`text`), or what shows only once a row is opened (`output`).

`BookmarkSubmenu({ chatId })` lists a chat's bookmarks in thread order, each a jump to its message with rename and remove, for a menu of your own. It draws nothing without bookmarks.

## Rows

The `Timeline` draws each `TimelineRow` itself. These rows are exported from `@adecore/agents-react/chat/ui`: `ReportRow`, `NoteRow`, `AgentTurnRow`, `CompactionRow`, `WorkRow`, `WorkGroupRow`, `WorkingRow`, `TaskRow`, `TodosRow`, `WorkflowRow` and `ForksRow`. `TaskRowHead` is the line of a `TaskRow` alone, for a host that draws a task's row itself (`useTaskRow`). A workflow's agent line is exported as `WorkflowAgentLine`, for a column of phases of your own ([subagents](/agents-react/chat/subagents#workflows)). `LineCard({ icon, name, detail, side, open, onClick, children })` is the card a result of a turn stands in, for a `ThreadCard` of your own; a card whose head leads elsewhere sets `folds={false}`. `deriveTimelineRows(items, options)` turns items into rows as the timeline does.

<Demo src="agents/rows" />

`WorkRow` takes an optional `icon`, `label` and `failed` to name a call in your own words. `toolLine(name, input)` from `@adecore/agents-react/chat` is what a call's line shows: the command, the file or the pattern. `toolSummary(name, input)` prefers the description an agent gave its command.

`WorkingRow({ startedAt, counts?, thinkingTokens?, waitingSince?, start?, onOpen? })` is the header of a running turn. `waitingSince` turns it into "Waiting for you" with the time since. `counts` is a `TurnCounts`: the steps, thoughts, questions, subagents, tasks, messages and errors so far. `failedTasks` names the tasks among the errors, and one the host's tasks call canceled is left out of the count.

A `limit` row holds a run of refused requests: the `limit` (`usage` or `overload`) and its `failures`, each a `LimitFailure` with the time, the text and the sub-agent or the turn it stopped. `recovered` says the turn went on after it. `toggleIds` are the ids to open or close it by, all of them at once. The items it says it all for are in the `itemIds` of each failure and draw no row of their own. `limitRowsOf(rows)` from `@adecore/agents-react/chat` gives them, and the turns without a header of their own, as a map from their id to the id of this row, so a find of your own can point there. `jumpToTimelineItem` and `jumpToTimelineTurn` already land on it.

A turn the agent opened by itself starts on one line. When nothing stands between the line that says why it went on (`AgentTurnRow`) and the header of its work, the header takes that line in: the `turn-fold` or `working` row carries a `TurnStart` (the turn and its label) as `start`, and draws the reason first, then how long the work took and its counts. `onOpen` opens the sub-agent whose work woke the turn.

`TodosRow({ id?, todos, running, expanded, onToggle })` draws a to-do list of `TodoItem`s, each a `text` and a `state` (`open`, `active` or `done`). With `running` false the active step shows a pause instead of a spinner. `todosOf(tool)` from `@adecore/agents-react/chat` reads the list out of a tool call, for a line of your own that says which step an agent is on. It returns `null` for a call that holds none. `todoListOf(turnItems)` gives the one list of a turn, with the call its row goes by, which is the `id` of the row. For a find of your own, the steps are the `output` of that item. `questionCallsOf(items)` gives the ids of the calls that draw no line because their question stands in the thread. `cardRunsOf(items, toolLooks)` gives the runs that a `runCard` draws, each as the `steps` its card gets, so a find reads a call the way its card does.

A subagent's row is a `SubagentBranch`: its item, the work the thread kept of it, and the agents it opened in turn. The changed files of a turn note it when the turn ended on another branch than it started on, so its diff also holds what came in with the move. `handbackReportOf(item)` returns the report a subagent's handback call carries, or `null` for any other item.

`recentChatMessages(items, order, limit)` returns the last messages of a chat: up to `limit` of them (role, text and time) and whether there were more. It leaves out a subagent's replies, which belong to its own conversation. `recentSubagentMessages(items, limit)` does the same for a subagent's conversation.

### Generated images

`GeneratedImageRow({ chatId, tool })` draws a tool call named `ImageGeneration` (`IMAGE_GENERATION_TOOL`). It stays out of tool groups and out of a finished turn's fold. While it is made it is a line with a spinner, titled by the `thought` that led to it. Ready, it is a card with the image's size and dimensions over a thumbnail that opens in the lightbox, and it folds. Its menu copies the revised prompt and holds the host's `attachments.actions`. Open and Save to project come from the host's [`attachments`](/agents-react/chat/attachments#stored-files) and the menu leaves them out without it. Missing bytes leave an empty square with the reason on a tooltip.

A failure is a failed tool line with the reason. `generatedImageView(tool)` returns `generating`, `failed` or `ready`, and `attachmentAspect(attachment)` the width over height.

<Demo src="agents/generated-image" />

The right click menu belongs to the `Timeline`. Prefer the whole `Timeline` unless your app owns grouping and scrolling.
