# Composer

The box a person writes a message in, with everything that goes with it: `@` for files and other chats, `$` for skills, `/` for commands, attachments, the model and permission settings, messages queued behind a running turn, and the approvals and questions the chat waits on.

```tsx
import { Composer } from '@adecore/agents-react/chat/ui';
```

<Demo src="agents/composer" />

```tsx
<Composer
    chatId={chatId}
    info={info}
    focused={isActiveView}
    disabled={!connected}
    providerFixed={false}
    onSend={(text, extras) => void scope.chats.send(chatId, text, extras)}
    onRetarget={(provider, selection) => scope.chats.retarget(chatId, provider, selection)}
/>
```

`info` is the chat's `ChatInfo` from the store. The composer reads the CLIs from the scope.

A composer belongs to one chat. Drawn for another `chatId`, it starts over as that chat's composer: the draft, a file still being read, a send that waits and the undo history all stay with the chat they were for. No key is needed for that.

## Collapsed until it has the focus

Set `collapsible` where the composer stands under something a person came for, such as a dashboard. It then shows only the input while the focus is somewhere else. The controls open when the input or one of them gets the focus. They also stay while there is something to act on: a draft, a running turn, a queued message, Continue or a notice. The default is `false`.

With `collapsible="scrolled"` the composer of a chat shows only its input while a person reads back in the thread, also with a draft in it. It opens again at the end of the thread, or as soon as they press or type in it.

`focused` still puts the focus in the input, which opens the composer. Pass `focused={false}` to start collapsed; the input stays reachable with Tab.

`ComposerBox` takes the same `collapsible` for a `footer` of your own, with `expanded` to keep that footer in view and `away` to fold by a state of your own and not by the focus.

## Its ground

The composer lets a little of the thread through, blurred. The browser draws that blur again whenever something moves behind it, once for every composer on screen. Where several stand on a surface that pans, set `--composer-backdrop` and `--composer-ground` on an element around them for a solid card:

```css
.board-card {
    --composer-backdrop: none;
    --composer-ground: var(--surface-raised);
}
```

## A prompt in a form

`PromptEditor` is the composer's editor as a form field, for a prompt sent later, such as a template. It has the same `@`, `$`, `/` and `#` pickers and chips, without a chat. Pass the CLI's `skills` (and your own as `hostSkills`), the `cwd` that `@` searches and the `referables` that `#` offers, and keep the `PromptDraft` it returns. `promptPicks(draft, referables)` turns the picks into `ChatSendExtras` for the send. Of the references it takes the ones the editor draws as a chip, so give it the draft as it stands in the box: a `#Name` in a code span or a fenced block is text.

```tsx
<PromptEditor value={draft} onChange={setDraft} label="Prompt" placeholder="What should the agent do?" skills={skills} cwd={folder} referables={referables} />
```

Pass `footer` to draw it as the composer's card, with that row under the text. [`RunSettings`](../providers/model-picker.md#run-settings-and-accounts) fits there. `ComposerBox` is the card on its own, with the same `footer`, to show a prompt that cannot be edited in the same look.

## Sending

