import type { ChatToolItem } from '@adecore/agent-contracts';
import type { TimelineRow } from '../../host/timeline-row';
import { stripMarkdown } from './timeline-copy';
import { toolFailed } from './tools';

/* The calls a row stands for. Those of an open group stand below it as rows too, so they count there. */
export function toolsOf(row: TimelineRow): readonly ChatToolItem[] {
    if (row.kind === 'work-group') {
        return row.tools;
    }

    return (row.kind === 'work' || row.kind === 'work-live') && !row.nested ? [row.tool] : [];
}

/* Every call a fold over these rows takes out of sight, the ones inside a card included. */
export function foldedToolsOf(rows: readonly TimelineRow[]): ChatToolItem[] {
    return rows.flatMap((row): readonly ChatToolItem[] => {
        if (row.kind === 'work-card') {
            const between = new Map(row.between?.map(({ after, rows: inner }) => [after, inner]));

            return row.items.flatMap((item) => [...(item.kind === 'tool' ? [item] : []), ...foldedToolsOf(between.get(item.id) ?? [])]);
        }

        return row.kind === 'workflow' || row.kind === 'sent' ? [row.tool] : toolsOf(row);
    });
}

/* The row between the calls of a card that draws the item `id`; null for an item that is a call of the card or is not in it. */
export function rowBetween(row: TimelineRow, id: string): TimelineRow | null {
    const rows = row.kind === 'work-card' ? (row.between ?? []).flatMap((entry) => entry.rows) : [];

    return (
        rows.find((inner) => inner.id === id) ??
        rows.find((inner) => toolsOf(inner).some((tool) => tool.id === id) || ('thought' in inner && inner.thought?.id === id)) ??
        null
    );
}

/* What the rows a card went on over come to, for a card that is closed. */
export function summarizeAside(rows: readonly TimelineRow[]): { calls: number; failed: number; said: string | null } {
    const tools = rows.flatMap(toolsOf);
    const reply = rows.findLast((row) => row.kind === 'assistant');

    return {
        calls: tools.length,
        failed: tools.filter(toolFailed).length,
        said: reply === undefined ? null : stripMarkdown(reply.item.text) || null
    };
}
