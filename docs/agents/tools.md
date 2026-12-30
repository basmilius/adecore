# Tools

A host can give its agents tools to call back into it, for example to open another chat, hand over a task or write in a document. The package declares tools, checks their input, writes the schema an MCP client lists and [serves them over MCP](#serving-over-mcp). Your app says who holds a token, which tools that caller has, and hands each tool only what it may touch.

```ts
import { defineTool, defineToolkit, ToolRefusal, toolInputSchema } from '@adecore/agents/context';
```

## A tool

A note tool over a write function of your app's own, with a dry run that checks everything and writes nothing:

```ts
import { z } from 'zod';
import { defineTool, defineToolkit, requiredField, ToolRefusal } from '@adecore/agents/context';

interface Call {
    expectedRevision?: number;
    authorized: boolean;
    write(text: string, expectedRevision?: number): Promise<void>;
}

const noteWrite = defineTool('note', {
    name: 'note_write',
    description: 'Writes a note to the active document.',
    input: z.object({
        text: requiredField('note_write needs text').describe('The note text'),
        revision: z.number().int().optional(),
        dry_run: z.boolean().optional()
    }),
    async run(input, call: Call) {
        if (!call.authorized) {
            throw new ToolRefusal('not-permitted', 'This caller may not write this document.');
        }

        if (input.dry_run !== true) {
            await call.write(input.text, input.revision);
        }

        return [input.dry_run === true ? 'preview\tvalidated' : 'note\twritten'];
    }
});

export const noteTools = defineToolkit('note', [noteWrite]);
```

`defineTool` takes a `ToolSpec` and returns a `Tool`. A `Toolkit` holds the tools of one area, such as everything about notes. A tool belongs to one toolkit, named as the first argument of `defineTool`. `defineToolkit` throws when a tool names another toolkit or two tools share a name. Those are mistakes in your code, so they throw a plain `Error`. A tool name is lower snake case, and `defineTool` also throws for an input `toolInputSchema` cannot describe.

`annotations`, the `ToolAnnotations`, tell a client what to expect before it runs a tool: `readOnly` for one that changes nothing, `destructive` for one that removes or overwrites what it cannot give back.

Your `write` must check the revision in the same step as the write. `REVISION_FIELD` is the name of the field a write takes its revision in. `DRY_RUN_PREVIEW` is a sentence that tells a model a dry run is never needed for safety.

## Input

`parseToolInput(tool, input)` checks the input against the tool's schema and returns it parsed. Then `tool.run(input, call)` runs the tool. The check treats a field set to `null` as left out, since models send `null` for fields they skip.

Input that is no object, a field the tool does not have (also when it is `null`), or a value the schema refuses all throw a `bad-arguments` refusal. Its one line holds `fields` and the field names, tab-separated, so a model sees what the tool takes. A schema message names the field it is about.

`requiredField(message)` is a string field that may not be missing or empty. `lengthOf` measures input for a size message. `orNote(lines, note)` answers a note for an empty list.

## Schemas

`toolInputSchema(tool.input)` is the input schema an MCP client lists, a `ToolInputSchema`. It keeps `type`, `description`, `enum`, `required`, `items` and the `properties` of an object, at every depth. An `enum` holds strings, numbers or booleans, so `z.literal([1, 2])` and `z.literal(true)` keep their choices. A record is an `object` without `properties`. It leaves out bounds, `additionalProperties`, null branches and every union branch but the first. A field of no one type, such as `z.unknown()`, `z.date()` or a literal of a string and a number, throws instead of being listed as text. A field with a default or `.optional()` is not required, and a transform shows the type it starts from. The description comes from `.describe()` or `.meta()`.

The bounds still hold, since `parseToolInput` checks the input against the full schema. A model learns them from a refusal instead of from every tool list.

## Refusals

`ToolRefusal(code, message, lines?)` is a refusal with advice. It is a `CodedError`, so a host that catches those catches a refusal too.

`refusalBody` writes `refused`, the code and the message as one tab-separated line, then one advice row per line. `refusalRows` leaves out `refused`. A `ParsedRefusal` holds the `code`, the `message` and the advice `lines` of one. `field(value)` makes a value safe for one field, so a tab in a title cannot break a row. None of them shape what an MCP client receives; [`refusalResult`](#refusals-over-mcp) does.

## Serving over MCP

`@adecore/agents/mcp` answers MCP requests with your tools. It needs `@modelcontextprotocol/server`, an optional peer that no other entry loads:

```sh
bun add @modelcontextprotocol/server
```

`toolHandler(options)` returns a `ToolHandler`, a function from a `Request` to a `Response`, for a host with an HTTP server of its own:

```ts
import { servedTool, toolHandler } from '@adecore/agents/mcp';

const handle = toolHandler({
    name: 'notes',
    version: '1.0.0',
    callerFor: (token) => sessions.get(token) ?? null,
    toolsFor: (session) =>
        noteTools.tools.map((tool) =>
            servedTool(tool, { authorized: session.mayWrite, write: session.write }, (lines) => [{ type: 'text', text: lines.join('\n') }])
        )
});

const response = await handle(request);
```

The `ToolServerOptions`:

| Option | What it does |
|---|---|
| `name`, `version` | What a client reads of the server. |
| `instructions` | What a client tells its model about the tools as a whole. Optional. |
| `callerFor(token)` | Who holds the bearer token of a request, or `null`. |
| `toolsFor(caller)` | The tools that caller has. Asked again for every list and every call. |
| `refusalOf(error)` | The `ToolRefusal` an error of your own stands for, or `null`. Optional. |
| `unknownTool(name, tools)` | The refusal for a tool the caller does not have. Optional; by default it names the tools the caller does have. |

Every request stands on its own: there are no sessions, and the token is checked each time. A missing or unknown token gets status 401 and nothing else, not even the list of tools.

### Served tools

A `ServedTool` is one tool as one caller has it. `servedTool(tool, call, contentOf)` makes one from a tool of `defineTool`. It checks the input, runs the tool with `call`, and `contentOf` turns the output into `ToolContent`: the texts and pictures the client receives. `contentOf` may be async, for example to read a picture from disk.

A host may also write a `ServedTool` by hand, for a schema with a field of its own or a `_meta` hint for one client. Its `run` gets the input as it came and checks it itself.

### Refusals over MCP

A `ToolRefusal` reaches the client as an error result with the text `refused <code>: <message>`, followed by one line per piece of advice. `refusalResult(code, message, lines?)` makes that result.

Any other error is written to the log. The client reads only `refused failed: <tool> failed unexpectedly`, since a message can hold paths or secrets. To let a model read an error of your own, return a refusal for it from `refusalOf`.

### A listener for Node

`listenForTools(options)` takes the same options and serves them on a free port, for a host without an HTTP server:

```ts
import { listenForTools } from '@adecore/agents/mcp';

const listener = await listenForTools(options);
// listener.url is http://127.0.0.1:<port>/mcp

await listener.close();
```

The `ToolListener` accepts connections on `127.0.0.1` only. A request whose `Host` is not this address or `localhost` with its port, or whose `Origin` is another site, gets status 403 before its token is read. So does one that sends either header twice, and a repeated `Authorization` gets 401. That keeps out a web page whose domain points at this computer. A body may hold 1 MB. `close()` ends open connections too.

`toolHandler` makes none of these checks. Do them in your own server before you hand a request over.

## Chat transcripts

`renderTranscript(items)` from `@adecore/agents/context` renders chat items as a conversation for another agent. Assistant UI blocks use their stored text fallback. A subagent gets one summary line in the parent conversation, without its own activity. Tool calls show up to 300 characters of input and 2000 characters of output, with workflow phases when present. Questions and approvals keep their request ids and current state, and pending questions include their answer fields and choices.

`boundedTranscript(items, budget)` renders a thread for an agent that takes the conversation over, in at most `budget` bytes. It leaves out items without a turn and notes with `said`, so an earlier handoff is not handed over again. A thread that does not fit keeps the person's first request and the last turns, newest first. A turn that no longer fits keeps its request, the messages the person sent into it, its last answer and its newest steps. The messages of one turn take at most a quarter of the budget together. A message or step that is too long keeps its start and its end. A line in the text says how much was left out at each place. The `BoundedTranscript` it returns has the `text`, the number of last `turns` in it, whether that is `all` of the thread, and an `extent` for the sentence around it:

```ts
const { text, extent } = boundedTranscript(items, 24 * 1024);
const prompt = `What follows is ${extent}, as text.\n---\n${text}\n---`;
// What follows is its first request and the last 3 of its 40 turns, 1 of those shortened, as text.
```

The host decides who may read a thread, which items go in, and any final line limit.