`onSend(text, extras)` gets the text without the white space around it and `ChatSendExtras`: the picked `mentions`, `skills` and `chats`, and the `attachments` as uploads. `quotes` says which parts of the text quote a reply and which answer it. Paths and skill names stay in the text too; the lists are what the thread draws as chips. `referenceNames` says how the text spells each of `chats` and `references`, by id, so send it along: without it the thread goes by the current names, so the chip of a numbered `#Plan 2` can point to the wrong view, the one that is called `Plan`, or be missing. A file named in the text is the label `[Image #N]` or `[File #N]` there, and the named files come first in `attachments`; see [Files named in the text](#files-named-in-the-text).

A copy from a message or the composer puts the chips as JSON under `application/x-adecore-chips` beside the plain text, where a reply's `[Name](#id)` reads `#Name`. Pasting it back restores the chips while the plain text is unchanged, and numbers a name as a [pick](#pickers-and-pasting) does. Plain text gets chips for a known `$skill` and a `#Name`, and for `@path` only when the paste holds nothing else.

When `onSend` returns nothing, the composer clears its draft at once. If a send can fail, return a promise of what became of the message, a `ChatSendAnswer`: a `ChatSendOutcome`, or the older `true` and `false`.

| Outcome | Also | What it says |
| --- | --- | --- |
| `sent` | `true`, nothing | The host took the message. |
| `refused` | `false` | The host said no, or the message never left. It did not arrive. |
| `uncertain` | | The request went out and no answer came back. The message may have arrived. |

Mod+Alt+Enter sends and, once that promise resolves `sent`, calls the host's `openNewChat(scopeId, chatId)`.

```tsx
import { failedSendOutcome } from '@adecore/agents-react/chat';

<Composer
    // ...
    onSend={(text, extras) =>
        scope.chats.send(chatId, text, extras).then(
            () => 'sent' as const,
            (error) => failedSendOutcome(error)
        )
    }
/>;
```

`failedSendOutcome(error)` reads the outcome of a failed request from the code every transport puts on a refusal: `not-connected` and any code a host answers with are `refused`, and `disconnected`, `timeout`, `bad-reply` or an error without a code is `uncertain`: the request went out and no answer was read. A promise that rejects is read the same way, so never turn every failure into `false`: a link that drops after the host acted on the request would then put the message back as unsent, and a person would send it twice.

The composer holds what it sent until that promise settles, and never sends it again by itself. A `refused` message comes back as the draft it was, pills and files included. Into a box that is quiet it goes at once, above whatever was typed since, and a line says it was not sent. A box is not quiet while a send waits for a file, a queued message is open in it, or a file is still being read: what is under way there was meant for the draft as it stands. The whole message then waits in a line with a Put back button, as it does when its files do not fit beside files added since. Nothing is put back into a queued message that is open; the button returns once that message is saved or left. Show the reason for the failure yourself; the composer only knows that the host did not take it.

An `uncertain` message never goes back into the box by itself, where the next Enter would send it a second time. It waits whole beside the box, with a line that says it may have been sent and a Put back button, so a person can look at the conversation first. The same goes for a queued message that was taken out of the queue or saved there without an answer: the machine may have let go of it, so the copy is kept, and the line says it may still be in the queue.

Continue after a stopped turn goes through `onSend` as well, with a fixed prompt and no draft to bring back. It takes the place of Stop, so it ignores the second click of a double click and any click in the first half second after Stop left. A `refused` Continue puts the button back. An `uncertain` one does too, under a line that says it may have been sent, so the composer itself warns where the host says nothing.

The answer may come after the composer that sent the message is gone, such as in a view that was closed or hidden meanwhile. The message then waits for the next composer of that chat on the page and comes back there. It is kept in memory only, so it does not outlive the page.

A message that waits for Put back waits with its chat, not with the composer that showed it. After another chat was on screen, a remount or a hidden stretch, the next composer of the chat shows the same line and the same button, and puts nothing in the draft by itself.

`sendFromComposer(key, how)` from `@adecore/agents-react/chat` sends what a composer on screen holds, for a menu row of your own. Pass the scope's `keyOf(chatId)` and how to send: `default`, `alternate` or `and-new`. It returns `false` when that chat has no composer on screen. `SEND_AND_NEW_SHORTCUT` is Mod+Alt+Enter, for a menu to print.

`stepEffortFromComposer(key, step)` steps the chat's reasoning effort `up` or `down` and reports it in the composer's notice line. It also returns `false` without a composer on screen. Bind its key in the host.

Before the first message, picking another CLI's model calls `onRetarget(provider, selection)`, which moves the empty chat. After it, or with `providerFixed`, the picker offers only the chat's own CLI.

A model picked in the composer becomes the default for new chats of that CLI. A runtime mode picked there applies to that chat only; set the default with `rememberChatPreferences`.

## Keys

`Mod` is Command on macOS and Control elsewhere. A key the host's `isAppShortcut` claims passes through.

The send key is the person's `sendKey` in the [chat preferences](/agents-react/guide/persistence): `enter` (default), `mod-enter-multiline` (Enter sends one line, Mod+Enter several) or `mod-enter`. Where Enter does not send, it adds a line. Offer the choice in your settings with `CHAT_SEND_KEYS`, `sendKeyLabel`, `sendKeyHint` and `rememberSendKey` from `@adecore/agents-react/chat`.

| Key                         |                                                                              |
| --------------------------- | ---------------------------------------------------------------------------- |
| Enter                       | Sends, except inside a code fence that is not closed yet, where it adds a line. Adds a line where Mod+Enter is the send key. |
| Enter in a list             | Starts the next item; on an empty item, leaves the list.                     |
| Shift+Enter                 | A new line.                                                                  |
| Mod+Enter                   | Sends from anywhere.                                                         |
| Alt+Enter                   | Sends the other way while a turn runs: steers instead of queueing, or the reverse. |
| Mod+Shift+Enter             | Sends the other way too, where Mod+Enter is the send key.                    |
| Mod+Alt+Enter               | Sends, then opens a new chat through the host's `openNewChat`; without it, sends the other way. |
| Tab, Shift+Tab in a fence   | Indent and outdent. Outside a fence, Tab moves the focus.                     |
| Up and Down in a picker     | Move through it; Enter or Tab picks. With a modifier, Enter does what it does without a picker and sends the text as typed. |
| Escape in a picker          | Closes it. Enter then sends the text as typed, and the next Escape leaves the box. |
| Up in an empty box          | Brings back an earlier message; Escape puts it back.                         |
| PageUp, PageDown            | Scroll the thread.                                                           |
| Mod+S                       | Stashes the draft; in an empty box, brings back the newest stashed prompt.   |
| Mod+Z                       | Undoes, a removed picture and its pills included. While a pasted file is still being read, takes back that paste only. |
| Mod+Shift+V                 | Pastes a long text inline instead of as a file.                              |

The composer handles `/model`, `/compact` and `/clear`. Other CLI commands go out as text, except terminal-only ones (`usableSlashCommands`). The picker lists `/goal` for every CLI with the `goals` capability.

## Pointer

A press in the box's empty space puts the caret at the end of the text. Links, buttons, form controls and tab stops keep their own cursor and never take the focus. Mark a `ComposerSlot` control that is none of these with `data-composer-action`.

## Goals

While the chat has a goal, the composer draws a dock at its top: the goal's state, objective, progress and actions. The actions are pause, resume and clear for `goals: 'native'`, clear between turns for `goals: 'command'`, and none when the host's actions have no `goal`. `GoalPill({ chatId })` shows a running goal in a header without the thread.

```tsx
import { GoalPill } from '@adecore/agents-react/chat/ui';
```

## Pickers and pasting

`@` searches files through the host's `searchFiles` and lists the chats of `useReferableChats` above them. `$` lists the CLI's skills. A sigil opens a picker only at the start of a word, and `$` also after the `*` of bold or italic text (`**$review**`).

A view, node or chat picked with `#` gets a number when the draft points at another one of that name: `#Plan`, then `#Plan 2`. A pasted reference gets one by the same rule, and [`joinDrafts`](/agents-react/guide/persistence) uses it too. The number stands in the text and in `referenceNames`. What the draft already points at keeps its name, also when it is pasted once more. So does a reference whose chip was deleted, until the draft is sent or replaced, since an undo can bring that chip back. Where the words behind a pasted name would make it the name of another view, it gets a new name, or stays as words when its old one is still in use. A copied reference pasted right against a word, a chip or a sign gets a space there, so it is a chip at once; plain text is pasted as it is.

A host's `useSkills(scopeId, chatId)` adds skills of its own above the CLI's, each a `HostSkill`: the `name` the text holds as `$name`, the `title` a person reads, a `description` for the hint and an `AgentMark` as its `icon`. Typing after `$` finds one by its title or its name. Its chip shows the title under that mark, while the text, the send, a copy and a paste keep `$name`. The send lists it in `skills` like any other; leave its name out of what the CLI runs with the agents host's `hostSkillsFor`. While the list is empty, loading or failed, `$` shows the CLI's skills alone.

```ts
const CHAT_HOST: Partial<ChatHost> = {
    useSkills: (scopeId, chatId) => useSkillsOf(scopeId, chatId) ?? NO_SKILLS
};
```

Copied cells or words can come with a picture of themselves. When the clipboard holds plain text, HTML and one picture, the text is pasted and the picture left out.

A pasted or dropped file becomes an attachment, within the contract's [limits](/agent-contracts/conversation#attachments). Files that are still being read count toward those limits, and a send waits for them. The room they will take, in number and in bytes, is held with their place in the text, and every way a file gets into a draft counts it: another file a person adds, a pill pasted back after a cut, an undo. A file that comes back into the draft meanwhile can still take the last room; the files that were being read then all stay out, the draft is left as it is and a line says which file did not fit. That send is the draft as it stood with those files: it is called off when a read fails, a paste is taken back or added, the box gets another draft, or anything else changes it, whether the person edits it or text reaches it from outside, such as `offerDraft` or a stashed prompt. Enter then sends what they see. A file that is still being read for a draft the box no longer holds is left behind at once and has no part in any of this. A file lands only in the draft it was added to and at the place held for it. When that draft or that place is gone by the time it is read, a line says the file was not added. Long pasted text becomes a `paste-1.txt` attachment, whose pill takes the place of the paste. Past `PROMPT_COUNTER_FROM` characters the box shows a counter, and past `PROMPT_MAX_CHARS` it refuses to send. The counter counts the text as it leaves, so a pill counts as its label.

## Files named in the text

A file a person pastes, drops or picks gets a pill at that place in the sentence, whatever its type. A picture is a small thumbnail and "Image N". Any other file is the icon of its type and "File N": the icon comes from the file's name, as in a file tree, and a type the set does not know gets the plain file. The word follows the language, with a capital, such as "Afbeelding N" and "Bestand N" in Dutch. The name of the file is in the pill's accessible label. A paste and the file picker use the caret, a drop the place it was let go of.

The strip above the text shows every file under the number its pills have, a picture as a thumbnail and any other file as a card with its icon, name and size. The number is a square of one size in a medium weight, on a thumbnail and on a card alike, so one digit and two take the same room. Pictures and other files count apart, so "Image 1" and "File 1" can stand in one sentence. N is the place of the file's first mention in reading order among the files of its kind, so a pill put in before the others renumbers them, and files the text never names count after the named ones.

- The pointer or the focus on a file in the strip lights its pills, and the pointer on a pill lights its file in the strip.
- Deleting a pill takes its file with it once no other pill names it. The cross on a file in the strip takes the file and every pill of it. Either is one step of the editor's history: a notice offers Undo for five seconds, and its button runs the same undo as Mod+Z, so a redo works too.
- The button on a file in the strip, its menu, or dragging it into the text names the file once more. The strip then shows how often it is named. The buttons of a file say its kind, its number and its name, such as "Name image 2, screenshot.png, in the text", so two files of one name are told apart by what is heard as well.
- A copy of text with pills reads `[Image #N]` and `[File #N]` anywhere else. Pasted into the draft it was copied from, it names the same files again, and a cut followed by a paste moves a pill.
- In code, a quote or the text of a link a pill is drawn as the label it is sent as, since the thread draws it as text there. That goes for a fenced block, indented code, a code span that runs over a line end, a quote in a list item and the line right after a quoted one, which Markdown draws inside the quote. The composer reads the draft with its own Markdown grammar for this, as the thread reads the message with its renderer. It keeps its file but is no mention of it: the file counts with the ones the text never names, and deleting the label leaves it.

Only a pill names a file. Typing or pasting `[Image #1]` or `[File #1]` as text does not make one in the draft, and the message carries it with a backslash in front, `\[Image #1]`, so the thread and the machine read it as text too.

When the message leaves, each pill becomes the label [`[Image #N]` or `[File #N]`](/agent-contracts/conversation#files-named-in-the-text) and the named files go first in `attachments`, in the order of their first mention, pictures and other files as one list, followed by every other file as the draft held it. A draft without a pill or a typed label leaves exactly as before. A text with a label in it, from a pill or typed, keeps the indentation of its first line where that means something, as four columns of code or the place of a list marker do: the labels were numbered for the text as it stood, and without that indentation a label in code would name a file to everyone who reads the message. That holds for a message taken back from the queue as well, where a label that stood in code is plain characters with no pill on it. Nothing else crosses the wire: no key, no range and no new field.

In the thread a label is a pill again: `[File #N]` draws the icon and "File N" of the N-th attachment that is no picture, and a click on it does what a click on that file's card above the message does. The card shows the same number, in the same square, and how often the text names it, and lights up with its pills. A label inside a quote, code or a link is never a pill there, whatever else is read from the text. A kind is numbered only when the text names one of it, so a message without a label draws as it always did.

A message that comes back with its own files (taken back from the queue, opened to edit, or refused by the host) gets its pills again, each on the file its label counted. Joining it with a draft that names files of its own renumbers both, so two messages that each said "Image 1" read 1 and 2. It joins whole or not at all: when its files do not fit in the box, it waits beside it with the same Put back button as a send that was not taken. A message a person takes out of the queue joins the box they asked for it in; one that comes back by itself, such as the draft from before a queued message was edited, waits beside a box that is in the middle of something. Either reaches the composer of its chat that is on screen, also when that is not the one that asked. An earlier message brought back with Up gets its pills too, once its files are read back through `attachments.read` of the host. Until then, and for good when they cannot be read or do not fit, each of its labels reads as the words of its pill, such as "Image 1". Text from anywhere else, such as `offerDraft` or a stashed prompt, never names a file of the draft: a label in it stays text.

## Drafts, stash and queue

Each chat keeps its draft while the composer is away; see [Persistence](/agents-react/guide/persistence). `offerDraft(chatId, text)` puts text under the draft for a person to send, mounted or not. While a queued message is open in the box, the text joins the draft that waits under it, and a line under the box says so.

The stash holds prompts for every chat. Mod+S puts the draft there, and the stash picker lists them. A restored prompt brings back its text, quotes, mentions, skills and references, not its files. In another chat its quotes no longer lead back to a reply. In a box that holds a draft it goes under that draft. A pill goes on the shelf as its label, `[Image #N]` or `[File #N]`, which is plain text when the prompt comes back.

A send during a turn queues the message. Option or Alt with Send or Enter steers the running agent instead, and `useSendDelivery` reverses the two. The composer passes `delivery: "steer"` or `delivery: "queue"` in `ChatSendExtras`. Steering needs the provider's [`steer` capability](/agent-contracts/providers#providers); without it every send queues. A person can send a queued message at once, which steers it where that is possible, or take it back into the draft. A steered message stands [in the thread](/agents-react/chat/timeline), not in the task list.

The send button says what a press does. Where nothing runs it is an arrow. While a turn runs it is a list icon when the message queues and an arrow when it steers, and it changes with Option or Alt held; the tooltip names it.

### The task list

What waits stands in the top of the box as a list of tasks, with what already went out: the row that runs, the ones that are done, stopped or failed, and the pictures and files of each. It goes once the last task is over. The heading folds it to one line with the count, the progress and the next task, and the next composer opens the way a person left the last one.

- Drag a waiting task by its handle, or press Option or Alt with the up and down arrows on it. The context menu has Move up and Move down. The pause button stops the list after the task that runs. Both need a host that answers them ([`useCanOrderQueue`](/agents-react/guide/host)).
- Send now, Edit and Remove show on a row under the pointer or the focus.
- When the agent ends its turn with a question (`info.queueAsked`), the list waits and says so, with a button that goes on with the next task. What a person sends then goes to the agent as the answer; Option or Alt puts it on the list. The same goes for a list they paused.
- After a stop or an error, a message joins the back of the list and the list goes on. Option or Alt sends it to the agent first.

Where the host changes a queued message where it stands ([`useCanEditQueued`](/agents-react/guide/host)), Edit opens it in the box over the draft, Enter saves it and Escape puts the draft back. The box is that message meanwhile and no draft of the chat: storage keeps the chat's own draft, which waits under it. The next composer of the chat on the page goes on with the edit where the last one left it. The edit is kept in memory only, so after a reload the box holds the chat's own draft and the queued message stands as the host has it. A host may say for a while that it does not change queued messages, such as before its machine told what it answers. An edit that is open stays open through that: Enter says it cannot be saved now, and Escape still puts the draft back.

## Holding a prompt card

While a person types, an approval or question card stays out of the way, so a key meant for the text never answers it. The composer shows a Show now bar meanwhile. A typing pause of two seconds lifts the hold. Sending or leaving the box lifts it at once.

## Quoting and replying per point

Selecting text in a reply offers Quote. A selection that touches two or more items of a list also offers Reply per point, with their number. A partly selected item counts whole, and a nested list belongs to the item it is in.

Both put questions in the text at the caret. A question is gray and locked, and its answer goes on the line under it:

- Tab goes to the next point without an answer.
- Shift+Enter adds a line to the answer. On an empty last line it leaves the answer, and what follows is text of its own. An arrow or a click past the first or the last point leads there too.
- Backspace at the start of an answer selects the question. Another Backspace removes it and keeps the answer as text.
- With two or more points, Enter waits once while one has no answer and says so. The next Enter sends. Mod+Enter and the send button never wait.

Points without an answer stay out of the message, unless it holds nothing else. `onSend` gets the text as Markdown and the `quotes` in it as ranges, in `ChatSendExtras`; see [Quotes in a message](/agent-contracts/conversation#quotes-in-a-message). Under a quote the `/` menu offers only skills and the host's expanding commands, since any other command has to be the whole message.

In the thread a message with `quotes` draws in the same form. A click on a question leads back to the reply with `jumpToTimelineItem`, which takes options (`flash`, `onMissing`).

The text field of the composer under a `Timeline` grows to 40% of the thread's height, at least 200px and at most 320px, and scrolls from there. Anywhere else it stops at 200px. Set `--composer-max-height` around it for a limit of your own.

## Props

| Prop                     | Type                                                      |                                                                       |
| ------------------------ | --------------------------------------------------------- | --------------------------------------------------------------------- |
| `chatId`                 | `string`                                                  |                                                                       |
| `info`                   | `ChatInfo`                                                | The chat as the store holds it.                                        |
| `focused`                | `boolean`                                                 | Whether the composer and its prompts take the keyboard.               |
| `disabled`               | `boolean`                                                 | Nothing can be sent or answered, such as while the host is away.      |
| `readOnly`               | `boolean`                                                 | Nothing can be written, while the chat's prompts can still be answered. `false` by default. |
| `providerFixed`          | `boolean`                                                 | The chat belongs to one CLI; the picker offers only its models.       |
| `onSend`                 | `(text: string, extras: ChatSendExtras) => void \| Promise<ChatSendAnswer>` | A promise says what became of the message.          |
| `onRetarget`             | `(provider: AgentKind, selection: ModelSelection) => Promise<void>` |                                                              |
| `answerPromptsElsewhere` | `() => void`                                              | The prompts are answered somewhere else; the composer only points there. |

## ComposerInput

The text field alone, on a plain string. Markdown, chips and keys are up to you.

<Demo src="agents/composer-input" />

```tsx
const input = useRef<ComposerInputHandle>(null);

<ComposerInput ref={input} value={text} placeholder="Describe the change" disabled={false} tabbable onChange={(value) => setText(value)} />;
```

The handle has `focus()`, `setCaret(pos)` and `insert(text, at?)`, which types over the selection or at a place of its own. `undo()` runs the editor's own undo and says whether there was anything to undo. `state()` is the editor state as it stands, `edit(change)` runs a transaction built from it, and `posAt(x, y)` is the place in the text under a point of the window, or `null` outside the text. `onKeyDown`, `onPaste` and `onCopy` (also for cut) get `(event, view)`, run before the editor's own and return `true` when they handled it. `onChange` and `onSelectionChange` get the text, the selection and the editor state. Keep `extensions` and an element `placeholder` stable between renders, since a new one reconfigures the editor.

An outside `value` reaches the editor as the one span that differs from what it holds, moves the caret to the end and skips the undo history. The editor holds every line end as a line feed. A value with other line ends, such as a message that came back from another machine, is drawn with line feeds, the ranges handed in beside it are read as counted over the text as given, and the caret goes to the end of what the editor holds. `Composer` brings a draft to line feeds itself before it reaches the editor, so its text and its ranges always agree. Such a transaction carries the `externalChange` annotation, so an extension of your own can tell it from typing.

`images` hands the editor the files of a draft and the ranges where its text names a picture, and `onImagesChange(images, change)` reports them as they change, with what the step took out. The editor is where both live: hand back the lists it reported, and keep each list's reference while it did not change. A new list of ranges is a draft set from outside, which starts a new undo history. Without `images` the editor holds no file, as in `PromptEditor`.

`draftId` says which draft the editor holds. Give it a new value when the box gets another draft rather than the same one changed, such as after a send: the places held for files that are still being read go with the old draft, so none of them lands in the new one.

`composerEditorExtensions` builds the composer's extensions for an input of your own. `PlainTextarea` is the textarea for a written answer unless the host's `dictation` hands another.
