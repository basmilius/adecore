# Intelligent UI renderers

An agent can answer with a block of components: a summary, a table, a checklist, choices. [`@adecore/intelligent-ui`](/intelligent-ui/) compiles and evaluates the block; the renderers here draw it. The [language](/intelligent-ui/language/syntax), the [components](/intelligent-ui/components/status) and the [host integration](/intelligent-ui/getting-started) have their own pages.

<Demo src="agents/intelligent-ui" />

## Drawing a reply

The assistant row of the `Timeline` draws a reply with UI blocks. It splits the text, so prose stays Markdown and each block becomes one card. A Summary at the start of a block is the head of the card, hairlines separate the parts under it, and Choices are its foot. A block that holds only words, links, images or a callout stands in the text without a card. A reply item carries its `ui` blocks, its `uiAnswers` and its `uiQueries`.

The persisted answers are `ChatUiAnswer` records; an answered block shows its choice and closes its inputs. The queries hold the first readings of a live block. Input state lasts for the page's lifetime.

## What the host supplies

A renderer never sends a message, reads a path or opens an address itself. Everything a block does outside itself goes through `ChatHost.intelligentUi`. Leave a callback out and that part does nothing.

| Callback | Without it |
| --- | --- |
| `sendChoice(scopeId, payload)` | Required. Resolves with `sent` or `queued`. |
| `query(scopeId, payload)` | A live block shows its frozen reading and does not refresh. |
| `link(scopeId, payload)` | File, Diff, Commit and Node links stay text. |
| `openLink(scopeId, reading)` | A link chip draws but does nothing. |
| `diff(scopeId, payload)` | An [open Diff](/intelligent-ui/host/links#open-diffs) stays a chip. |
| `openUrl(scopeId, url)` | A source cannot be opened. |
| `useProjects(scopeId)` | A Project is its name in plain words. It answers a function from an id to a `UiProject`, or null. |
| `subscribe(scopeId, chatId, changed)` | Visible blocks only refresh on their own interval. |

## Models

A `Model` draws through `ChatHost.ModelView`, a component that gets `UiModelViewProps`. The host picks the 3D viewer and reads the file.

| Prop | What it is |
| --- | --- |
| `scopeId`, `chatId` | The chat the block is in. |
| `attachmentId` | The attachment the block names. |
| `url` | The attachment's bytes, as `attachments.useUrl` resolved them. |
| `label` | What the model shows, for a screen reader: the block's `alt`, its caption, or a word for a 3D model. |
| `alt` | The block's `alt`, when it gave one. |
| `caption` | The caption as plain text, empty without one. |

The view fills a 320px frame across the reply column, with the caption under it; draw no caption of your own. A view that throws shows a message in its frame. Without `ModelView` or the attachment, the model is a row with its alt text and caption.

## Custom renderers

`UI_RENDERERS` maps every catalog component to a renderer. The typecheck fails for a catalog component without an entry. `Show`, `Each`, `Column` and `Option` map to `null`, since their parents handle them.

```tsx
import { UI_RENDERERS } from '@adecore/agents-react/chat/ui';

const renderer = UI_RENDERERS[node.type];
const element = renderer === null ? null : createElement(renderer, { node, context }, children);
```

A renderer gets `UiRendererProps`: the evaluated `UiViewNode`, its rendered `children` and the block's `UiRenderContext`. The context has the block's `phase` (`streaming` or `final`), its `answer`, and the host callbacks as `link`, `openLink`, `openUrl` and `onChoose`. An input changes state only through `node.bindings.value.onValueChange`, a Button only through `node.onAction()`.

A renderer is a component for the props of its catalog entry. In the context, `link` answers a `chip` it can open or `plain` text, with a label, `diff(nodeId)` answers what the host read for an open Diff (`reading`, the `patch`, or `refused` with its reason) and is undefined where the Diff stays a chip, a Place's point is in decimal degrees, and `answer` is the choice and whether it is `sending`, `sent` or `queued`. A live value comes with the previous reading and whether it changed or went stale. `liveNode` answers a `UiLiveNodeState` for a node that reads live data: `live`, or `stale` while a failed read left its last value. The block dims every stale node itself, so a renderer only lights a value that changed.

`UiBlockFrame` is the card around a block, with a footer for live status, the answer and compiler notes. A part this version cannot draw shows as its Markdown. Its props are `UiBlockFrameProps`. It takes the evaluated top-level nodes as `nodes` and lays them out itself, so it asks for the drawing with `draw(nodes, parent)`: some nodes to draw, and the type of the component they stand in, `$block` for the block itself. Pass the renderers' `context` too, so a fold is remembered and an open Diff has its patch. `children` stand in place of the nodes, for a block shown as its Markdown. Set `bare` where the block stands in a card of your own: it then has no border, no head and no fold. The footer takes the live status as a `UiLiveStatus` (fresh, reading, failed or refused, what it reads and when), the answer, and the notes as `UiBlockFix` records, `{ code, message }`.

A few helpers draw the data of a block for a renderer of your own:

- `uiChartData(data, kind, target?)` returns the series a chart can draw as `UiChartData`: the labels, a series per numeric key (the first six), and the axis range, which holds the `target`. It returns `null` without rows or series. `UiChartValues` is the labels and series alone.
- `uiTableColumns(node)` returns the `UiTableColumn`s a table can draw, each with its key, title, unit and kind.
- `uiNodeLabel(node)` returns a node's text on one line, for a control or a screen reader that needs a string.

The [reference](/agents-react/reference) lists every export.

## Words and accessibility

The words live in the `agent-chat` namespace under `blocks`, in English and Dutch. `uiReasonText` translates a host reason code, falling back to the host's sentence.

Every tone has its own icon, so color never carries meaning alone. A card is a named group, not a live region. A chart is an image with a one-sentence summary and a hidden table of its values. Motion follows the reduced-motion setting.
