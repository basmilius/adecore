import type { ChatItem } from '@adecore/agent-contracts';
import type { BackendEvent } from '../backends/backend.ts';
import { CODEX_REJECTED_HISTORY } from '../backends/codex-protocol.ts';
import { boundedTranscript } from '../context/bounded-transcript.ts';
import { fenced } from './projector.ts';

/*
 * Why a CLI can no longer go on in its conversation: Claude Code's transcript is gone on a resume, or
 * the API refuses the encrypted history of a Codex thread on every turn.
 */
export type LostConversation = 'transcript-gone' | 'history-rejected';

// What Claude Code answers a `--resume` whose transcript is gone, in its error result and on stderr.
const CONVERSATION_NOT_FOUND = 'No conversation found with session ID:';

// The thread as text costs the first prompt of the new session.
const HANDOFF_BYTES = 24 * 1024;

// What a turn holds once the agent took its message and went to work.
const WORK: ReadonlySet<ChatItem['kind']> = new Set(['assistant', 'thinking', 'tool', 'subagent']);

const LOST_CONVERSATION_NOTE =
    'Claude Code could not resume this conversation: its transcript is gone. Send your message again to continue in a new session, which reads this thread as text first.';

const SENT_TO_NEW_SESSION_NOTE =
    'Claude Code could not resume this conversation: its transcript is gone. Your message continued in a new session, which read this thread as text first.';

const REJECTED_HISTORY_NOTE =
    "Codex could not verify this conversation's encrypted history. Send your message again to continue in a new session, which reads this thread as text first.";

const REJECTED_HISTORY_SENT_NOTE =
    "Codex could not verify this conversation's encrypted history. Your message continued in a new session, which read this thread as text first.";

/* Why a send waits while the chat owes a new session but background work still runs in the old one, which a new session would leave behind. */
export const LOST_CONVERSATION_WAIT =
    'Your message is queued until the background work of the old session ends, since the new session would leave it behind. Stop that work to continue now.';

/*
 * The note a person reads under the send that found the conversation lost. Claude Code's own words fold
 * open below it; Codex passes on the API's error body, which may hold the request's headers, so none go.
 */
export function lostConversationNote(cause: LostConversation, said: string): string {
    return cause === 'history-rejected' ? REJECTED_HISTORY_NOTE : `${LOST_CONVERSATION_NOTE}\n\n${fenced(said.trim())}`;
}

/* The note under a send that found the transcript gone and went on in a new session; Claude Code's own words fold open below it. */
export function sentToNewSessionNote(said: string): string {
    return `${SENT_TO_NEW_SESSION_NOTE}\n\n${fenced(said.trim())}`;
}

/* The note under a Codex send whose history was refused and that went on in a new session; the API's error body stays out, as above. */
export function rejectedHistoryNote(): string {
    return REJECTED_HISTORY_SENT_NOTE;
}

/*
 * Whether a backend event says the conversation is lost: Claude Code refusing a resume, as an error result or
 * as an exit that wrote only stderr, or a Codex turn failing on its history.
 */
export function namesLostConversation(event: BackendEvent): LostConversation | null {
    if (event.type === 'turn.done' && event.state === 'error') {
        if (event.code === CODEX_REJECTED_HISTORY) {
            return 'history-rejected';
        }

        return event.error?.includes(CONVERSATION_NOT_FOUND) === true ? 'transcript-gone' : null;
    }

    return event.type === 'exit' && event.stderr?.includes(CONVERSATION_NOT_FOUND) === true ? 'transcript-gone' : null;
}

/*
 * What a new session hears in front of its first prompt after the old one was lost: the thread as text, cut to
 * a budget. `failedTurnId` is the send that found the conversation gone. The CLI gets that message again, so its
 * turn stays out, unless an agent had worked in it already, as in a turn taken up after a restart.
 */
export function lostConversationHandoff(items: readonly ChatItem[], failedTurnId: string | null): string | null {
    const begun = items.some((item) => item.turnId === failedTurnId && WORK.has(item.kind));
    const heard = begun ? items : items.filter((item) => item.turnId !== failedTurnId);
    const { text, extent } = boundedTranscript(heard, HANDOFF_BYTES);

    if (text === '') {
        return null;
    }

    return [
        'This chat went on in an earlier session whose conversation could not be resumed, so you start fresh in it.',
        `What follows is ${extent}, as text. The tool lines are what ran then, so check the files before you assume.`,
        '---',
        text,
        '---',
        "Continue from here. The person's next message follows."
    ].join('\n');
}
