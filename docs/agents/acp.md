# ACP agents

The [Agent Client Protocol](https://agentclientprotocol.com) is JSON-RPC 2.0 over an agent's stdio. Any agent that speaks version 1 becomes a provider through a spec, with no backend of its own. Chat, thread and wire work as for the built-in providers.

```ts
import { createAcpProvider, ModelCatalog } from '@adecore/agents/providers';

const exampleProvider = createAcpProvider({
    kind: 'example',
    name: 'Example',
    command: 'example',
    args: ['agent', 'stdio'],
    catalog: new ModelCatalog(exampleModels),
    modes: { supervised: ['default'], 'auto-accept-edits': ['accept-edits'], 'full-access': ['bypass'] },
    authMethod: 'api-key',
    loginHint: 'Run `example login` in a terminal.',
    capabilities: { reportsCost: true, reportsContextWindow: true }
});
```

Put it in the `ProviderRegistry` beside the others. A `kind` is any name the host picks.

## The spec

`createAcpProvider` takes the fields the ACP backend needs plus the provider fields.

| Field | |
| --- | --- |
| `kind`, `name` | The provider's kind and its display name, also used in backend notes and errors. |
| `command`, `args` | The executable and arguments that start the ACP agent on its stdio. |
| `catalog` | The models a person picks from. The selection's slug is the agent's model id, unless `model(selection)` maps it. `null` leaves the choice to the agent. |
| `env` | Variables set over the launch environment. |
| `modes` | The agent's mode ids per runtime mode, best first. |
| `authMethod`, `loginHint` | The method passed to `authenticate` when the agent needs a login, or a function that picks it by the environment of the launch, and the error text when there is no method. |
| `client` | How the host names itself in `initialize` (`AcpClientInfo`). |
| `onSession(info)` | What each session offers. See [Models](#models). |
| `onUsage(report)` | The tokens of every turn that reports them, with session, folder and model. |
| `usageLog` | A folder to log those turns to. See [Usage](#usage). |
| `allowToolsArgs(serverName)` | The arguments put on the agent's line for each server that allows its tools, for an agent whose permission requests name no server (Copilot's `--allow-tool=<server>`). |
| `executable`, `terminal`, `launch`, `leanOneShotArgs` | What the provider says of its terminal, the host's launch additions and its short one-shot run. See [Providers](./providers#what-a-provider-describes). |
| `accountProbe` | `false` drops `askAccount` and `refreshModels`, so the host's own reader checks accounts. |
| `now` | The clock that dates the models a session reports, for `refreshModels`. Absent is `Date.now`. |
| `adoptModels` | `false` keeps `catalog` instead of adopting the models a session reports. |
| `catalogStore` | Persists what the agent reported, so a restarted host offers it at once (`AcpCatalogStore`). See [Models](#models). |
| `onCommands(commands)` | The session's slash commands, without the slash, each time the agent lists them. |
| `adoptTitles` | `true` takes the agent's session titles as the chat's suggested title. Absent leaves naming to the host. |
| `steer` | How a message joins the running turn. `interject` sends Grok's `_x.ai/interject`, `prompt` another `session/prompt` (agy 1.5). Absent leaves the backend without `steerTurn`, so a message queues. Set `capabilities.steer` beside it. See [Steering](#steering). |
| `repliesEndOnUsage` | `true` for an agent whose every reply ends on a `usage_update`, also one it starts by itself with no prompt open. See [Turns the agent opens](#turns-the-agent-opens). |
| `repliesEndOnQuiet` | `true` for an agent that starts replies by itself and ends them with no signal, as Grok does when a background task ends. See [Turns the agent opens](#turns-the-agent-opens). |
| `silentPrompts` | `true` for an agent that can leave a prompt open with no update at all. Every update of the prompt starts the host's quiet watch again (`quiet.watch`) while none of its calls runs and no request waits, so a silence after the first output also gets the host's note. Nothing stops the agent. |
| `cancelsIdle` | `true` sends `session/cancel` for a stop with no prompt open, for an agent that stops the commands it runs on past its turn on it. Absent sends nothing then. |
| `mcp` | MCP transports (`http`, `sse`) the agent takes although its `initialize` does not advertise them. |
| `mcpToolPrefix` | What the `name` of a tool call that runs an MCP tool starts with, before `<server>_<tool>`, for an agent that marks the call no other way. With it, a call named `call_mcp_tool` is the tool its input names. See [Calls the host guards](#calls-the-host-guards). |
| `directToolsMeta(serverNames)` | The `_meta` of a session request that has the agent offer its model every tool of these servers directly, asked for the servers with `directTools`. agy 1.5.26 and newer reads `antigravity.eagerMcpServers`. |
| `daemonFlag` | The key of a command's input that marks one the agent runs on past its turn. See [Turns the agent opens](#turns-the-agent-opens). |
| `minVersion` | The oldest `x.y.z` the agent may name in `initialize.agentInfo.version`, with the `updateHint` an older one fails the start with. A version that is not `x.y.z` passes. |
| `outputSchemas` | The agent's own way to take a JSON Schema, for one that announces none, with the oldest version that has it. See [Structured output](#structured-output). |
| `print` | The agent's print mode (`-p`), for a turn in a JSON Schema on an agent that takes none over ACP (`AcpPrintMode`). See [The print mode](#the-print-mode). |
| `onOutputSchemas(takes, version)` | Whether a prompt may carry a JSON Schema, each time the agent starts, with the version it names (`null` for none). |
| `onContextReport()` | Called once per process, at the first `usage_update` that names the context window. |
| `capabilities` | Overrides on top of the ACP defaults and what the agent showed (see [Capabilities](#capabilities)). |
| `resumeCommand`, `home`, `detect`, `oneShotArgs`, `oneShotApart`, `oneShotEnv`, `oneShotStdinArgs`, `firstPromptArgs`, `enabled`, `ignoresProjectConfig` | As on any `ChatProvider`. Without `firstPromptArgs` the agent is chat only. Without `detect` the host runs `--version`. |

## A session

`start` runs `initialize` and opens the session before the first turn. The backend accepts only protocol version 1. The client advertises no file system or terminal, so the agent uses its own tools.

Every session request (`session/new`, `session/load`, `session/resume`) names the launch's `mcpServers`, each a `ChatMcpServer` with a `name`, a `url`, its `headers` or a `tokenVariable` and a `transport` (`http` by default, or `sse`). A server goes along only when the agent advertises that transport in `agentCapabilities.mcpCapabilities`, or the spec's `mcp` names it. Otherwise the session starts without it, and the thread gets a warning note that names it. An agent expands no variable in a session request, so a `tokenVariable` becomes an `Authorization: Bearer` header holding the value of that variable in the launch's environment.

A chat with an agent session to continue uses `session/resume` (if the agent advertises `sessionCapabilities.resume`) or `session/load` (if it advertises `loadSession`). The backend drops the history a load replays, since the thread already holds it. An agent that marks replayed frames with `_meta.isReplay` (Grok) ends the replay at its first unmarked frame, so what it says live before the load answers reaches the thread. An agent that refuses the resume for any reason but a missing session gets the load as well, if it advertises both. If the agent supports neither, or answers that it does not have the session (error -32002, Grok's `FS_NOT_FOUND` in `data`, or a message that says so), the backend starts a new session and emits `session.lost`. The chat then [hands the thread over](/agents/chats#a-lost-session). Any other refusal fails the turn and keeps the session id. The next message tries again, and goes on in a new session if the agent refuses once more. `BackendLaunch.folders` go along as `additionalDirectories` when the agent supports them.

ACP has no system prompt. The launch's `instructions` go before the first prompt of a new session. `resumeInstructions` and `resumeNote` go before the first prompt of a resumed one.

A prompt is one text block with attachments named by path. Images go as `image` blocks when the agent advertises `promptCapabilities.image`. With `promptCapabilities.embeddedContext`, small text files mentioned with `@` inside the chat's folders also go as `resource` blocks. Everything else stays a path for the agent to open.

When the text [names an attachment](/agent-contracts/conversation#files-named-in-the-text), the list of attachments says which one each label means. A picture or a PDF that went as a block of its own gets a line such as `[Image #2] = image block 1` or `[File #1] = resource block 1`, and a file sent as a `resource_link` its path with the label in front. Only the kind the text names is labeled, and a prompt without a label is the same text as before.

When a session request answers that authentication is required, the backend calls `authenticate` with `authMethod` and retries once. Without a method, the start fails with `loginHint`. When the agent refuses `authenticate`, whatever the error code, the start fails with the agent's own message followed by `loginHint`.

## Modes

The runtime mode picks the first id in `modes` the agent offers, through `session/set_mode` or a `mode` config option. Without a matching id it falls to the next narrower runtime mode, down to `supervised`, never wider. The start fails if the agent already runs in a wider mode and offers nothing narrower. Leave out a mode in which the agent writes outside the chat's folders without asking; the backend then judges each edit itself.

The agent asks with `session/request_permission` for what its mode does not allow. The backend answers part of that itself, so every runtime mode holds:

| Runtime mode | Answered with allow once, without asking |
| --- | --- |
| `supervised` | Nothing |
| `auto-accept-edits` | Tool kinds `read`, `search`, `think`, `edit`, `move` |
| `auto` | The same, and `fetch` |
| `full-access` | Everything |

Everything else becomes an approval in the thread.

In `auto-accept-edits` and `auto`, an `edit` or a `move` is answered this way only when every path the request names certainly lies in `cwd` or one of `folders`. The locations, the diffs and the path fields of the tool's input all count, and so do keys that read as a path and the files a patch in the input names. A move has to name both its ends. Fields such as `from`, `source` and `target` count only in a move, since an edit may hold text in them. The backend follows each symlink before a `..` after it, and compares names the way the volume does. A path that starts with `~`, a variable or a scheme such as `file:` asks, as does a link to nothing, a location without a path, a working folder in the input other than `cwd`, and a request that names no path. A file in a folder that does not exist yet is fine.

## Calls the host guards

A server in `mcpServers` with `allowTools: true` checks each call itself, so its tools run without asking in every runtime mode. The backend knows a call's server only where the agent marks it. Antigravity marks it in the tool call's `_meta.mcp.server`. Grok puts it in the `<server>__<tool>` name of its `use_tool`, which the backend matches against the launch's own server names, the longest first. With `mcpToolPrefix`, a call whose `name` is the prefix followed by `<server>_<tool>` (agy 1.5's `mcp_files_read`) is matched the same way; a name that starts with no server of the launch stays an ordinary call and asks. agy 1.5.26 and newer runs the tools of a server it does not load directly through `call_mcp_tool`. The backend then reads the server and the tool from `ServerName` and `ToolName` in its input, whatever kind agy gives the call, and one that names no server or no tool asks. Any other call of a kind other than `other`, or one with `_meta.is_mcp_tool_call: false`, is never an MCP call. The mark of a call holds for the permission request that names only its `toolCallId`. Copilot names no server, so a host allows its tools with Copilot's own `--allow-tool=<server>`.

ACP does not tell a client which servers an agent loaded. A server of the agent's own configuration with the same name as one in `mcpServers` gets the same calls allowed, so give a server with `allowTools` a name no configuration uses. The backend refuses the clashes it can see. `start` throws before the agent runs when two servers in `mcpServers` share a name, or when one name is another followed by `__`, since `own__events__delete` could then be a tool of either. A server the agent could not take (see [A session](#a-session)) never counts, so a call to a server of that name asks.

## Turns, approvals and cancels

A turn is one `session/prompt` and ends on its response. `stopReason` maps onto the turn:

| `stopReason` | Turn |
| --- | --- |
| `end_turn` | Done |
| `cancelled` | Aborted after `interrupt`, else done |
| `max_tokens`, `max_turn_requests` | Done, with a warning note |
| `refusal` | Error |
| `error`, over protocol version 2 | Error, with the message of the `error` beside it |

A failed request ends the turn as an error and leaves the process running. The turn's error is the message of the JSON-RPC error, followed by the reason where the agent puts one in `data`: a text, or its `message`, `details` or `detail`, up to 1,000 characters.

ACP's stable versions define no limits. The backend recognizes these reports and ends the turn as an error with a `limit`:

| Agent | What it sends | `limit` |
| --- | --- | --- |
| Any | The turn fails with `-32003` and the time the quota resets in `data.resetsAt`, as ACP's draft on quotas has it | `usage`, with that reset |
| Grok CLI | `session/prompt` fails with `-32003` whose data names `subscription:free-usage-exhausted` | `usage`, without a reset |
| Grok CLI | `session/prompt` fails with `-32003` otherwise (a 429 after its own retry) | `overload` |
| Grok CLI | `session/prompt` fails with `-32603` and `http_status` 529, a 5xx that says overloaded, or the stream error `overloaded_error` or `service_unavailable_error` | `overload` |
| Antigravity | A message that starts `Usage Limit Reached`, then `end_turn` | `usage`, with the reset the message names. The message becomes the turn's error. |

Any other failure stays an error without a limit.

An approval offers allow, allow always (only when the agent has `allow_always`) and deny. They map to the agent's `allow_once`, `allow_always` and `reject_once` or `reject_always` options. A missing option falls to the narrower one. A denial without any reject option answers `cancelled`.

`interrupt` cancels every open permission request and question and sends `session/cancel`. The turn ends when the agent answers the prompt. With no prompt open, it cancels the open requests the same way, withdraws their cards and ends the turn the agent opened itself at once; it sends `session/cancel` only with `cancelsIdle`.

### Turns the agent opens

An agent may speak with no prompt open. Copilot's root agent says when it starts and goes idle, and that idle ends its turn. With `repliesEndOnUsage`, every reply ends on a `usage_update`: output with no prompt open is a turn of the agent's own, and it ends once `WAKE_QUIET_MS` (3 seconds) pass after a `usage_update` with no new output. Output in that time, a tool that ends included, keeps the turn open until the next `usage_update`. With `repliesEndOnQuiet`, such a turn ends once `WAKE_QUIET_MS` pass with no update at all, while no tool it started still runs and no permission request or question waits; answering one starts the wait again. The backend's timers run on `BackendLaunch.clock`.

With `daemonFlag`, a command whose input sets that key and still runs when its prompt answers is background work (`background.started` under the call's id), ended by the `tool_call_update` that completes or fails it. With `cancelsIdle`, `stopTask` stops it with `session/cancel`, which stops every such command; with a prompt open it answers `stop.refused`, since the cancel would end that prompt too.

### Steering

With `steer: 'interject'`, `steerTurn` sends `_x.ai/interject` with the session and the message's text, the preamble in front and attachments named by path. Grok CLI answers `queued` at once. A running tool finishes, the model reads the message at its next step, and the one prompt response still ends the turn, so no `session/cancel` goes out. `steerTurn` resolves `false` without a prompt in flight, after `interrupt`, and when the agent refuses the request or answers another status.

With `steer: 'prompt'`, `steerTurn` sends the message as another `session/prompt`, attachments and mentions included as in any prompt. agy 1.5 answers the running prompt with `end_turn` at once and works on with both messages, a running command included. That answer ends nothing: the turn ends on the answer of the last prompt sent, and `steerTurn` resolves `true` once the agent answered either. Each answer reports its own usage to `onUsage`.

## Questions

Two agents ask questions outside the protocol. Both become a `question.requested`, answered with `respondQuestion` and turned down with `declineRequest`:

- Grok CLI sends `_x.ai/ask_user_question`, with options and `multiSelect` per question.
- Antigravity asks one question per `session/request_permission`, on a tool call whose id starts with `interaction_`. It takes one choice only. A free-text answer turns the question down with a warning note. No runtime mode answers it.

## Updates

| `sessionUpdate` | Backend event |
| --- | --- |
| `agent_message_chunk` | `text.delta`, then one `text.done` per message. Images and resources are left out. |
| `agent_thought_chunk` | `thinking.delta` and `thinking.done` |
| `tool_call`, `tool_call_update` | `tool.started` on each change, `tool.done` once `completed` or `failed`. A completed command whose `rawOutput.exit_code` is not 0 ends as an error. The kind names the row (`execute` is `Bash`, `read` is `Read`, `search` is `Grep`, `fetch` is `WebFetch` or `WebSearch`). A one-file diff draws as `Edit`, `Write` or `MultiEdit`, several files as unified changes. A call the agent marks as an MCP tool is named `mcp__<server>__<tool>`, with only the tool's arguments as its input. Any other call keeps its title in `description`, also when the tool has an argument of that name. |
| `plan` | A `TodoWrite` call with the whole plan, which the thread draws as one to-do list per turn |
| `available_commands_update` | The chat's slash commands |
| `current_mode_update` | `permissions`, with the runtime mode that agent mode falls under |
| `config_option_update` | `model` and `permissions` for the model and mode options |
| `usage_update` | `usage` with the context tokens and window, and the cost when in USD |
| `session_info_update` | Ignored unless the spec sets `adoptTitles`. Then the `title`, cut to `SUGGESTED_TITLE_LIMIT`, becomes the suggested title. A title that only repeats the start of a sent prompt is left out. |

The backend ignores other updates and unknown fields. Agent requests the backend does not handle, file system and terminal included, get "method not found".

## Models

What `onSession` gets names the session, the agent (name, title and version), its models and its modes. The models and the modes each list their options, and a `configId` names the config option that picks one, or is `null` where the agent takes `session/set_model` or `session/set_mode`.

The `models` of that report hold the models a session offers, read from a `model` config option or the older `models` field. The backend switches through the option or `session/set_model`. A model the agent does not offer keeps the agent's own, and the thread gets a note. Its `thoughtLevel` holds the reasoning effort as a list of choices. After the model, the backend sets the selection's `effort` when the agent offers that value for the model.

The provider adopts the models a session reports into its `catalog` (`ModelCatalog.adopt`). The agent's current model becomes the default, the rest follow in the agent's order and names. A reported reasoning effort becomes the profile's `effort` option, with the agent's current value as default. A session without models leaves the catalog as it was. Account checks open sessions too, so the list is usually there before the first chat. Set `adoptModels: false` to keep the host's catalog. `onSession` still sees every session.

An agent's list can change on the vendor's side while no chat runs. `refreshModels(command, env, refresh)` takes a `ModelRefresh`, `{ maxAgeMs, spawn? }`, and opens a session only to read the models, unless a session reported them less than `maxAgeMs` ago by the spec's `now` clock, and answers whether it asked. Since the session it opens may stay in the agent's history, a host calls it at moments a person comes back with an age of hours, never in a loop. A provider with `adoptModels: false` or `accountProbe: false` has no `refreshModels`.

The provider calls its `onChange` listeners when the models change. `ProviderRegistry.onChange` passes that on with the provider's kind, so a host can send clients the new list.

With `catalogStore` the provider saves what the agent reported on each change, and a new provider with the same store starts from it. `load()` returns what `save(value)` last got. The value only needs to survive as JSON. A store that throws only loses the cache.

```ts
const store: AcpCatalogStore = {
    load: () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null),
    save: (value) => writeFileSync(file, JSON.stringify(value))
};
```

## Capabilities

A provider starts from the ACP defaults and adds what its agent showed in sessions and account checks. The spec's `capabilities` go on top. `catalogStore` keeps them with the models, and a change calls `onChange`. The object changes in place, so a copy of the provider still reads current values.

| The agent | Capability |
| --- | --- |
| Sends a `usage_update` with its context window | `reportsContextWindow: true` |
| Lists a `compact` command | `compaction: 'prompt'`: the backend's `compact()` sends `/compact` as a prompt. The turn ends as one `compaction` with the size before and the agent's last count, in place of the agent's text; a turn that does not end with `end_turn` keeps its text and leaves no marker |
| Lists a `goal` command | `goals: 'command'`: the goal goes to the agent as `/goal` |

An agent that reports a fold in a notification of its own, as Grok's `_x.ai/session_notification` with `auto_compact_completed` does, gives that compaction its sizes. A list without `compact` sets `compaction` back to `none`. A model entry with `_meta.totalContextTokens` gets that size as its context window, so the meter has a size before the first `usage_update`.

## Usage

A `session/prompt` response may carry `usage`, an unstable part of the protocol. The backend reads it into the turn's usage, with thought tokens as `reasoning` inside `output`. A cancelled turn still reports what it spent.

Every turn with usage goes to `onUsage`. With `usageLog`, the provider also appends a `hostUsageLine` per turn to a file per session in that folder. The host then adds a usage root for that folder under a provider in `USAGE_PROVIDERS` (such as `copilot`). An agent whose own usage files the scanner already reads (Grok) logs nothing, so no turn counts twice.

An agent without `usage_update` may send the context size in `_meta.totalTokens`, as Grok CLI does. The backend uses that as the context tokens until a `usage_update` arrives.

## Accounts

ACP cannot say who is signed in, so the provider's account check opens a session to find out. It runs `initialize` and `session/new` in the account's environment, in an empty temporary folder. A session means signed in. The "authentication required" code (`-32000`) means signed out. Any other error, an exit or 20 seconds without answer fails the check. The probe never calls `authenticate`, which could start a login. It deletes the session when the agent supports `session/delete`, which keeps it out of the history the agent lists, and otherwise closes it when the agent supports `session/close`. An agent with neither may keep an empty session in its history. The session's offer goes to `onSession` and `onCommands`, as from a chat.

A reading carries no email or plan.

## Structured output

A turn with an [`outputSchema`](/agents/chats#structured-output) needs a field for the schema on the prompt and a place for the answer. No released version of the protocol has either. The backend knows two ways over ACP, and looks for them in this order once the agent answered `initialize`:

| Way | When | On the prompt | The answer |
| --- | --- | --- | --- |
| The protocol's proposal | The agent lists `jsonSchema` under `responseFormat` in its prompt capabilities, over either version | `responseFormat: { type: 'jsonSchema', schema }` | `output` beside the `stopReason` |
| Grok's own, `outputSchemas` in its spec | Grok 1.0.45 or newer over version 1 | `_meta.outputSchema` | `_meta.structuredOutput`, or why there is none in `_meta.structuredOutputError` |

A `null` in the place of the answer counts as none.

The first is [a proposal](https://github.com/agentclientprotocol/agent-client-protocol/pull/3114) that is not accepted, so its names may still change. No agent is known to follow it yet.

Any other agent takes no schema over ACP, and a spec with a [`print`](#the-print-mode) mode runs the turn in that instead. Without one the turn is refused. An agent ignores a field it does not know without a word, so nothing is sent on a guess: an agent that announces nothing, an older Grok, a prerelease of the oldest version that has it, and one that names no version or one that is not `x.y.z` all count as taking none. The backend does not ask for JSON in the prompt instead.

An agent says what it takes only when a process of it starts, for a chat or for the account check. While the last one did not say it takes a schema, `structuredOutputKnown()` is `false` and `capabilities.structuredOutput` is absent, and a message with a schema starts the agent to find out. A no is never final, since the agent may have been updated: every such message asks again, and its turn ends with `output-schema-unsupported` before the prompt goes out when the answer is still no. After a yes the capability is `turn`. Once a chat's own process runs, only the answer of that process counts for its turns, whatever another process said since; `ChatBackend.takesOutputSchema` has it. So a chat whose process started before an update keeps the old answer until it starts a new one. `onOutputSchemas(takes, version)` tells the host with each start. Nothing of this is kept in `catalogStore`, since an updated agent may answer otherwise.

A prompt refused with `-32602` (invalid params) ends the turn with `output-schema-refused` when the message of that error is about the schema, and as any failed turn when it is not. So does a schema Grok says it cannot use. A message that steers the turn with `steer: 'prompt'` carries the schema too.

### The print mode

Some agents answer in a schema only in a single run from the command line. A workflow step can use those too: the backend sends the same `session/prompt` with its `responseFormat`, and a stand-in for the agent's process turns it into one run of the print mode and gives back a `stopReason` and an `output`. The rest of the backend does not know which way a turn went.

| Agent | `print` | Checked |
| --- | --- | --- |
| Antigravity | Built in | agy 1.6.5, against a fake model |
| Qwen Code | `QWEN_PRINT`, for a spec of your own | Read in the source of 0.34.0, never run |

An `AcpPrintMode` says how a run is started and read:

- `run(request)` makes one run. The `AcpPrintRequest` is in ACP's own words: the folders, the session to go on in, the `prompt` as `AcpPrintBlock`s (`promptText` gives their text), the `responseFormat`, the model, the effort and the runtime mode.
- `acpArgs` are the arguments that start the agent as an ACP server, such as `--acp`. A run leaves them out and keeps every other argument of the launch in front of its own, so `node cli.js --sandbox --acp` runs as `node cli.js --sandbox --json-schema=...`.
- `since` is the oldest version the mode was checked on. An agent that names an older one in `initialize`, or none, takes no schema, and a turn with one ends with `output-schema-unsupported`. Antigravity's is 1.6.5. `QWEN_PRINT` has none, since it was never run.

An `AcpPrintRun` is what `run` answers:

- `args`, `stdin` and `env` start the run. Put the prompt on stdin, since other users of the machine can read a command line.
- `notes` are warnings for the thread, such as rights the run goes without.
- `line(line)` reads one line of output into an `AcpPrintLine`: the `session` as soon as a line names it, so a run that is killed is still continued, and the `updates` for the thread, each an `AcpPrintUpdate`.
- `waits(line)` reads one line of stderr, where a mode has it. `true` ends the run now, for one that waits for something nobody can give it.
- `end(exit)` gets an `AcpPrintExit` and returns an `AcpPrintEnd`: a `stopReason` (`AcpPrintStop`) with the `output`, an `error` (`schemaRefused` when it is about the schema), `signedOut`, or `sessionLost` for a session the agent no longer has. `usage`, an `AcpPrintUsage`, goes with a run that failed as well.

`textUpdate`, `toolStarted` and `toolEnded` make the updates. `endedWithoutResult` makes the end of a run that only wrote to stderr, without the links in it. `deniedNote` and `effortNote` word the two notes every mode needs.

What to know of a run:

- **Session.** It goes on in the chat's session, and the next turn without a schema goes on after it over ACP. A process started for a schema that gets a message without one, or a compact, hands it to the agent over ACP. Two processes never run in one session. The ACP process ends before a run starts, so a message with a schema waits for work in the background, as with every provider that says `session`. A message sent during a run waits for the next turn. With a print mode, the host hears the id of a new ACP session with its first message and not before, since the agent may drop one nothing was said in.
- **Lost session.** A run that finds its session gone fails its turn. The next message starts a new session, which gets the host's instructions and reads the conversation as text. A run that answers in another session than it was asked to continue keeps its answer, and a note says that it did not know the conversation; the next message then starts a new session in the same way. Only the first session a run names counts, since a later one may be a subagent's. A run that ends before it opens a session, such as one that is not signed in, has already used up the conversation the chat owed a new session: the next message gets the host's instructions again, but not that conversation.
- **Rights.** Nobody can be asked during a run, so a call that would ask is denied. Antigravity edits inside the folders of the chat in `auto-accept-edits` and `auto`. Qwen Code runs as `supervised` in both. A note says what a run went without, also when that is a folder or an effort it cannot take.
- **MCP servers.** A run gets none of the launch's `mcpServers`, since these print modes take them only from a file or the command line, where others could read their tokens. A warning in the thread names the servers. `capabilities.structuredOutputMcp` is `false` for such an agent, so a workflow can refuse a step that needs a server before it sends the turn. It is certain only after the first start of the agent: until then `structuredOutputKnown()` is `false`, and an agent that turns out to take a schema over ACP gets the servers and drops the field.
- **Capability.** `structuredOutput` is `session` and `structuredOutputKnown()` is `true` once the agent said that it takes no schema over ACP. Turns with a schema then go straight to the print mode, so an update of the agent that adds it over ACP is seen at its next start over ACP: a turn without a schema, or the account check.
- **Sign-in.** Nobody can sign in during a run, so one that asks for it is ended. The turn fails with "Antigravity is not signed in" and the `loginHint` of the spec, and is marked as one to sign in for, as a refused login of Claude Code is. The link the agent prints is shown nowhere.
- **Schema.** Both agents take it on their command line, so other users of the machine can read it there.
- **Goals.** `/goal` with a schema runs as any prompt, and the agent works on toward the goal inside that one run, so the turn has one answer. Antigravity gives the last one, once it says the goal is met or stops trying. Qwen Code ends at the first answer that fits and pauses the goal. A command that only shows or clears a goal of Qwen Code gives no answer, which is `missing`.
- **Usage.** `onUsage` hears of every run that says what it spent, also a stopped or failed one, under the session it ran in.
- **Stop.** The run gets a SIGTERM, then a SIGKILL, and the turn ends as `aborted`.
- **What it starts.** A server or watcher a run leaves behind ends with the run, with the same two signals, since no later turn knows of it. Windows has no process groups, so there only a stop reaches what a run started, and nothing is signaled once the run left by itself.

## What it leaves out

Plan limits, file system and terminal client capabilities, MCP servers over stdio, `elicitation/create`, notices and compaction updates. `compaction` is `none` unless the agent lists a `compact` command.

`@adecore/agents/testing` has `fakeAcpWith`, an agent for backend tests that can require a login (`authMethod`) or refuse one where no browser opens (`noBrowser`), support `session/close` (`closeSession`) or `session/delete` (`deleteSession`), report `usage` per prompt (`turnUsage`), name a version in `initialize` (`version`, or `metaVersion` where Grok has it), take a JSON Schema with a prompt (`outputSchemas`), name context windows (`contextWindows`), list slash commands (`commands`) or take MCP servers over HTTP or SSE (`mcp`). A prompt `mcp: <server> <tool>` asks permission for a tool of that server as Antigravity marks it, and `use_tool: <server>__<tool>` as Grok does. With `outputSchemas`, a prompt `answer: <json>` gives that answer. A prompt `continued` sends one message that goes on under its `messageId` after a thought.
