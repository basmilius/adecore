import type { ChatItem } from '@adecore/agent-contracts';
import { renderTranscript } from './transcript.ts';

export interface BoundedTranscript {
    /** At most the budget, unless the budget is smaller than the lines that say what was left out. */
    readonly text: string;

    /** How many of the last turns are in the text, the oldest of them possibly shortened. */
    readonly turns: number;

    /** Whether nothing was left out or shortened. */
    readonly all: boolean;

    /** What the text holds, to follow "What follows is", such as `its first request and the last 3 of its 40 turns`. */
    readonly extent: string;
}

// The person's words may take this part of the budget, so a pasted log never pushes out the work.
const REQUEST_SHARE = 0.25;
// The part of what is left that a turn's closing answer may take.
const ANSWER_SHARE = 0.5;
// Room for one line that says what was left out.
const MARKER_BYTES = 96;
// A turn that would get less than this is left out rather than shortened to a few words.
const MIN_TURN_BYTES = 1024;
const SEPARATOR = '\n\n';

function byteLength(text: string): number {
    return Buffer.byteLength(text, 'utf8');
}

interface RenderedTurn {
    readonly items: readonly ChatItem[];
    readonly text: string;
}

/* Every turn with something to read, oldest first. What belongs to no turn was written by the host and stays out. */
function turnsOf(items: readonly ChatItem[]): RenderedTurn[] {
    const byTurn = new Map<string, ChatItem[]>();

    for (const item of items) {
        if (item.turnId === null) {
            continue;
        }

        const turn = byTurn.get(item.turnId);

        if (turn === undefined) {
            byTurn.set(item.turnId, [item]);
        } else {
            turn.push(item);
        }
    }

    return [...byTurn.values()].map((turn) => ({ items: turn, text: renderTranscript(turn) })).filter((turn) => turn.text !== '');
}

/* Keeps the start and the end, since a request may name what it wants before or after what was pasted into it. */
function shortened(text: string, budget: number): string {
    const bytes = Buffer.from(text, 'utf8');

    if (bytes.length <= budget) {
        return text;
    }

    const room = Math.max(0, budget - MARKER_BYTES);
    let head = Math.ceil(room / 2);
    let tail = bytes.length - Math.floor(room / 2);

    // Both cuts move off the continuation bytes of a character.
    while (head > 0 && (bytes[head] & 0xc0) === 0x80) {
        head--;
    }

    while (tail < bytes.length && (bytes[tail] & 0xc0) === 0x80) {
        tail++;
    }

    const marker = `[${tail - head} bytes left out here]`;

    return [bytes.toString('utf8', 0, head), marker, bytes.toString('utf8', tail)].filter((part) => part !== '').join(SEPARATOR);
}

/* One turn within `budget`: its request and its last answer, and the newest of its other steps in the room they leave. */
function shortenedTurn(turn: readonly ChatItem[], budget: number, requestBudget: number): string {
    const steps = turn.map((item) => ({ item, text: renderTranscript([item]) })).filter((step) => step.text !== '');
    const request = steps.findIndex((step) => step.item.kind === 'user');
    const answer = steps.findLastIndex((step) => step.item.kind === 'assistant');
    const kept = new Map<number, string>();
    let room = budget - MARKER_BYTES - SEPARATOR.length;

    const keep = (index: number, text: string): void => {
        kept.set(index, text);
        room -= byteLength(text) + SEPARATOR.length;
    };

    if (request !== -1) {
        keep(request, shortened(steps[request].text, Math.min(requestBudget, room)));
    }

    if (answer !== -1) {
        keep(answer, shortened(steps[answer].text, Math.floor(room * ANSWER_SHARE)));
    }

    for (let i = steps.length - 1; i >= 0; i--) {
        if (kept.has(i)) {
            continue;
        }

        const text = steps[i].text;

        if (byteLength(text) + SEPARATOR.length > room) {
            break;
        }

        keep(i, text);
    }

    const left = steps.length - kept.size;
    const texts = [...kept].toSorted(([one], [other]) => one - other).map(([, text]) => text);

    if (left > 0) {
        texts.splice(kept.has(request) ? 1 : 0, 0, `> ${left} earlier ${left === 1 ? 'step' : 'steps'} of this turn left out here.`);
    }

    return texts.join(SEPARATOR);
}

function lastTurns(kept: number, total: number, cut: boolean): string {
    if (kept === 1) {
        return `${total === 1 ? 'its only turn' : `the last of its ${total} turns`}${cut ? ', shortened' : ''}`;
    }

    return `${kept === total ? `its ${total} turns` : `the last ${kept} of its ${total} turns`}${cut ? ', the oldest of those shortened' : ''}`;
}

/**
 * Renders the turns of a thread for an agent that takes the conversation over, within `budget` bytes. The
 * first request always goes along, then the last turns from the newest back. The turn that no longer fits is
 * shortened to its request, its newest steps and its answer, and the text says how much was left out.
 */
export function boundedTranscript(items: readonly ChatItem[], budget: number): BoundedTranscript {
    const turns = turnsOf(items);
    const complete = turns.map((turn) => turn.text).join(SEPARATOR);

    if (byteLength(complete) <= budget) {
        return { text: complete, turns: turns.length, all: true, extent: 'all of it' };
    }

    const requestBudget = Math.floor(budget * REQUEST_SHARE);
    const first = turns.findIndex((turn) => turn.items.some((item) => item.kind === 'user'));
    const request = turns[first]?.items.find((item) => item.kind === 'user');
    const opening = request === undefined ? '' : shortened(renderTranscript([request]), requestBudget);
    const openingBytes = byteLength(opening) + SEPARATOR.length;
    const kept: string[] = [];
    let used = MARKER_BYTES + SEPARATOR.length;
    let cut = false;

    for (let i = turns.length - 1; i >= 0; i--) {
        // The first request needs no place of its own once its turn is in.
        const room = budget - used - (i > first ? openingBytes : 0);
        const { items: steps, text } = turns[i];

        if (byteLength(text) + SEPARATOR.length <= room) {
            kept.unshift(text);
            used += byteLength(text) + SEPARATOR.length;

            continue;
        }

        if (kept.length === 0 || room >= MIN_TURN_BYTES) {
            kept.unshift(shortenedTurn(steps, room - SEPARATOR.length, requestBudget));
            cut = true;
        }

        break;
    }

    const oldest = turns.length - kept.length;
    const extent = lastTurns(kept.length, turns.length, cut);

    if (first === -1 || oldest <= first) {
        return { text: kept.join(SEPARATOR), turns: kept.length, all: false, extent };
    }

    const between = oldest - first - 1;
    const rest = between === 0 ? '' : ` and the ${between === 1 ? 'turn' : `${between} turns`} after it`;

    return {
        text: [opening, `> The rest of that turn${rest} left out here.`, ...kept].join(SEPARATOR),
        turns: kept.length,
        all: false,
        extent: `its first request and ${extent}`
    };
}
