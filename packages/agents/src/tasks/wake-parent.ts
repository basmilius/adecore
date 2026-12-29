import type { ChatItem, Task } from '@adecore/agent-contracts';
import type { WakeChat } from '../chat/wake-chat.ts';
import type { OutboxOutcome } from '../outbox/outbox-worker.ts';
import type { TaskStore } from './task-store.ts';
import type { TaskWork, WakeParentEntry } from './task-work.ts';

export interface WakeWords {
    /* How the parent reads the whole result of one task. */
    readResult: (task: Task) => string;
    /* How to give a node that settled more work, as the last line of the wake. */
    followUp?: string;
}

/*
 * The prompt a woken chat's CLI gets. It names every task with its child's id and says how to read
 * the result, but never carries the result: a CLI keeps a prompt verbatim through compaction (Codex
 * does), so results pasted in pile up in a long-running parent until it has no room left to work.
 */
export function wakePrompt(tasks: readonly Task[], words: WakeWords, teamsOut = 0): string {
    const head = tasks.length === 1 ? 'A task you gave has settled.' : `${tasks.length} tasks you gave have settled.`;

    const sections = tasks.map((task) => {
        const empty = (task.result?.text ?? '') === '';

        return `## ${task.title} (node ${task.childId}, task ${task.id}): ${task.status}\n${empty ? 'It left no result text.' : words.readResult(task)}`;
    });

    const together = tasks.some((task) => task.batchId !== undefined)
        ? ['The tasks of one team call come in together, once every one of them has settled.']
        : [];

    const out =
        teamsOut === 0
            ? []
            : [
                  `${teamsOut === 1 ? 'A team you gave is' : `${teamsOut} teams you gave are`} still out: you are woken with all of a team's results once its last task settles.`
              ];

    return [head, ...sections, ...together, ...out, ...(words.followUp === undefined ? [] : [words.followUp])].join('\n\n');
}

/* The label of the turn a wake opens: what a person reads above it in the thread. */
function wakeLabel(tasks: readonly Task[]): string {
    return tasks.map((task) => task.title).join(', ');
}

function wakeNote(tasks: readonly Task[]): string {
    return `Woken by ${tasks.length} finished ${tasks.length === 1 ? 'task' : 'tasks'}`;
}

/* An unacknowledged attempt waits for a person's next turn, rather than retrying on every chat event. */
function deliveryBlocked(items: readonly ChatItem[], tasks: readonly Task[]): boolean {
    return items.some(
        (item, index) =>
            item.kind === 'turn' &&
            item.deliveryPending &&
            item.taskIds?.some((id) => tasks.some((task) => task.id === id)) &&
            (item.state === 'running' || !items.slice(index + 1).some((later) => later.kind === 'turn' && later.origin !== 'agent'))
    );
}

function deliveryPending(items: readonly ChatItem[], tasks: readonly Task[]): boolean {
    return tasks.some((task) => {
        const turn = items.findLast((item) => item.kind === 'turn' && item.taskIds?.includes(task.id));

        return turn?.kind === 'turn' && turn.deliveryPending;
    });
}

interface WakeParentDeps {
    tasks: Pick<TaskStore, 'pendingWake' | 'readyWake' | 'openBatches' | 'markWoken' | 'dropWake'>;
    /* The chat as it is now, loading it from disk when nobody has; null for a chat that has no thread any more. */
    chat(chatId: string): Promise<WakeChat | null>;
    words: WakeWords;
}

/*
 * CLI acceptance lives in the saved turn before the task store consumes its result, so a restart
 * between those writes can finish delivery without opening another turn.
 */
export function wakeParentHandler(deps: WakeParentDeps) {
    return async (entry: WakeParentEntry): Promise<OutboxOutcome> => {
        const parentId = entry.target;
        const pending = deps.tasks.pendingWake(parentId);

        if (pending.length === 0) {
            return;
        }

        const held = (): OutboxOutcome => (deps.tasks.readyWake(parentId).length < deps.tasks.pendingWake(parentId).length ? 'wait' : undefined);

        // Nothing to say yet, so the chat is not loaded from disk for it.
        if (deps.tasks.readyWake(parentId).length === 0) {
            return held();
        }

        const chat = await deps.chat(parentId);

        if (chat === null) {
            await deps.tasks.dropWake(parentId);

            return;
        }

        const items = chat.items();
        const named = new Set(items.flatMap((item) => (item.kind === 'turn' && !item.deliveryPending ? (item.taskIds ?? []) : [])));
        const already = deps.tasks.pendingWake(parentId).filter((task) => named.has(task.id));

        if (already.length > 0) {
            await chat.persist?.();
            await deps.tasks.markWoken(already.map((task) => task.id));
        }

        const tasks = deps.tasks.readyWake(parentId).filter((task) => !named.has(task.id));

        if (tasks.length === 0) {
            return held();
        }

        if (deliveryBlocked(items, tasks)) {
            return 'wait';
        }

        const teamsOut = deps.tasks.openBatches(parentId).length;

        if (
            !chat.wake({
                text: wakePrompt(tasks, deps.words, teamsOut),
                label: wakeLabel(tasks),
                note: wakeNote(tasks),
                taskIds: tasks.map((task) => task.id),
                work: 'continued'
            })
        ) {
            return 'wait';
        }

        await chat.persist?.();

        if (deliveryPending(chat.items(), tasks)) {
            return 'wait';
        }

        await deps.tasks.markWoken(tasks.map((task) => task.id));

        return held();
    };
}

interface OweWakeDeps {
    enqueue(projectId: string, target: string, work: TaskWork): Promise<void>;
}

/* A settled task owes its parent a wake; one entry per task, and the first to run takes every task there is. */
export function oweWake(deps: OweWakeDeps, task: Task): Promise<void> {
    return deps.enqueue(task.projectId, task.parentId, { kind: 'wake-parent', payload: { taskId: task.id } });
}
