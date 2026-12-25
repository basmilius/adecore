# Coordination

Modules for agents that hand each other work: an outbox that survives restarts, tasks between a chat and the chats it opened, the lineage of who opened whom, and messages between chats. A plain `AgentHost` installs none of them. A host that lets agents work together composes them around its core. Keep their files outside every folder an agent can write to, and check who may do what before a call reaches them.

## Outbox

`OutboxStore` keeps one record per pending job under `outbox/`, validated by a Zod schema. `OutboxWorker` runs them oldest first per target, with targets in parallel. `enqueue` resolves once the work is on disk, not once it ran.

```ts
import { OutboxStore, OutboxWorker } from '@adecore/agents/coordination';
import { ManualClock } from '@adecore/agents/testing';
import { z } from 'zod';

export async function runOutboxExample(dataDir: string): Promise<string[]> {
    const WorkSchema = z.object({ kind: z.literal('record-result'), payload: z.object({ text: z.string() }) });
    const store = new OutboxStore({ dataDir, work: WorkSchema });

    await store.load();

    const completed = new Map<string, string>();
    const clock = new ManualClock();

    const worker = new OutboxWorker({
        store,
        clock,
        handlers: {
            'record-result': async (entry) => {
                completed.set(entry.id, entry.payload.text);
            }
        }
    });

    worker.start();

    try {
        await worker.enqueue('project-1', 'child-1', { kind: 'record-result', payload: { text: 'Checked the fixture.' } });
        await worker.settled();
        return [...completed.values()];
    } finally {
        worker.stop();
    }
}
```

A handler that throws retries after the delays in `RETRY_DELAYS_MS`, then goes to `onParked`, where you record the failure; `retries` sets how many retries a kind gets (zero gives up at its first failure). Handlers can come later than the worker: `worker.handle(kind, handler)` adds one, `worker.onParked(listener)` another listener, and `kinds` makes `start()` throw while a kind has none. A handler that returns `'wait'` keeps its entry, without using an attempt, until `wake(target)`. A handler can run twice after a crash, so make it idempotent by keying its writes on the entry's id.

`stop()` schedules nothing more and lets running handlers finish. `settled()` waits for those, not for retries or waiting entries. `ManualClock` moves time by hand in a test.

A kind of work is a schema whose `kind` is a literal, so the kinds of one outbox form a discriminated union. `OutboxEntryOf` gives the entry type of a work: the work plus the fields the store adds. `OutboxHandlers` maps every kind to its handler, which resolves to an `OutboxOutcome`, nothing or `'wait'`. The worker reads time from a `Clock`, `systemClock` by default; a chat session takes the same clock.

### Resuming a turn after a restart

A turn the host went down in can go on once the chat loads again. Put `ResumeRunWorkSchema` in the outbox's union. Hand `oweResume` to the chat core as its interrupted-run hook. It needs `projectOf`, `entries` and `enqueue` (`OweResumeDeps`), and enqueues one `ResumeRunEntry` per turn and attempt, however often the chat is loaded. Register `resumeRunHandler` for the kind. It calls `resumeRun(chatId, turnId, attempt)` from `ResumeRunDeps`, so a CLI that will not start retries on the outbox's delays. `resumeRunParked` goes in `onParked`. It ends a resume the worker gave up on through `abandonRun`, with `notResumedNote` and the error as its reason, and leaves other kinds alone.

```ts
const owe = oweResume({ projectOf, entries: () => outbox.list(), enqueue: (projectId, target, work) => worker.enqueue(projectId, target, work) });
const resumeRun = resumeRunHandler({ resumeRun: (chatId, turnId, attempt) => chats.resumeRun(chatId, turnId, attempt) });
const onParked = resumeRunParked({ abandonRun: (chatId, turnId, reason) => chats.abandonRun(chatId, turnId, reason) });
```

### Holding a first prompt

`PendingPromptStore` keeps the first prompt of a node on disk until its chat or session exists, one file per node under `dir`. `take(nodeId)` hands it out once. Two callers in the same tick cannot both get it, and a restart after the take hands out nothing. A host that keeps more beside the prompt passes an `extra` schema, an object schema. Those fields sit at the top level of each record, beside the prompt's own, and `take` returns them with the prompt as a `FirstPrompt`. `prune(drop)` removes what `drop` picks, such as prompts for nodes deleted before anyone ran them. Call `load()` before anything takes a prompt.

```ts
const prompts = new PendingPromptStore({ dir: join(dataDir, 'prompts'), extra: z.object({ brief: z.string().optional() }) });
await prompts.load();
await prompts.put(projectId, nodeId, 'Start on the parser', { brief: 'Publish the result' });
```

## Tasks

A task is what a chat asked of a chat it opened. `TaskStore` keeps them under `tasks/`. `wireTasks` builds the coordinator that settles tasks, the outbox work that starts and wakes chats, and the verbs a context command calls. A set and an array stand in for your app's placement and notifications here:

