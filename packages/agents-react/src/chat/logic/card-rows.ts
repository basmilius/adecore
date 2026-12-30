import type { TimelineRow } from '../../host/timeline-row';
import { stripMarkdown } from './timeline-copy';
import { toolFailed } from './tools';

/* What the rows a card went on over come to, for a card that is closed. */
export function summarizeAside(rows: readonly TimelineRow[]): { calls: number; failed: number; said: string | null } {
    // The calls of an open group stand below it as rows too.
    const tools = rows.flatMap((row) =>
        row.kind === 'work-group' ? row.tools : (row.kind === 'work' || row.kind === 'work-live') && !row.nested ? [row.tool] : []
    );
    const reply = rows.findLast((row) => row.kind === 'assistant');

    return {
        calls: tools.length,
        failed: tools.filter(toolFailed).length,
        said: reply === undefined ? null : stripMarkdown(reply.item.text) || null
    };
}
