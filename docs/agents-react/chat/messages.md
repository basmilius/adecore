# Messages and code

The renderers the thread draws text with, for a message, a note or a block of output outside it.

```tsx
import { Markdown, MessageMarkdown, ReplyMarkdown } from '@adecore/agents-react/chat/ui';
```

<Demo src="agents/markdown" />

## Markdown

Three renderers of GitHub-flavored Markdown with the typography plugin's `prose` styles. None renders raw HTML.

- `MessageMarkdown({ text, mentions?, skills? })` draws what a person sent. Line breaks stay, a typed tag stays text, and picked files and skills become chips. A blockquote is muted, with the text after it right under it, like a question in the composer.
- `ReplyMarkdown({ text, streaming, arriving? })` draws a reply, parsing one block at a time. While `streaming`, new words fade in and an open code fence highlights as it grows; `arriving` fades in whole blocks instead.
- The rows of a reply read the CLI and chat they belong to (`{ provider, chatId? }`) from the reply they are in; a subagent's conversation sets its own.
- `Markdown({ text, breaks?, fileLinks?, muted?, rehypePlugins?, componentOverrides? })` draws any other text. `breaks` keeps line breaks, `fileLinks` (on by default) links paths through the host's `fileLinks`, and `muted` dims the text like a thought.

A link to a pull request or an issue on GitHub draws as a chip with the repository and the number from its address, such as `weather#222`. Words that say more than that stay before the chip. The chip says nothing about its state, and nothing is requested to draw it. A bare `#222` stays text.

A path becomes a link when the host's `fileLinks.target(text, cwd)` finds one. `FileLinkContext` sets the folder for relative paths; the thread sets it to the chat's `cwd`.

A commit hash of 7 to 40 characters in inline code becomes a link when the host's `useCommitLink` knows the commit. Look it up locally: a long thread names many hashes, and each one on screen asks.

## CodeBlock

A fenced block, highlighted with Shiki in the theme of the host's `code`. The block keeps its size while the grammar loads. An unknown language stays plain text.

<Demo src="agents/code-block" />

```tsx
<CodeBlock code={source} lang="ts" />
```

`useCodeTheme()` returns the theme id in use. `CodeStreamingContext` marks a fence as still open; `ReplyMarkdown` sets it.

`view` replaces the code inside the same frame, such as with what the code draws, while Copy still copies `code`.

`lines` numbers and marks lines: `{ start: 12 }` shows a number beside every line, counted from 12, and `{ marked: [13] }` puts the accent ground behind those lines, counted from `start` or from 1 without it. The numbers are never part of a selection.

The controls show on hover or focus, and always without hover. The optional `actions` node adds your own controls beside Copy. In the chat's own replies, the host's [shell action](/agents-react/guide/host#slots-and-cards) goes there.

## Mermaid diagrams

[Pele](https://pele.run) (MIT) draws a ```` ```mermaid ```` fence as a diagram, and reads Mermaid 12.1 syntax. Pele loads lazily with the first closed fence. An open fence shows its source; text Pele cannot draw stays source with a note.

A button beside Copy switches between diagram and source; Copy copies the source either way. The diagram uses the theme's tokens and follows theme changes, also those of the nearest [`ThemeScope`](/ui/layout/theme-scope).

The block's outer element says how far the diagram is in `data-diagram-state`, for a page that waits on it before it prints or captures a reply:

| Value | When |
| --- | --- |
| `pending` | The fence is still open, the source and font the block shows now are not laid out yet, or the diagram's image has not loaded. An older drawing may stay on screen meanwhile; a note that an older source could not be drawn does not. The block is `aria-busy`, also while it shows its source. |
| `ready` | The current source is drawn in the current font and colors, and its image has loaded. A diagram laid out before is on screen at its first paint and ready once its image loads. While the block shows its source, `ready` comes once the source is laid out. |
| `failed` | Pele cannot draw the current source, or its image does not load, and the block shows the source with a note. A diagram that throws while it draws shows a message in its place, which carries `failed` as well. |

The state follows the source, the font, the colors and the image's `load` or `error` event; it sets no timer of its own. A new color or a switch back from the source draws a new image, which is `pending` until it loads. A page that waits for `ready` or `failed` on every `[data-diagram-state]` knows each diagram is done.

The drawing is an SVG `data:` image without links, images or scripts. A Content Security Policy needs `data:` in `img-src`, and no `'unsafe-eval'`.

## AnsiOutput and FadingWords

`AnsiOutput({ text, limit?, tailLines? })` draws command output with its colors, bold, italics and underlines, and drops other control sequences. `tailLines` keeps the last lines and `limit` the first characters, with a line saying how much was left out. The colors come from the `--term-ansi-*` tokens; see [CSS](/agents-react/getting-started#css).

`FadingWords({ text })` fades in each word as text grows.

<Demo src="agents/ansi-output" />

`parseAnsi(text, options)` and `stripAnsi(text)` are the parser alone. `wordSegments`, `rehypeFadeWords`, `rehypeChips` and `remarkHtmlAsText` are the renderers' plugins. `splitMarkdownBlocks` splits text into `MarkdownBlock`s as `ReplyMarkdown` does; a top-level fence carries a `MarkdownFence` with its marker, info string and body.
