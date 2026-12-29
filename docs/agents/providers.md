# Providers

A provider is one agent CLI: its models, its capabilities, how it starts and how it resumes a session. Two are built in.

| Provider    | Started as                                        | Config folder                               |
| ----------- | ------------------------------------------------- | ------------------------------------------- |
| Claude Code | `claude`, driven through the Claude Agent SDK     | `CLAUDE_CONFIG_DIR`, else `~/.claude`       |
| Codex       | `codex app-server`, JSON-RPC over stdio           | `CODEX_HOME`, else `~/.codex`               |

An agent that speaks the Agent Client Protocol becomes a provider from a spec (see [ACP agents](/agents/acp)).

The two differ. Claude Code reports a file change as before and after text and compacts by prompt. Codex reports unified diffs, streams tool output, compacts natively and has questions that can wait, but reports no cost and takes no reason with a denial. `provider.list` returns each one's [capabilities](/agent-contracts/providers#providers). Offer a control only when its capability is there.

## The registry

`ProviderRegistry` holds a host's providers, the built-ins by default.

| Method | Returns or does |
| --- | --- |
| `list()` | Each provider with whether it is installed and its version, cached for a minute |
| `invalidate(kind)` | Drops the cached detection of one |
| `kinds()` | The kinds it offers, in order |
| `get(kind)` | The provider, or a not-installed stand-in for an unknown kind |
| `oneShotProvider(preferred?)` | An installed CLI that answers a single prompt (used for titles), or `null` |
| `add(provider)`, `remove(kind)` | Offers or replaces a provider after start, or stops offering one |
| `onChange(listener)` | Calls the listener with the kind of every provider added, removed, or whose models or capabilities changed (`ChatProvider.onChange`). Returns an unsubscribe function. |

`AgentHost` and `wireAgents` always use the two built-ins, made by `createClaudeProvider` and `createCodexProvider`. A host with other providers builds the registry, `ChatCore` and services itself. The registry's options are `ProviderRegistryOptions`, with the providers, the environment and a `detect`. The registry finds a CLI by `cliExecutable(provider)`: the provider's `executable`, else the first word of its `command`.

## What a provider describes

Everything one CLI does differently sits on its `ChatProvider`, so no other code asks for a kind by name:

