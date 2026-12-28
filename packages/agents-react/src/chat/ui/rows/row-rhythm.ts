import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { type TimelineRow } from '../../../host/timeline-row';
import { isBlock } from '../../logic/timeline';

/* Below this distance from the bottom a thread follows what the agent writes; above it the reader scrolled back on purpose. */
export const FOLLOW_THRESHOLD_PX = 40;

/*
 * A person's message, or one another node sent: both are said to the chat and drawn the same way. So is a note
 * the host said, where `hostSpeaks` says the host draws it as a message (`ChatHost.saidBy`).
 */
export function saidToChat(row: TimelineRow, hostSpeaks = false): boolean {
    return row.kind === 'user' || row.kind === 'message' || (hostSpeaks && row.kind === 'note' && row.said === true);
}

/*
 * A seam where tool lines meet prose gets the block gap, and so does the row under a visual, an app's
 * card or the card of a run, which have no margin of their own, and each end of a run of sent messages,
 * which sit as tight as work lines so a fan-out reads as one stretch. A question and the answer after it
 * never take a seam.
 */
export function rowRhythm(row: TimelineRow, previous: TimelineRow | null, hostSpeaks = false): string {
    const question = saidToChat(row, hostSpeaks);
    const bare = previous?.kind === 'visual' || previous?.kind === 'app-card' || previous?.kind === 'work-card';
    const seam =
        !question &&
        previous !== null &&
        !saidToChat(previous, hostSpeaks) &&
        (isBlock(row) !== isBlock(previous) || bare || (row.kind === 'sent') !== (previous.kind === 'sent'));

    return clsx(question && 'pb-(--chat-answer-gap)', seam && 'pt-(--chat-block-gap)');
}

/*
 * Whether a reply's header goes over this row, and the time it shows: the first row after the question
 * or the agent's own turn opener, whatever row that is, dated when that turn began. A thread that
 * starts halfway through a reply has no time to show.
 */
export function replyHeader(row: TimelineRow, previous: TimelineRow | null, hostSpeaks = false): { at: number | null } | null {
    if (saidToChat(row, hostSpeaks) || row.kind === 'turn-start') {
        return null;
    }

    if (previous === null) {
        return { at: null };
    }

    if (previous.kind === 'user') {
        return { at: previous.item.createdAt };
    }

    if (previous.kind === 'message') {
        return { at: previous.createdAt };
    }

    if (previous.kind === 'note' && saidToChat(previous, hostSpeaks)) {
        return { at: previous.createdAt ?? null };
    }

    if (previous.kind === 'turn-start') {
        return { at: previous.turn.createdAt };
    }

    return null;
}

// A transform also shifts a descendant's sticky position after it was resolved against the scrollport.
export function rowPosition(kind: TimelineRow['kind'], top: number): CSSProperties {
    return kind === 'visual' || kind === 'app-card' ? { top } : { transform: `translateY(${top}px)` };
}
