import clsx from 'clsx';
import type { CSSProperties } from 'react';
import { type TimelineRow } from '../../../host/timeline-row';
import { isBlock } from '../../logic/timeline';

/* Below this distance from the bottom a thread follows what the agent writes; above it the reader scrolled back on purpose. */
export const FOLLOW_THRESHOLD_PX = 40;

/*
 * What opens a turn: a person's message, or one another node sent before the work began. So does a note the
 * host said, where `hostSpeaks` says the host draws it as a message (`ChatHost.saidBy`).
 */
export function saidToChat(row: TimelineRow, hostSpeaks = false): boolean {
    return row.kind === 'user' || (row.kind === 'message' && row.opens === true) || (hostSpeaks && row.kind === 'note' && row.opens === true);
}

/* The messages to and from other nodes, which sit as tight as work lines so a run of them reads as one stretch. */
function isMessage(row: TimelineRow, hostSpeaks: boolean): boolean {
    return row.kind === 'message' || row.kind === 'sent' || (hostSpeaks && row.kind === 'note' && row.said === true);
}

/*
 * A seam where tool lines meet prose gets the block gap, and so does the row under a turn's header, a
 * visual, an app's card or the card of a run, which have no margin of their own, and each end of a run
 * of messages. A question and the answer after it never take a seam. The bar of actions under a person's
 * message already makes room for the answer.
 */
export function rowRhythm(row: TimelineRow, previous: TimelineRow | null, hostSpeaks = false): string {
    const question = saidToChat(row, hostSpeaks);

    const bare =
        previous?.kind === 'visual' ||
        previous?.kind === 'app-card' ||
        previous?.kind === 'work-card' ||
        previous?.kind === 'turn-fold' ||
        previous?.kind === 'working';

    const seam =
        !question &&
        previous !== null &&
        !saidToChat(previous, hostSpeaks) &&
        (isBlock(row) !== isBlock(previous) ||
            bare ||
            (row.kind === 'assistant' && previous.kind === 'assistant') ||
            isMessage(row, hostSpeaks) !== isMessage(previous, hostSpeaks));

    return clsx(question && row.kind !== 'user' && 'pb-(--chat-answer-gap)', seam && 'pt-(--chat-block-gap)');
}

// What follows the closing answer of a turn, or opens the next one.
const AFTER_REPLY = new Set<TimelineRow['kind']>(['changed-files', 'forks', 'turn-start', 'selection-switch']);

/* Whether a reply goes on after this row, so the actions of a text in it float instead of taking a line. */
export function replyGoesOn(row: TimelineRow, next: TimelineRow | null, hostSpeaks = false): boolean {
    return row.kind === 'assistant' && next !== null && !AFTER_REPLY.has(next.kind) && !saidToChat(next, hostSpeaks);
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
