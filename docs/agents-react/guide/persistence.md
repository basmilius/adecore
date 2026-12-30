# Persistence

Four records outlive a reload: drafts, chat preferences, the stash and the usage page's choices. Threads and everything else come from the host again.

## Configure first

```ts
import { configureChatStorage } from '@adecore/agents-react';

configureChatStorage({ namespace: 'my-app' });
```

Call it before the first render, outside React. The first read of any record fixes the configuration, and configuring after that throws `Configure chat storage before using chat stores`. There is no reset.

| Record        | Key                        |
| ------------- | -------------------------- |
| `drafts`      | `<namespace>.chat.drafts`      |
| `preferences` | `<namespace>.chat.preferences` |
| `stash`       | `<namespace>.chat.stash`       |
| `usage`       | `<namespace>.usage`            |

The namespace is `adecore` unless you set one. `keys` names a record's whole key and wins over the namespace. A record's name is `drafts`, `preferences`, `stash` or `usage`.

## Where it is kept

Without `storage` the records go to `localStorage`, or to memory when it is unavailable. `storage: null` keeps them in memory. Anything else is a synchronous adapter, `{ getItem(key), setItem(key, value) }`:

```ts
const records = new Map<string, string>();

configureChatStorage({
    namespace: 'my-app',
    storage: { getItem: (key) => records.get(key) ?? null, setItem: (key, value) => void records.set(key, value) }
});
```

A failed write keeps the value in memory for the session. When a draft does not fit, the store saves it without its files. The files stay in the draft until the page reloads or closes, and a line under the box says so.

## Moving from older keys

List older keys, and the first read copies the old record over:

```ts
configureChatStorage({
    namespace: 'my-app',
    legacyKeys: { drafts: ['old-app.drafts'] },
    legacyNamespaces: ['old-app']
});
```

A current key that holds anything wins. Otherwise the read tries `legacyKeys` in order, then `legacyNamespaces`, and copies the first value it finds unchanged. The old key stays.

## What the records hold

- Drafts are keyed by chat id, not by scope, so keep chat ids unique on the page. A draft holds its text, mentions, skills, referenced chats, quotes and files, and where its text names one of those files. Those ranges are stored beside the files they point into, each over the readable text `[image]` or `[file]`; when storage has no room for the files, the draft keeps its text with the labels `[Image #N]` and `[File #N]` instead. `readDraft`, `writeDraft` and `useDrafts` read and write them; `offerDraft(chatId, text)` adds text under the draft. `EMPTY_DRAFT` is a draft with nothing in it.
- `quotes` of a draft are ranges over its text: the question on lines of its own and `answer`, which starts on the next line and is empty until a person answers. A reader that does not know them sees the questions as plain text. A record from before `quotes`, with a `quote` and a `quoteSource`, reads as text that answers that quote, and the next write stores the new shape.
- Preferences hold the model per CLI (`selectionByProvider`), the last CLI, the runtime mode for chats and terminals (`full-access` by default), the account per host and CLI for a host that keeps no order of its accounts (`accountByMachine`), the reading width, the send key, the starred models and `changedAt`. `chatPreferencesPayload` builds the payload of `ChatClient.setPreferences`.
- The preferences are a `ChatPreferences` in the store `useChatPreferences`; `readChatPreferences()` reads them outside React. `rememberChatSelection(provider, selection)` stores the model picked for a CLI. `defaultProvider(preferences)` is the CLI a chat without one opens on, the last one a model was picked for, and `selectionFor(preferences, provider)` the model a chat of that CLI starts with, or `null` to leave it to the CLI.
- The send key is Enter, Enter until the message runs over one line, or Mod+Enter always.
- The stash holds up to `STASH_LIMIT` prompts, newest first, for every chat. It keeps text, mentions, skills and file names, not the files: each prompt carries an entry per file that says what it was.
- Usage holds the period (`7d`), the metric (`cost`) and the currency (`USD`).

## A draft on another device

A host can carry a draft along to another device. The package reads, sets and reports it; the wire and the store in between are the host's.

```ts
import { isEmptyDraft, listenDrafts, packDraft, readDraft, setDraft, unpackDraft, type PackedDraft } from '@adecore/agents-react/chat';

const stop = listenDrafts((chatId, draft) => sendSoon(chatId, packDraft(draft, { files: false })));

function draftArrived(chatId: string, packed: PackedDraft): void {
    if (isEmptyDraft(readDraft(chatId))) {
        setDraft(chatId, unpackDraft(packed));
    }
}
```

- `listenDrafts(listener)` calls `listener(chatId, draft)` on every change of a `ChatDraft`: typing, a file, a pick, `offerDraft`, and the empty draft after a send. That is every keystroke, so wait a moment before you send one on. It does not report a draft that `setDraft` put there, so two devices never echo. It returns the function that stops it.
- `setDraft(chatId, draft)` replaces the draft, also in a composer on screen. A file still being read is left out, and a send that waits for one is called off. A queued message open in the box stays open, and the new draft waits under it. Use `writeDraft` only for a chat without a composer.
- `packDraft(draft, { files })` makes the JSON of a draft, a `PackedDraft`, and `unpackDraft` reads it. `imageRefs` of a `ChatDraft` only means something on the page that made it, so never send that object itself. With `files: false` the files stay behind and the text reads `[Image #N]` where it named one.
- `joinDrafts(above, below)` makes one draft of two and gives `{ draft, rejected }`. When the files of `above` do not fit, `draft` is `below` as it was and `rejected` names those files. Where both use one name for two things, one of the names gets a number in the text and in `referenceNames`, so each still points at its own. A reference that no name can save, such as one that lands in an open code fence, stays as words without the `#`.
- `isEmptyDraft(draft)` says whether there is nothing in it to send.

## Another window

Another window of the same origin sends a `storage` event. Reload a record when its key changes:

```ts
import { CHAT_PREFERENCES_KEY, CHAT_STASH_KEY, reloadChatPreferences, reloadStash } from '@adecore/agents-react/chat';
import { reloadUsagePreferences, USAGE_PREFERENCES_KEY } from '@adecore/agents-react/state';

window.addEventListener('storage', (event) => {
    if (event.key === CHAT_PREFERENCES_KEY) {
        reloadChatPreferences();
    }

    if (event.key === CHAT_STASH_KEY) {
        reloadStash();
    }

    if (event.key === USAGE_PREFERENCES_KEY) {
        reloadUsagePreferences();
    }
});
```

`CHAT_PREFERENCES_KEY`, `CHAT_STASH_KEY` and `USAGE_PREFERENCES_KEY` follow the configuration. Drafts have no reload. A window reads the stash again before it adds or deletes a prompt, so windows never overwrite each other's prompts. Without `reloadStash` the picker shows a prompt from another window only after such a change.
