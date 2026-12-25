import type { ChatItem } from '@adecore/agent-contracts';
import { renderTranscript } from './transcript.ts';

export interface BoundedTranscript {
    /** At most the budget, unless the budget is smaller than the lines that say what was left out. */
    readonly text: string;

    /** How many of the last turns are in the text, some of them possibly shortened. */
    readonly turns: number;

    /** Whether nothing was left out or shortened. */
    readonly all: boolean;

    /** What the text holds, to follow "What follows is", such as `its first request and the last 3 of its 40 turns`. */
    readonly extent: string;
}

// The person's words may take this part of the budget, so a pasted log never pushes out the work.
const REQUEST_SHARE = 0.25;
// The part of the room left that one long step may take, so it never pushes out what comes after it.
const STEP_SHARE = 0.5;
// Room for one line that says what was left out.
const MARKER_BYTES = 96;
// A turn or a step that would get less than this is left out rather than shortened to a few words.
const MIN_TURN_BYTES = 1024;
const SEPARATOR = '\n\n';

function byteLength(text: string): number {
    return Buffer.byteLength(text, 'utf8');
}

interface RenderedTurn {
    readonly items: readonly ChatItem[];
    readonly text: string;
}

/*
 * Every turn with something to read, oldest first. What the host wrote or told the agent stays out: an earlier
 * handoff is such a note, and it repeats the turns before it.
 */
function turnsOf(items: readonly ChatItem[]): RenderedTurn[] {
    const byTurn = new Map<string, ChatItem[]>();

    for (const item of items) {
        if (item.turnId === null || (item.kind === 'note' && item.said)) {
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

/*
 * One turn within `budget`: its request, what the person said during it and its last answer, and the newest of
 * its other steps in the room they leave.
 */
function shortenedTurn(turn: readonly ChatItem[], budget: number, requestBudget: number): string {
    const steps = turn.map((item) => ({ item, text: renderTranscript([item]) })).filter((step) => step.text !== '');
    const [request, ...steered] = steps.flatMap((step, index) => (step.item.kind === 'user' ? [index] : []));
    const answer = steps.findLastIndex((step) => step.item.kind === 'assistant');
    const kept = new Map<number, string>();
    let room = budget - MARKER_BYTES - SEPARATOR.length;

    const keep = (index: number, text: string): void => {
        kept.set(index, text);
        room -= byteLength(text) + SEPARATOR.length;
    };

    // A step kept out of order may have a gap behind it, which takes a line of its own.
    const keepApart = (index: number, text: string): void => {
        keep(index, text);
        room -= MARKER_BYTES + SEPARATOR.length;
    };

    if (request !== undefined) {
        let share = Math.min(requestBudget, Math.floor(room * STEP_SHARE));
        const text = shortened(steps[request].text, steered.length === 0 ? share : Math.floor(share * STEP_SHARE));
        keep(request, text);
        share -= byteLength(text);

        for (const index of steered.toReversed()) {
            const most = Math.floor(share * STEP_SHARE);

            if (byteLength(steps[index].text) > most && most < 2 * MARKER_BYTES) {
                continue;
            }

            const said = shortened(steps[index].text, most);
            keepApart(index, said);
            share -= byteLength(said) + MARKER_BYTES + 2 * SEPARATOR.length;
        }
    }

    if (answer !== -1) {
        keepApart(answer, shortened(steps[answer].text, Math.floor(room * STEP_SHARE)));
    }

    for (let i = steps.length - 1; i >= 0; i--) {
        if (kept.has(i)) {
            continue;
        }

        const { text } = steps[i];

        if (byteLength(text) + SEPARATOR.length <= room) {
            keep(i, text);

            continue;
        }

        if (room < MIN_TURN_BYTES) {
            break;
        }

        keep(i, shortened(text, Math.floor(room * STEP_SHARE)));
    }

    const texts: string[] = [];
    let left = 0;

    const sayLeft = (): void => {
        if (left > 0) {
            texts.push(`> ${left} ${left === 1 ? 'step' : 'steps'} of this turn left out here.`);
            left = 0;
        }
    };

    for (let i = 0; i < steps.length; i++) {
        const text = kept.get(i);

        if (text === undefined) {
            left++;

            continue;
        }

        sayLeft();
        texts.push(text);
    }

    sayLeft();

    return texts.join(SEPARATOR);
}

function lastTurns(kept: number, total: number, cut: number): string {
    if (kept === 1) {
        return `${total === 1 ? 'its only turn' : `the last of its ${total} turns`}${cut === 0 ? '' : ', shortened'}`;
    }

    return `${kept === total ? `its ${total} turns` : `the last ${kept} of its ${total} turns`}${cut === 0 ? '' : `, ${cut} of those shortened`}`;
}

/**
 * Renders the turns of a thread for an agent that takes the conversation over, within `budget` bytes. The
 * first request always goes along, then the last turns from the newest back. A turn that no longer fits is
 * shortened to what the person said in it, its newest steps and its answer, and the text says how much was left
 * out. Notes that hold what the host told the agent stay out.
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
    let cut = 0;

    for (let i = turns.length - 1; i >= 0; i--) {
        // The first request needs no place of its own once its turn is in.
        const room = budget - used - (i > first ? openingBytes : 0);
        const { items: steps, text } = turns[i];
        const whole = byteLength(text) + SEPARATOR.length <= room;

        if (!whole && kept.length > 0 && room < MIN_TURN_BYTES) {
            break;
        }

        const shown = whole ? text : shortenedTurn(steps, room - SEPARATOR.length, requestBudget);
        kept.unshift(shown);
        used += byteLength(shown) + SEPARATOR.length;
        cut += whole ? 0 : 1;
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
