import { taskIdOfRow } from '@adecore/agent-contracts';
import type { ChatThreadItem } from '../../chat-sink';
import type { ToolLook } from '../../host/host';
import { matchToolLook } from './tool-looks';

const NOT_IN_AN_ID = /[^\w-]+/;

/*
 * The calls of the host's tools that opened a task, by item id, where the row of that task stands in the thread
 * itself. The row says who works on what, so the thread draws no line for the call and counts no step. Only the call
 * that opened a task can name it in its answer from above the row; one that names it later, such as a list, keeps its line.
 */
export function taskCallsOf(items: readonly ChatThreadItem[], looks: readonly ToolLook[] | undefined): ReadonlySet<string> {
    const calls = new Set<string>();
    const below = new Set<string>();

    for (const item of items.toReversed()) {
        if (item.kind === 'subagent') {
            const taskId = taskIdOfRow(item);

            if (taskId !== null) {
                below.add(taskId);
            }
        } else if (item.kind === 'tool' && item.state === 'done' && below.size > 0) {
            const answer = matchToolLook(item, looks)?.call.output ?? '';

            if (answer.split(NOT_IN_AN_ID).some((word) => below.has(word))) {
                calls.add(item.id);
            }
        }
    }

    return calls;
}
