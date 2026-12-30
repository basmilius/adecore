# Chat list

The chats of a person, newest first and by day. The ones that need an answer stand on top, and archived chats sit in a section that folds.

```tsx
import { ChatList } from '@adecore/agents-react/chat/ui';
```

<Demo src="agents/chat-list" />

The app hands in the chats and keeps where their titles and the archive are stored. The list reads no store, so it also works without a `ChatScopeContext`.

```tsx
<ChatList
    chats={chats.map(({ info, title, archived }) => ({
        id: info.chatId,
        title,
        archived,
        createdAt: info.createdAt,
        state: chatStateOf(info),
        icon: <AgentIcon kind={info.provider} />
    }))}
    currentId={currentId}
    onOpen={(chat) => open(chat.id)}
    menu={(chat) => <Menu.Item onClick={() => archive(chat.id)}>Archive</Menu.Item>}
/>
```

## Props

| Prop                  |                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| `chats`               | The chats, in any order. See below.                                                                      |
| `currentId`           | The chat on screen beside the list, which gets the selected ground.                                      |
| `onOpen(chat)`        | A person picked a chat. It gets the object you handed in, with any fields of your own.                   |
| `menu(chat)`          | The `Menu` items of a chat, for the button on its row and for a right-click. Every chat has actions then, so it returns an element and never `null`. Without `menu` no row has a menu. |
| `archiveOpen`, `onArchiveOpenChange` | Holds the fold of the archive yourself, to keep it across a reload or to open it during a search. |
| `empty`               | What stands in the list while no chat is open, such as first tasks. A sentence says so by default, and `null` leaves it out. |
| `className`, `ref`    | Go on the `<nav>`. The list has no padding and does not scroll: put it in a `ScrollArea`.                |

`ChatListProps<T>` types them, where `T` is your own chat with the fields of a `ChatListEntry`:

| Field       |                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------ |
| `id`        | The id of the chat.                                                                                                |
| `title`     | The name on the row, on one line.                                                                                  |
| `createdAt` | When the chat started, as a `Date` or in milliseconds. It decides the order and the day.                           |
| `state`     | What the chat is doing, from [`chatStateOf`](/agents-react/chat/limits#limitdock-and-limitpill). `finished` says nothing. |
| `archived`  | Puts the chat in the archive. One that waits stays there, and its row says so.                                     |
| `icon`      | A mark of 14 pixels before the title.                                                                              |
| `detail`    | The line under the title, such as the question the agent asked.                                                    |

## Days

A chat stands under Today, Yesterday, This week (the six days before today) or Earlier, by the calendar of the person reading. A list that stays open follows midnight and a change of time zone within half a minute.

## Many chats

A row draws again when its chat is another object, when it is selected or no longer selected, and when the day, the time zone or the language changes. Keep the objects of the chats that did not change, or every row draws again with them. `menu` runs when a menu opens, so it and `onOpen` may be new on every render.

## Search

Filter the chats before you hand them in. While a person searches, set `archiveOpen` so a match in the archive shows, and use `empty` to say that nothing matches. `empty` also shows when only archived chats match, so pass `null` while there is any match.

## Focus

A chat that moves to another section, because its agent asks something or a person archives it, keeps the keyboard focus on the same button and scrolls into view. When it goes into the folded archive the focus goes to the list. To start on the chat on screen, focus the `[aria-current]` element inside `ref`.
