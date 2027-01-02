import type { ChatToolItem } from '@adecore/agent-contracts';
import { isRecord } from '@adecore/utils/record';
import type { ChatThreadItem } from '../../chat-sink';
import type { TodoItem } from '../../host/timeline-row';
import { parentOf } from './parent-call';

function stateOf(status: unknown): TodoItem['state'] {
    if (status === 'completed') {
        return 'done';
    }

    return status === 'in_progress' ? 'active' : 'open';
}

/* The agent's own to-do list as this call wrote it, empty when it cleared the list; null for any other call and for a write that failed, which left the list as it was. */
export function todosOf(tool: ChatToolItem): TodoItem[] | null {
    if (tool.name !== 'TodoWrite' || tool.state === 'error' || !isRecord(tool.input) || !Array.isArray(tool.input.todos)) {
        return null;
    }

    const written: unknown[] = tool.input.todos;

    const todos = written.flatMap((entry): TodoItem[] =>
        isRecord(entry) && typeof entry.content === 'string' && entry.content.trim() !== '' ? [{ text: entry.content, state: stateOf(entry.status) }] : []
    );

    return todos.length === 0 && written.length > 0 ? null : todos;
}

interface TodoList {
    /* The call that began the list, which its row goes by. */
    tool: ChatToolItem;
    todos: TodoItem[];
}

/*
 * The one list of a turn: where the agent began it, as its last update left it. An agent sends the whole list at every
 * change, so a row for each would repeat it. Null for a turn without a list, or with one the agent cleared.
 */
export function todoListOf(turnItems: readonly ChatThreadItem[]): TodoList | null {
    const updates = turnItems.flatMap((item) => {
        const todos = item.kind === 'tool' && parentOf(item) === null ? todosOf(item) : null;

        return item.kind === 'tool' && todos !== null ? [{ tool: item, todos }] : [];
    });

    const tool = updates.find((update) => update.todos.length > 0)?.tool;
    const todos = updates.at(-1)?.todos ?? [];

    return tool === undefined || todos.length === 0 ? null : { tool, todos };
}

// A list up to this long shows whole.
const WHOLE_LENGTH = 8;

// How many of the steps that are left a longer list shows.
const SHOWN_AHEAD = 3;

interface ShortTodos {
    /* How many finished steps are folded into one line. */
    done: number;
    shown: TodoItem[];
    /* How many later steps are folded into one line. */
    more: number;
}

/* A long list around the step the agent is on; null for one that shows whole. */
export function shortTodos(todos: readonly TodoItem[]): ShortTodos | null {
    const left = todos.filter((todo) => todo.state !== 'done');

    if (todos.length <= WHOLE_LENGTH || left.length === 0) {
        return null;
    }

    const active = left.filter((todo) => todo.state === 'active');
    const next = left.filter((todo) => todo.state === 'open').slice(0, Math.max(0, SHOWN_AHEAD - active.length));
    const ahead = new Set([...active, ...next]);
    const done = todos.length - left.length;

    // A fold takes a line itself, so it never stands for one step alone.
    const more = left.length - ahead.size > 1 ? left.length - ahead.size : 0;
    const folded = done > 1 ? done : 0;
    const shown = todos.filter((todo) => (todo.state === 'done' ? folded === 0 : more === 0 || ahead.has(todo)));

    return { done: folded, shown, more };
}
