import type { CSSProperties } from 'react';
import { type TimelineRow } from '../../../host/timeline-row';
import { isBlock, startOf } from '../../logic/timeline';

/* Below this distance from the bottom a thread follows what the agent writes; above it the reader scrolled back on purpose. */
export const FOLLOW_THRESHOLD_PX = 40;

/*
 * What opens a turn: a person's message, or one another node sent before the work began. So does a note the
 * host said, where `hostSpeaks` says the host draws it as a message (`ChatHost.saidBy`).
 */
export function saidToChat(row: TimelineRow, hostSpeaks = false): boolean {
    return row.kind === 'user' || (row.kind === 'message' && row.opens === true) || (hostSpeaks && row.kind === 'note' && row.opens === true);
}

/* The messages to and from other nodes, which sit closer together so a run of them reads as one stretch. */
function isMessage(row: TimelineRow, hostSpeaks: boolean): boolean {
    return row.kind === 'message' || row.kind === 'sent' || (hostSpeaks && row.kind === 'note' && row.said === true);
}

/*
 * The space over a row, which is all the space between two rows: a card has no margin of its own, so two
 * never touch whatever they are. Only lines of work sit tight, since a line has its own height around its
 * words. `actionBars` says a message has its bar of actions under it, which already makes room for the
 * answer to a question, and for what a turn leaves under its closing answer.
 */
export function rowRhythm(row: TimelineRow, previous: TimelineRow | null, hostSpeaks = false, actionBars = true): string {
    // The line over a turn the agent opened has a margin under it.
    if (previous === null || previous.kind === 'turn-start') {
        return '';
    }

    const opens = saidToChat(row, hostSpeaks);
    const answers = saidToChat(previous, hostSpeaks);

    if (row.kind === 'user' || row.kind === 'turn-start' || startOf(row) !== undefined || (opens && !answers)) {
        return 'pt-(--chat-turn-gap)';
    }

    if (isMessage(row, hostSpeaks) && isMessage(previous, hostSpeaks) && opens === answers) {
        return 'pt-[calc(var(--chat-block-gap)/2)]';
    }

    if (previous.kind === 'user') {
        return actionBars ? '' : 'pt-(--chat-answer-gap)';
    }

    if (actionBars && previous.kind === 'assistant' && (row.kind === 'changed-files' || row.kind === 'forks')) {
        return '';
    }

    if (answers) {
        return 'pt-(--chat-answer-gap)';
    }

    const header = previous.kind === 'turn-fold' || previous.kind === 'working';
    // A note is a line, except where the host draws it as a message.
    const needsRoom = [row, previous].some((entry) => isBlock(entry) || isMessage(entry, hostSpeaks));

    return header || needsRoom ? 'pt-(--chat-block-gap)' : '';
}

// What follows the closing answer of a turn, or opens the next one.
const AFTER_REPLY = new Set<TimelineRow['kind']>(['changed-files', 'forks', 'turn-start', 'selection-switch']);

/* Whether a reply goes on after this row, so the actions of a text in it float instead of taking a line. */
export function replyGoesOn(row: TimelineRow, next: TimelineRow | null, hostSpeaks = false): boolean {
    return row.kind === 'assistant' && next !== null && !AFTER_REPLY.has(next.kind) && startOf(next) === undefined && !saidToChat(next, hostSpeaks);
}

/*
 * Whether a reply's header goes over this row, and the time it shows: the first row after the question
 * or the agent's own turn opener, whatever row that is, dated when that turn began. A thread that
 * starts halfway through a reply has no time to show.
 */
export function replyHeader(row: TimelineRow, previous: TimelineRow | null, hostSpeaks = false): { at: number | null } | null {
    if (saidToChat(row, hostSpeaks) || row.kind === 'turn-start' || startOf(row) !== undefined) {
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

    const start = startOf(previous);

    return start === undefined ? null : { at: start.turn.createdAt };
}

// A transform also shifts a descendant's sticky position after it was resolved against the scrollport.
export function rowPosition(kind: TimelineRow['kind'], top: number): CSSProperties {
    return kind === 'visual' || kind === 'app-card' ? { top } : { transform: `translateY(${top}px)` };
}