```ts
import type { ChatCore } from '@adecore/agents/chat';
import {
    OutboxStore,
    OutboxWorker,
    TaskStore,
    restartBackgroundLimits,
    BackgroundLimitWorkSchema,
    DeliverWaitingWorkSchema,
    GiveTaskWorkSchema,
    WakeParentWorkSchema,
    wireTasks
} from '@adecore/agents/coordination';
import { z } from 'zod';

export async function openTaskServices(dataDir: string, chats: ChatCore, placedIds: ReadonlySet<string>) {
    const WorkSchema = z.discriminatedUnion('kind', [BackgroundLimitWorkSchema, DeliverWaitingWorkSchema, GiveTaskWorkSchema, WakeParentWorkSchema]);
    const outbox = new OutboxStore({ dataDir, work: WorkSchema });
    const tasks = new TaskStore(dataDir);
    await outbox.load();
    await tasks.load();
    await restartBackgroundLimits(outbox, Date.now());

    const alerts: Array<{ nodeId: string; title: string; body: string }> = [];
    let worker: OutboxWorker<z.infer<typeof WorkSchema>>;

    const wiring = wireTasks({
        tasks,
        chats,
        outbox: {
            list: () => outbox.list(),
            enqueue: (projectId, target, work, notBefore) => worker.enqueue(projectId, target, work, notBefore),
            remove: (id) => outbox.remove(id),
            wake: (target) => worker.wake(target)
        },
        placed: (nodeId) => placedIds.has(nodeId),
        titleFor: (nodeId) => (placedIds.has(nodeId) ? nodeId : null),
        alert: (nodeId, title, body) => {
            alerts.push({ nodeId, title, body });
        },
        words: { app: 'Example host', cli: 'app-context' }
    });

    worker = new OutboxWorker({ store: outbox, handlers: wiring.handlers, onParked: wiring.onParked });
    await wiring.recover();
    worker.start();

    return {
        tasks,
        wiring,
        worker,
        alerts,
        async close(): Promise<void> {
            wiring.waiting.stop();
            wiring.coordinator.stop();
            worker.stop();
            await wiring.coordinator.settled();
            await worker.settled();
        }
    };
}
```

- `verbs.open(record)` records a task for a chat the caller just opened. Starting that chat is yours. `verbs.give(record)` gives a task to an existing chat and owes it the turn. `verbs.done(childId, text)` settles the child's open task. `chatState(nodeId)` says whether a chat is missing, idle or running, and `involving(nodeId)` lists its tasks.
- A task settles when the child says done, when its first turn ends, or when its process leaves. Running subagents, workflows and background commands (up to 30 minutes) keep it open. An active goal keeps it open until the goal is met, paused or cleared. A goal that Claude Code gave up on after too many Stop hook blocks fails the task, and the result says the goal was not met. A child waiting out a usage limit stays open and wakes nobody.
- Hand in your `NoticeStore` as `messages` and a message the parent sent to a working child keeps the task open until the child had a turn on it, so a correction lands in the same result. Call `coordinator.messagesSettled(childId)` from `NoticeStore.onSettled`, in a microtask, and pass the worker's `onParked` on, or a message that never opens a turn holds the task forever.
- A task with a `machine` has a child that runs elsewhere, and nothing local settles it. `coordinator.settleFromElsewhere(taskId, result, status = 'done')` settles it and wakes the parent once. It returns `null` on a second call or without `machine`. Record where a node's opener runs with `peer: { machineId }` on `AgentLineageStore.put`, and read it with `peerOf(nodeId)`.
- A settled task wakes its parent once the parent is idle. Tasks of one `batchId` wake it together. The wake never carries a result, since a CLI keeps a prompt verbatim through compaction. It names each task and its child, and `words.readResult(task)` says how the parent reads the result.
- A child's approval or question that waits 15 seconds leaves a note in the parent without starting a turn. The note on a question tells the parent how to answer it: `words.cli` names the command line tool, whose `answer <child> <request> --answer A` the note spells out. A host whose agents answer another way passes `answerCall(childId, item)` in place of `cli`, a function that returns the whole call for the item's questions.
- `answerQuestion(requests, nodeId, requestId, given, names)` answers a question a chat waits on, through the same `ChatRequests.answer` a person's answer goes through, so the second answer is refused. `given` holds `answer` for a request of one question, or `answers` keyed by question id. It refuses with a `ToolRefusal` and lists what the chat waits on. An approval is refused, since only a person gives one. `names` are the two inputs as your caller types them, `answer` by default, so a refusal names the right one. Check first that the caller may answer for that chat at all.
- `prune(projectId, ids)` cancels the tasks of chats your app removed.