| Field | What it says |
| --- | --- |
| `command`, `executable` | What a chat starts, and the CLI itself where the chat runs on a server of its own (Antigravity's `agy`). A test points `createClaudeProvider({ command })` and `createCodexProvider({ client, command })` at a fake. |
| `launch` | A `LaunchDecorator`: the host's additions to every launch, applied once where a backend is made: its MCP server, extra arguments. Each backend hands an MCP server to its CLI in the form the CLI reads. A server with a `tokenVariable` becomes a header with `${VAR}` for Claude Code, `-c` arguments for Codex and an inline header for an ACP agent. |
| `home`, `prepareHome` | The config folder variable, how an account signs in, whether an account is a shadow home, and what the host puts in an account's folder. |
| `askAccount`, `probeLimits` | Who is signed in, and what is left of the plan. |
| `refreshModels` | Reads the models the CLI offers again once the last report is older than the host allows (see [ACP agents](./acp#models)). |
| `claudeCode`, `subagentSource`, `threads` | Whether the chats run Claude Code, where a subagent's conversation is read from (`claude-transcript` or `codex-thread`), and the thread calls of an app-server (`listItems` and `fork`, each asked of a process the host starts). A chat of a provider whose `capabilities.fork` is set forks through `threads.fork` when the provider has `threads`, and otherwise by the host cutting the CLI's transcript. |
| `terminal` | How a terminal starts the CLI: flags per runtime mode, the model flag, how an MCP server is loaded from the line, a note for a fresh start, and `prepare` for flags only a newer version takes. |
| `oneShotArgs`, `oneShotStdinArgs`, `leanOneShotArgs` | A single prompt, and the same run made short and cheap for a model asked for an answer alone. |
| `oneShotEnv` | Variables set over the environment of every single prompt, such as one that keeps the CLI from updating itself. A host that runs a single prompt itself sets them too. |
| `oneShotApart` | The single prompt runs on a CLI apart from the chats: `oneShotProvider` asks it first only for its own kind and after every other CLI otherwise, and it names no chat. |

`createCodexProvider` requires the `client` that names the host to every app-server it opens: the chat's, the account check, the plan probe and the thread calls. It is given once, there; `wireAgents` is the one place that falls back to "Agents". Its `detect` replaces the version check, as `help` replaces the help read, so a test hands in a version. The provider keeps the last version it read and sends `omit_tools_from` for a server with `directTools` only from Codex 0.166.0; an unknown version leaves it out.

A provider finds its CLI with `detectCli(command, env?, spawn?, flags?)`, which asks for the version and returns a `CliDetection`, `{ installed, version }`. A missing binary, or one that does not answer within 20 seconds, is "not installed", never an error. The version keeps a prerelease suffix, such as `0.166.0-alpha.1`.

## Models

Each provider has a `ModelCatalog`, shipped as `providers/<kind>-models.json`. The catalog completes a client's selection:

```ts
import { ModelCatalogDataSchema } from '@adecore/agent-contracts/model';
import { ModelCatalog } from '@adecore/agents/providers';

const catalog = new ModelCatalog(
    ModelCatalogDataSchema.parse({
        updatedAt: '2026-10-05T00:00:00Z',
        defaultModel: 'standard-model',
        profiles: {
            standard: {
                options: [{ id: 'effort', label: 'Effort', type: 'select', choices: [{ id: 'medium', label: 'Medium' }], defaultChoice: 'medium' }],
                contextWindowTokens: { '*': 200000 }
            }
        },
        models: [{ slug: 'standard-model', name: 'Standard', profile: 'standard', aliases: ['standard'] }]
    })
);

catalog.normalize({ model: 'standard', options: { effort: 'unknown', other: true } });
// { model: 'standard-model', options: { effort: 'medium' } }
```

`normalize` takes a slug or alias and falls back to the default model for an unknown one. It resets missing or invalid options to their default and drops options the model lacks. `resolveModel(name)` returns the slug, or `null` for an unknown name, for a caller that would rather refuse. `contextWindowFor(selection)` returns the context size or `null`. `replace(data)` takes a newer catalog, never an older one. `adopt(models, defaultModel, options)` takes the list, order and default an agent reported, keeping the catalog's name and profile for models it knows. A later `replace` keeps that list. The constructor needs no date for a catalog that is never replaced.

## Runtime modes

A chat's [runtime mode](/agent-contracts/providers#runtime-modes) becomes the CLI's own permission settings:

| Mode                | Claude Code `--permission-mode` | Codex approval policy and sandbox |
| ------------------- | ------------------------------- | --------------------------------- |
| `supervised`        | The CLI's default               | `untrusted`, `read-only`          |
| `auto-accept-edits` | `acceptEdits`                   | `untrusted`, `workspace-write`    |
| `auto`              | `auto`                          | `on-request`, `workspace-write`   |
| `full-access`       | `bypassPermissions`             | `never`, `danger-full-access`     |

On Codex 0.166.0 and newer, every mode but `auto` also sends `approvalsReviewer: "user"`, so the person answers what Codex asks, whatever `approvals_reviewer` in their config says. `auto` names no reviewer. A new thread then follows the config, or Codex's own choice: its automatic reviewer in the sessions Codex finds eligible, the person in any other. A resumed thread keeps the reviewer it last had, so for a chat that ran in another mode the backend asks Codex for that choice with a short ephemeral thread and sets it. A command or an edit the automatic reviewer turns down keeps its reason in the row's output. An older or unknown Codex gets no reviewer in any mode and follows the config.

On the same versions, full access sends a `granular` policy with only `mcp_elicitations` on, so a question from an MCP server reaches the host instead of being declined by Codex. The backend accepts a yes or no from an MCP server and a command Codex's own danger check flags, both without a card, for a subagent's thread as for the chat's own. A command Codex asks about for its managed network settings and any request on a thread whose handshake reports another policy still go to the person. An MCP question no card can answer, a form with fields or a link, is cancelled in every mode, never declined.

The Codex column is the closest match, not an exact one. A new chat defaults to `full-access`, so name a mode, and narrow it in `runtimeModeFor` when the host has a ceiling. `MODE_ORDER` lists the modes narrowest first, and `narrowerMode(mode, ceiling)` returns the narrower of two. `ceilingForOpening(opener, requested)` refuses a mode wider than the opener's, for an agent that opens another. `modeField` is the optional `mode` field of a tool that opens an agent, which accepts only those modes. `codexThreadOptions(mode, version)` returns the Codex approval policy and sandbox of a mode for the version the installed Codex reported (the granular policy above needs a known one), and `codexServiceTier(selection)` the service tier a selection asks for, or `null` for the standard one.

`claude.allowedTools` lets Claude Code use the named tools without asking, in every mode. `codexRules` writes command prefixes Codex may run without asking into every Codex home. A home it cannot write to only costs an approval per call.

The rules are `CodexRules`, `{ app, commands }`. `codexRulesText(rules)` is the file they become, and `codexRulesPathIn(home, rules)` where it goes: the `rules` folder of a Codex home, named after `app`, so it never touches a person's own rules. `defaultCodexHome(env)` is `CODEX_HOME`, or `.codex` in the person's home.

## Claude Code through the Agent SDK

A Claude chat drives Claude Code through `@anthropic-ai/claude-agent-sdk`, a dependency of this package pinned to one version. The SDK starts the CLI the person installed, from `command`, with the command's own arguments right after the executable. Each server in the launch's `mcpServers` goes to the CLI, and one with `allowTools` is allowed as `mcp__<name>__*`. The system prompt goes over in the SDK's handshake, so it never lands on a command line.

`claude.entrypoint` names your app to the CLI as `CLAUDE_CODE_ENTRYPOINT`, on the person's sign-in and on an API key. Without it the SDK's `sdk-ts` stays. The host sets it in the process environment only, so an `env` the person put in their own Claude settings still wins.

A new chat starts its first turn without waiting for the person's claude.ai connectors. Their tools are there from the turn's second request, once they connected. The first turn of a resumed session does wait for them, because the CLI would otherwise tell the agent that tools it used before are gone. Set `MCP_CONNECTION_NONBLOCKING` in the launch's `env` to choose for both: `false` waits, `true` does not.

Attached pictures (PNG, JPEG, GIF, WebP) go along as `image` blocks in front of the text, up to 32 MB per message, and the CLI scales a large one down itself. The text still names every attachment by path, and other files, HEIC and SVG included, go by path alone.

An [`outputSchema`](/agents/chats#structured-output) goes to the CLI as the SDK's `outputFormat`, which is part of its command line, so other users of the machine can read it there. It holds for the whole process, which is why the capability is `session`. The backend leaves out `$schema`, since the CLI refuses a schema that names draft 2020-12. The answer is the CLI's `StructuredOutput` tool call, and a call the CLI turned down makes the answer `invalid` with the CLI's reasons. A schema the CLI itself refuses ends its process at the start and the turn with `output-schema-refused`. Claude Code 2.1.358 refuses one that names a property twice in `required`, and one with `prefixItems`, which it does not know. Describe a tuple as an object with a property for each place instead.

On Stop, a message sent into the running turn that the CLI has not taken in yet goes back to the queue. With an SDK that lacks the call for this, such a message runs after the Stop.

### On an API key

`claude.apiKey` runs the same chats on an Anthropic API key instead of the person's own sign-in. It takes a key and a config folder:

```ts
createClaudeProvider({
    apiKey: {
        key: () => readKey(),
        configDir: join(dataDir, 'claude-api')
    }
});
```

The host calls `key()` at every start, so a replaced key reaches the next process. The CLI gets it as `ANTHROPIC_API_KEY`, with `CLAUDE_CONFIG_DIR` set to `configDir` and `DISABLE_AUTOUPDATER`, `DISABLE_BUG_COMMAND`, `DISABLE_ERROR_REPORTING` and `DISABLE_TELEMETRY` set. The host leaves out every variable of its environment that could send the key or the prompts elsewhere: every `ANTHROPIC_*` variable (base URLs, auth tokens, custom headers), the `CLAUDE_CODE_USE_*` switches to another cloud with their `CLAUDE_CODE_SKIP_*_AUTH`, `CLAUDE_CODE_OAUTH_TOKEN` and `AWS_BEARER_TOKEN_BEDROCK`. No settings file loads, and no MCP server beyond the launch's `mcpServers`, whatever `projectConfigFor` says.

It runs on the CLI the person installed, like every other Claude chat, and never on the one the SDK bundles.

A provider whose chats run Claude Code carries `claudeCode`, a `ClaudeCodeRuntime`, whatever its `kind`. That is what makes a chat behave as Claude: the queue waits for the turn the CLI opens once its background work ended, and the host reads subagents, titles and the rows a closed process left from its transcripts. `createClaudeProvider` sets it, with `configDir` when it has an `apiKey`. A provider you assemble yourself under another kind copies it, `configDir` included, so the host reads its transcripts from that folder and not from `~/.claude`. For the usage page, add `claudeTranscriptRoot(kind, configDir)` to the roots (see [Accounts](/agents/accounts)).

## Grok, Copilot and Antigravity

These three ACP agents each have a factory: `createGrokProvider`, `createCopilotProvider` and `createAntigravityProvider`. Each provider runs a chat over ACP and starts as a terminal. The registry does not include them by default, so add the ones you offer:

```ts
import { antigravityUsageDirectory, copilotUsageDirectory, createAntigravityProvider, createCopilotProvider, createGrokProvider, ProviderRegistry } from '@adecore/agents/providers';

const client = {
    name: 'example',
    title: 'Example',
    version: '1.0.0'
};

const registry = new ProviderRegistry({
    providers: [
        createGrokProvider({
            client,
            launch: withOwnServer
        }),
        createCopilotProvider({
            client,
            launch: withOwnServer,
            usageLog: copilotUsageDirectory(dataDir)
        }),
        createAntigravityProvider({
            client,
            launch: withOwnServer,
            usageLog: antigravityUsageDirectory(dataDir)
        })
    ]
});
```

Every factory takes `AcpVendorOptions`. `client` is how your host names itself in `initialize`. `launch` runs on every launch before its backend starts, for example to add your MCP servers to `mcpServers`. `catalogStore` keeps the models an agent reported across a restart.

`createCopilotProvider` and `createAntigravityProvider` add `usageLog`, the folder the provider writes each turn's usage to. Neither CLI keeps a usage file the scanner can read, so add `copilotUsageDirectory(home)` under `copilot` and `antigravityUsageDirectory(home)` under `antigravity` to the usage roots too. A turn counts under the model its session ran, since agy's prompt response names none.

Antigravity's chats run on `agy acp` from the person's own `agy`, which must be 1.5.15 or newer. When the version probe finds an older one, the provider offers no chat and refuses to start one, but still runs as a terminal. Every `agy` the provider starts for a chat, a probe or the version check runs with `AGY_CLI_DISABLE_AUTO_UPDATE=1`, since an update signs out every `agy` on the machine. A chat in `auto-accept-edits` runs in agy's `default` mode and the backend answers its edits, since agy's own `accept-edits` also writes outside the chat's folders without asking.

Give `createAntigravityProvider` a `defaultHome`, such as `antigravityDefaultHome(dataDir)`, to run every account, the default one included, in a folder of the host's own with `SSH_CONNECTION` set. agy then keeps each sign-in in its account's folder instead of one keyring entry, and links the person's global skills and rules from `~/.gemini` (see [Accounts](/agents/accounts#accounts-kept-apart)). A single prompt (`agy -p`) runs in the folder of the account it is for, so it never lands in the conversation list of the person's own `agy`. It does land in that account's list: agy's text output names no session, so the prompt's conversation cannot be told apart and removed afterwards.

`skills.list` for an Antigravity chat reads the folders agy reads: `antigravity-cli/skills`, `skills` and `config/skills` in the person's `~/.gemini`, their `~/.agents/skills`, and `.agents/skills` from the working folder up to the repository root. Skills of an Antigravity plugin, or of a `skills.json`, are not listed.

The three start from the models in `providers/<kind>-models.json` and take the ones a session reports. A catalog can leave the choice to the agent: `agentModel(selection)` maps that choice to `null`, and `agentDefaultCatalog()` offers only that model.

Grok signs in with `XAI_API_KEY` when the launch has it, and otherwise with the login `grok login` left. The host checks its accounts with `grok models`, which opens no session, and writes that list to the catalog and the store, keeping the names, context windows and options a chat learned.

## A model API with no CLI

Some services sell models behind an API and ship no agent CLI. For one that speaks OpenAI's streamed `/chat/completions`, the host keeps the key and the models, and the package runs the chat:

```ts
import { createChatCompletionsBackend } from '@adecore/agents/chat';
import { createApiChatProvider, nanoGptVendorOf } from '@adecore/agents/providers';

const provider = createApiChatProvider({
    kind: 'example-api',
    name: 'Example',
    version: 'API key',
    service,
    createBackend: createChatCompletionsBackend({
        name: 'Example',
        url: 'https://api.example.com/v1',
        request: fetch,
        apiKey: () => service.apiKey,
        directory: () => join(dataDir, 'example-api'),
        catalog: service.catalog,
        supportsTools: (model) => service.supportsTools(model),
        toolRounds: () => ({
            roundsPerRun: 40,
            runs: 5
        }),
        httpError: (status) => new Error(`Example request failed (HTTP ${status}).`),
        onUsage: (usage) => usageLog.append(usage),
        hostTools: (launch, host) => ownTools(launch, host),
        words: {
            noKey: 'Add an Example API key.',
            unknownModel: 'Refresh the Example models.',
            disconnected: 'The Example key was removed.',
            failed: 'Example could not finish this turn.',
            approval: 'Example requests access to this project.'
        }
    })
});
```

`createApiChatProvider` takes a `service`: the `catalog`, a `status()` with whether a key is set and how many models it brought, and `onChange`. The provider counts as installed once both are there, and runs only as a chat. It reports `skills: false`, so `skills.list` answers with none and the composer offers only the host's own skills, whose text the host puts in front of the message.

`createChatCompletionsBackend` takes the options above. The API keeps no conversation, so the backend keeps the thread as `<session id>.json` in `directory()`. It writes the file after every step and reads it back on resume. A request goes to `<url>/chat/completions` with the key as a bearer token and follows no redirect. Every error the backend writes starts with `name`, and only such an error and `words.disconnected` reach the person. Any other failure ends the turn with `words.failed`, since a raw error can quote the key. Build `httpError(status)` from the status alone, and start its message with `name`. Return an `ApiLimitError(message, limit)` when the API reached a limit: the turn then ends on that `ChatTurnLimit`, a task waits instead of failing, and the chat can go on once the limit lifts. A 429 is often only a short rate limit. `httpError` may return a promise, so read what is left of the plan first, and give `{ kind: 'usage', resetsAt }` only when it is spent. The `words` are the sentences that tell a person what to do in your app.

When it starts, the backend reads `AGENTS.md` from the working folder, or `CLAUDE.md` when there is none, and puts it in the system prompt. It reads at most 32 KiB and tells the model to read the rest itself. A change to the file counts from the next start. A link that leaves the folder is not followed.

The model gets project tools: list, read, search, edit and write files under the working folder, run a command (`/bin/sh`, PowerShell on Windows, 30 seconds, output clipped), and `ask_user`, which opens a question card. A file tool refuses paths outside the folder, symbolic links, hidden files and credential files. `supervised` asks before every tool, and `full-access` asks for none. `auto-accept-edits` and `auto` ask only for a command. A plain API has no classifier, so `auto` runs as `auto-accept-edits`. `ask_user` waits for the person in every mode. A model for which `supportsTools` answers `false` is offered no tools at all.

`toolRounds()` returns `roundsPerRun` and `runs`, read as each run starts. After `roundsPerRun` rounds of tool calls the chat sends itself a message to carry on, up to `runs` runs, then ends the turn with an error. `onUsage` gets a `ChatCompletionsUsage` for every request that reported its tokens: the prompt holds its cached part and the completion its reasoning, as the API counts them.

`hostTools(launch, host)` returns `ApiHostTools` offered beside the project tools, such as those of your own MCP server, or `null`. Each `ApiToolDefinition` is a name, a description and a JSON schema. A call to one of them runs without an approval card in every mode, so check each call where you answer it, and return its outcome. No host tool may take the name of a project tool in `API_TOOLS` (`read_file`, `write_file`, `run_command` and the rest): the turn fails rather than let it skip that tool's approval. `close()` runs when the backend is disposed.

An [`outputSchema`](/agents/chats#structured-output) goes along as `response_format` with `type: 'json_schema'` and `strict: true`. The models of such an API differ in whether they take one, so `createApiChatProvider` sets `structuredOutputByModel`: only a model with `structuredOutput: true` in your catalog is given a schema, and every other one is refused with `output-schema-unsupported` before a request goes out. `ProviderRegistry.list()` gives clients `structuredOutput: false` for each of those:

```ts
models.map((model) => ({
    slug: model.id,
    name: model.name,
    profile: model.id,
    tools: model.capabilities.tool_calling === true,
    structuredOutput: model.capabilities.structured_output === true
}));
```

Set it only where the API documents the `json_schema` format for that model, streamed and together with tools. JSON mode (`json_object`) is not enough, and the backend never falls back to it or to asking for JSON in the prompt.

- The format goes with every request of the turn, tools included, since only the answer shows which round was the last. The message that asks for no tool is the answer. Text beside a tool call is not.
- A strict API takes a smaller part of JSON Schema than [the host does](/agents/chats#structured-output), and the backend sends the schema as it is. OpenAI wants `"additionalProperties": false` on every object, every property in `required` and at most 10 levels, and refuses `allOf` and `not`. For an optional property, list it in `required` and let its type include `null`.
- An API that turns the schema down with a 400 or 422 ends the turn with `output-schema-refused`, and `httpError` is not asked. The backend shows and logs nothing of the body, reads at most 64 KiB of it for at most 5 seconds, and looks at these fields only: a `code` of `invalid_json_schema`, a `param` that starts with `response_format`, and that name in the `loc` of a `detail` entry. Where none of them names a cause, a `message` or an `error` text with `response_format` or `json_schema` in it counts too. A `code` that is a number or only says that the request was wrong, such as `400`, `bad_request`, `invalid_request_error` or `unsupported_parameter`, names no cause; any other code counts as another cause. An API that says it another way, or inside the stream, ends the turn as any other failed request.
- A model that declines (`refusal`) shows that as its reply, and the result is `missing`. An answer cut off by its length fails the turn.

`nanoGptVendorOf(slug)` names who made a NanoGPT model, for a picker that groups by vendor: the publisher before the slash under one spelling, else the family the slug starts with, else `Other`.

## An MCP server on a CLI's command line

A chat gets its servers through the launch's `mcpServers`. A CLI you start yourself, in a terminal or for a backend you assemble, takes an HTTP server as arguments instead. `cliMcpArgs(kind, server)` returns them for Claude Code, Codex and Copilot, and nothing for another CLI. The server is a `CliMcpServer`:

```ts
const server: CliMcpServer = {
    name: 'tools',
    url: 'http://127.0.0.1:4000/mcp',
    tokenVariable: 'TOOLS_TOKEN'
};

const args = [...cliMcpArgs('claude', server), ...cliMcpAllowArgs('claude', server.name)];
```

The CLI reads the bearer token from `tokenVariable` in its own environment, so set that variable on the process and keep the token off the line. For Codex the name becomes a key of its config, so it may hold only letters, digits, `_` and `-`; another name throws. Set `directTools: true` on a server whose calls may wait long: Codex then offers its tools to the model directly, never from a Code Mode script or a later tool search (`omit_tools_from`), so a long call is not polled. A `ChatMcpServer` takes the same field. `cliMcpHeaders(tokenVariable)` is the `Authorization` header that Claude Code and Copilot fill in that way, for a `ChatMcpServer` of a Claude chat.

`cliMcpAllowArgs(kind, name)` runs every tool of the server without asking, in every mode: `--allowedTools=mcp__<name>` for Claude Code and `--allow-tool=<name>` for Copilot. Codex gets them allowed in its `cliMcpArgs` already. Allow a server only when it checks each call itself.

## Memory

Claude Code keeps what it remembers in a folder it derives from the working folder, so a worktree starts without the memory of its project. Return an absolute folder from `memoryFolderFor(chatId)` to give every chat of a project the same one. The host asks before every turn, like `foldersFor`, and a change starts the next turn in a new process.

The folder reaches the CLI as `autoMemoryDirectory` in the settings it starts with, which win over the person's own. A person who turned memory off keeps it off. For a terminal, pass the same setting yourself: `claude --settings '{"autoMemoryDirectory":"/absolute/folder"}'`. The other CLIs have no such setting, and `BackendLaunch.memoryFolder` stays unset for them.

## Folders you do not trust

A CLI reads configuration from its working folder: settings with hooks and allow-lists, MCP servers, skills and commands. From an untrusted folder, that configuration can run commands outside the chat's runtime mode. Return `false` from `projectConfigFor(chatId)` for such a chat. The host asks before every turn, like `foldersFor`, and a change starts the next turn in a new process. Absent or `true` loads the configuration as usual.

Check `provider.ignoresProjectConfig` before you offer a provider for such a chat. A provider that cannot ignore it fails the turn with `project-config-unsupported`.

| Provider    | `ignoresProjectConfig` | What `projectConfig: false` does                                                                                                                                  |
| ----------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `true`                 | Starts with `--setting-sources=user` and `--strict-mcp-config`. Project settings, `.mcp.json`, skills and commands stay out. The person's own settings (where a host installs its hooks) still load, but their MCP servers and connectors do not. A `CLAUDE.md` in the folder is still read. |
| Codex       | `false`                | Nothing. A folder's `.codex` layer loads once the person's config trusts the folder or repository, and worktrees inherit that trust. |
| A plain API | `true`                 | Leaves `AGENTS.md` and `CLAUDE.md` of the folder out of the system prompt. |

Measured on Claude Code 2.1.300 and Codex 0.162.1. A provider of your own sets `ignoresProjectConfig` when its backend honors `BackendLaunch.projectConfig`.

## A provider of your own

A `ChatProvider` is data plus a backend: `kind`, `name`, `catalog`, `capabilities`, `command`, `resumeCommand`, `home` for accounts (the variable the CLI reads its folder from and the folder it uses without it), `detect`, the first-prompt and one-shot arguments, and `createBackend(launch, host)`. The `ChatBackend` owns the process, speaks the CLI's protocol, and reports `BackendEvent`s through `host.onEvent`. See [`backends/backend`](https://github.com/basmilius/adecore/blob/main/packages/agents/src/backends/backend.ts) for the interface (exported from `@adecore/agents/chat`) and the built-ins as examples. The optional `forgetHome(folder)` tells a provider that no account uses a config folder any more, so it drops what it keeps of that folder. A backend reads its CLI's output line by line, and a line longer than `MAX_LINE_LENGTH` is dropped and reported as `failed`.

The optional `ChatBackend.steerTurn(input)` adds user input to the running turn without interrupting it. Resolve `true` only once the CLI accepted it, `false` when the input did not join the turn, and reject when the outcome is unknown. A message answered with `false` waits for a turn of its own. Both the Claude and the Codex backend answer `false` for a message that picks a skill, which their CLIs only load at the start of a turn.

The optional `ChatBackend.stopSubagents(threadIds?)` ends the running turns of the CLI's own subagents, by thread, or of all of them without an argument, and returns the threads it had one for. The session calls it when a person stops a subagent or stops the turn together with its subagents. Without it, their rows are only marked as stopped.

A CLI that can hold an answer to a JSON Schema says so with `capabilities.structuredOutput`. With `turn` the schema is `outputSchema` on each `TurnInput`, as Codex takes it. With `session` it is `outputSchema` on the `BackendLaunch`. The backend puts what the CLI gave in `answer` on `turn.done`, a `BackendAnswer`: `{ value }`, or `{ errors, value? }` for an answer the CLI itself turned down. Leave it out when there was none. The session checks the value and writes the result on the turn. Where the CLI or its API turns down the schema itself, end the turn as `error` with `schemaRefused: true` and the reason in `error`. A CLI that ends its process over the schema gets the same field on the `exit` event.

An answer to an optional question can come after the turn that asked has ended. `respondQuestion(requestId, answers, outputSchema?)` then gets the schema of that turn. A backend with `turn` that starts a turn for the answer asks for it in that schema, and repeats it as `outputSchema` on the `turn.started` event. The chat has not opened that turn, so without it the answer is never checked.

Not every model of a provider may take a schema, and not every agent says so before it runs:

- `structuredOutput: false` on a model of the catalog refuses a schema on that model. A model without the field follows the provider's capability, and so does one the catalog does not know, since it may be newer.
- `structuredOutputByModel: true` on the provider turns that around: only a model with `structuredOutput: true` is given a schema, and `ProviderRegistry.list()` says `false` of the rest. Set it on a provider that offers models of many makers.
- `structuredOutputKnown()` answers `false` for as long as the agent has not said whether it takes a schema with each turn. A message with a schema then starts the agent. The session looks at the capability again once `ChatBackend.start` resolved, and ends the turn without calling `sendTurn` when it is still absent. So set the capability before `start` resolves. Where two processes of one agent can differ, such as an old and an updated one, `ChatBackend.takesOutputSchema` says what this process takes and counts over the capability once it started.

A changed model, option or runtime mode applies when the next turn starts, as a new process would. With the optional `ChatBackend.reconfigure(change)`, a `BackendChange` of the selection and the mode, the session first asks the running process to take it. Resolve `true` once it took all of it, `false` for a new process. A change of account, working folder, folders or project configuration always starts a new one. The Claude backend changes the model, effort, fast mode and permission mode in place. It needs a new process for a context window that moves where the CLI compacts, and for full access in a process that was not started with it.
