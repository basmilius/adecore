import { taskIdOfRow } from '@adecore/agent-contracts';
import type { ChatThreadItem } from '../../chat-sink';
import type { ToolLook } from '../../host/host';
import { matchToolLook } from './tool-looks';

/*
 * The calls of one turn that opened tasks, by item id, each with the id of the first task's row, where every task
 * the host says it opened has a row below it. The rows say who works on what, so the thread draws no line for the
 * call and counts no step.
 */
export function taskCallsIn(turnItems: readonly ChatThreadItem[], looks: readonly ToolLook[] | undefined): ReadonlyMap<string, string> {
    const calls = new Map<string, string>();
    const below = new Map<string, string>();

    for (const item of turnItems.toReversed()) {
        // What a subagent did is drawn under its own row.
        if ((item.kind !== 'subagent' && item.kind !== 'tool') || item.parentToolUseId) {
            continue;
        }

        if (item.kind === 'subagent') {
            const taskId = taskIdOfRow(item);

            if (taskId !== null) {
                below.set(taskId, item.id);
            }

            continue;
        }

        const opened = below.size === 0 ? [] : (matchToolLook(item, looks)?.openedTasks ?? []);
        const row = opened.every((taskId) => below.has(taskId)) ? below.get(opened[0] ?? '') : undefined;

        if (row !== undefined) {
            calls.set(item.id, row);
        }
    }

    return calls;
}