`TaskStore.subscribe` reports every task written. Send it over your own protocol as `TaskChangedEventSchema`. Call `wireTasks` once per core.

The types around `wireTasks`:

- `TaskWiringDeps` is what it takes, and `TaskWiring` what it returns: the `coordinator` (a `TaskCoordinator`, built from `TaskCoordinatorDeps`), the `waiting` observer, the `verbs`, the `requests`, the outbox `handlers` and `recover`.
- Tasks need of the chats only what a `ChatCore` has, and of the outbox only what any outbox has, whatever other kinds it holds.
- Tasks owe four kinds of work, with the schemas `BackgroundLimitWorkSchema`, `WakeParentWorkSchema`, `GiveTaskWorkSchema` and `DeliverWaitingWorkSchema`, which a host puts in its own union. `restartBackgroundLimits(outbox, now)` fails every limit still owed at start, since the commands it waited on went down with the earlier run. Call it after the outbox loaded and before its worker starts.
- `TaskVerbs` is what a context command reaches. `verbs.open` and `verbs.give` take the task's record.
- `TaskWords` holds the host's words: its name, how an agent answers a question and `readResult`, plus the optional `assignment` and `followUp`, the last line of a wake that says how to give a node that settled more work. `readResult` and `followUp` together are the `WakeWords`.
- `chatRequests(chats)` reads what the loaded chats wait on, as `ChatRequests`. A chat nobody loaded since a restart waits on nothing.
- `WaitingObserver` owes a parent one note when a child's question or approval waited out `WAITING_GRACE_MS`. It never writes the note or wakes the parent itself.
- `wakePrompt(tasks, words, teamsOut)` builds the prompt a woken parent gets.
- `TaskStore` reports to a listener with the whole task, and to a client's sink with an event, `{ event: 'task.changed', payload }`.

## Lineage

`AgentLineageStore` records under `lineage/` which chat opened which, with depth, project, runtime mode ceiling and end time. A fork a person made has `relation: 'fork'` and is no descendant. `depthOf` and `openedCount` let your app cap depth and count. The store caps nothing itself. Keep the ceiling `ceilingForOpening(opener, requested)` returns and clamp later starts with `narrowerMode`, so a restart never widens an agent.

`endChildren` ends the chats a chat opened, recursively. Add `EndChildrenWorkSchema` to the outbox. `owe(target)` writes the obligation first. Its handler marks the lineage ended, removes work that would restart them, cancels their tasks and stops them deepest first through your `stop(nodeId, reason)`. List every kind of your own work that would restart a chat in `reviving`. An entry of its work is an `EndChildrenEntry`.

`rehome(nodeId, projectId)` moves a node's record to another project, for a chat your app moved. It returns false when no record exists.

## Messages

`NoticeStore` keeps messages waiting for a chat under `notices/`, capped per chat and in age: at most `MAX_NOTICES` per chat, none older than `NOTICE_MAX_AGE_MS`. A message is a `Notice`. `take` hands them to the model once, and `show` marks them seen by a person. The store tracks the two apart.

After you checked who may write to whom, `deliverToChat(store, chatNoticeTargets(core), notice)` stores a message and returns what happens next:

| Result       | Meaning                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wake`       | A turn is owed. Enqueue a `DeliverMessageWorkSchema` entry, handled by `deliverMessageHandler`.                                                                           |
| `no-chat`    | The message waits for the chat's next prompt.                                                                                                                             |
| `in-turn`    | The running turn may take the message through `steerNotices`. Otherwise enqueue the same entry when that turn finishes, for a chat that has messages waiting.             |
| `rate-limit` | Messages opened `MAX_MESSAGE_TURNS` turns in that chat within `MESSAGE_TURN_WINDOW_MS`. The message waits, marked `limited`, so two chats cannot wake each other forever. |

`messageTurns(items, now)` counts the turns messages opened in a chat within the window, read off its thread, and `messagesMayWake` says whether one more may open; `ChatNoticeTargets.mayWake(id)` answers it for a chat, and `deliverMessageHandler` checks it again before it opens a turn, marking the messages it holds back through `WakeChat.holdMessages`. A turn a person or a settled task started does not count. A message held this way shows as `limited` on its line in the thread, and a person hands it over with a prompt of their own (`ChatActions.send`), whose turn takes every waiting message. `steerNotices` needs of a chat only a way to steer it. `NoticeStore.onSettled` says when a message was heard or dropped, so a thread can stop showing it as waiting.

`NoticeNotes` hands waiting messages to the next prompt through `promptNotesFor`. `unshownNotes` and `showNotices` show them to a person, in the chat as a `NoticeChat`.

`MessageWords` are the host's words in a message: its app, its nodes and its CLI. `deliverMessageHandler` takes `DeliverMessageDeps` and handles the work of `DeliverMessageWorkSchema`, whose entry is a `DeliverMessageEntry`.
