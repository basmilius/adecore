import { useEffect, useRef, useState } from 'react';
import { useChats, type ChatsById } from '../../state/chats';
import { createMarkdownBlockSplitter, type MarkdownBlock } from './markdown-blocks';

/* How long a word takes to fade in. `.chat-fade` in styles.css carries the same number. */
const REVEAL_FADE_MS = 300;

/* The time constant of the catch-up: after this long about two thirds of what was behind is on screen. */
export const REVEAL_TAU_MS = 250;

// Without a floor the last few characters of a gap crawl, since the exponential step shrinks with the gap.
export const REVEAL_MIN_CPS = 40;

// Once the item is done nothing more arrives to wait for, so the tail is closed faster.
const REVEAL_FINISH_MIN_CPS = 120;

// A tab that comes back hands one frame the whole time it was away; it would show everything at once.
export const REVEAL_MAX_FRAME_MS = 100;

// A word this long (a URL, a line of CJK) would otherwise hold everything behind it until it ends.
export const REVEAL_MAX_HELD_WORD = 32;

// The span mounts a commit after the frame that grew the text, so its fade ends a little later than that frame plus the duration.
const FADE_SETTLE_MS = REVEAL_FADE_MS + 50;

function isSpace(text: string, index: number): boolean {
    return index >= 0 && index < text.length && /\s/.test(text[index]);
}

/*
 * Where the reveal stands `elapsedMs` after it stood at `position`, with `target` characters
 * received. The exponential part composes over frames, so the pace does not depend on the refresh
 * rate of the screen.
 */
export function advanceReveal(position: number, target: number, elapsedMs: number, finished: boolean): number {
    if (position >= target) {
        return target;
    }

    const elapsed = Math.min(Math.max(elapsedMs, 0), REVEAL_MAX_FRAME_MS);
    const eased = (target - position) * (1 - Math.exp(-elapsed / REVEAL_TAU_MS));
    const floor = ((finished ? REVEAL_FINISH_MIN_CPS : REVEAL_MIN_CPS) * elapsed) / 1000;

    return Math.min(target, position + Math.max(eased, floor));
}

/*
 * How much of `text` to draw for a reveal at `position`: back to the last word boundary, because a
 * span that starts with half a word shows the rest of its letters at whatever opacity it already
 * reached. The last word of a text that is still arriving may still grow, so it waits for the
 * whitespace after it.
 */
export function revealBoundary(text: string, position: number, complete: boolean): number {
    const end = Math.min(text.length, Math.max(0, Math.floor(position)));

    if (end === text.length && complete) {
        return end;
    }

    let cut = end;

    while (cut > 0 && !isSpace(text, cut) && !isSpace(text, cut - 1)) {
        cut -= 1;
    }

    if (end - cut <= REVEAL_MAX_HELD_WORD) {
        return cut;
    }

    // Half of a surrogate pair renders as a replacement box.
    const last = text.charCodeAt(end - 1);

    return last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}

interface RevealedText {
    text: string;
    /* True until the reveal caught up with a finished text and its last fade is over; spans are needed until then. */
    active: boolean;
}

function liveTextOf(chatKey: string | undefined, itemId: string | undefined, fallback: string): string {
    if (chatKey === undefined || itemId === undefined) {
        return fallback;
    }

    const item = useChats.getState().byKey[chatKey]?.items[itemId];

    return item?.kind === 'assistant' || item?.kind === 'thinking' ? item.text : fallback;
}

/*
 * The part of a streaming text that is on screen, catching up with what arrived over time. It starts
 * at whatever was there on mount, so reopening a thread mid-reply does not replay it, and a text that
 * was already done on mount is shown whole at once. When `chatKey` and `itemId` are given, live text
 * arrives through a store subscription into a ref so the row renders only when the revealed boundary moves.
 */
export function useRevealedText(text: string, streaming: boolean, chatKey?: string, itemId?: string): RevealedText {
    const [active, setActive] = useState(streaming);

    const [initial] = useState(() => {
        if (!streaming) {
            return { raw: text, shown: text.length, displayed: text };
        }

        const raw = liveTextOf(chatKey, itemId, text);
        const shown = revealBoundary(raw, raw.length, false);

        return { raw, shown, displayed: raw.slice(0, shown) };
    });

    const [displayed, setDisplayed] = useState(initial.displayed);
    const latest = useRef({ text: initial.raw, streaming });
    const position = useRef(initial.raw.length);
    const shownRef = useRef(initial.shown);
    const activeRef = useRef(active);

    useEffect(() => {
        latest.current = { text: liveTextOf(chatKey, itemId, text), streaming };
    }, [text, streaming, chatKey, itemId]);

    // Turning streaming on for a text that stood still (the setting flipped mid-reply) starts from what is there.
    useEffect(() => {
        if (!streaming || activeRef.current) {
            return;
        }

        const raw = liveTextOf(chatKey, itemId, latest.current.text);
        latest.current = { text: raw, streaming: true };
        position.current = raw.length;
        shownRef.current = revealBoundary(raw, position.current, false);
        activeRef.current = true;
        setDisplayed(raw.slice(0, shownRef.current));
        setActive(true);
    }, [streaming, chatKey, itemId]);

    useEffect(() => {
        if (!active) {
            return;
        }

        const syncFromStore = (state: { byKey: ChatsById }) => {
            if (chatKey === undefined || itemId === undefined) {
                return;
            }

            const item = state.byKey[chatKey]?.items[itemId];

            if (item?.kind === 'assistant' || item?.kind === 'thinking') {
                latest.current.text = item.text;
            }
        };

        syncFromStore(useChats.getState());
        const unsubscribe = chatKey !== undefined && itemId !== undefined ? useChats.subscribe(syncFromStore) : undefined;
        let frame = 0;
        let previous: number | null = null;
        let grewAt = -Infinity;

        const tick = (now: number) => {
            const elapsed = previous === null ? 0 : now - previous;
            previous = now;
            const current = latest.current;
            const finished = !current.streaming;
            position.current = advanceReveal(position.current, current.text.length, elapsed, finished);
            const length = revealBoundary(current.text, position.current, finished);

            if (length !== shownRef.current) {
                shownRef.current = length;
                grewAt = now;
                setDisplayed(current.text.slice(0, length));
            }

            if (finished && length >= current.text.length && now - grewAt >= FADE_SETTLE_MS) {
                activeRef.current = false;
                setActive(false);

                return;
            }

            frame = requestAnimationFrame(tick);
        };

        frame = requestAnimationFrame(tick);

        return () => {
            unsubscribe?.();
            cancelAnimationFrame(frame);
        };
    }, [active, chatKey, itemId]);

    if (!active) {
        return { text, active: false };
    }

    return { text: displayed, active: true };
}

const BLANK_LINE = /^[ \t]*$/;
const HEADING_LINE = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const BOLD_TITLE_LINE = /^ {0,3}\*\*(?:[^*]|\*(?!\*))+\*\*:?[ \t]*$/;

function settledPrefixEnd(text: string, limit: number): number {
    let cut = limit;
    let lineEnd = limit;

    while (lineEnd >= 0) {
        const prevNewline = lineEnd === 0 ? -1 : text.lastIndexOf('\n', lineEnd - 1);
        const lineStart = prevNewline + 1;
        const line = text.slice(lineStart, lineEnd);

        if (!BLANK_LINE.test(line)) {
            let title = HEADING_LINE.test(line);

            if (!title && BOLD_TITLE_LINE.test(line)) {
                if (lineStart === 0) {
                    title = true;
                } else {
                    const aboveEnd = lineStart - 1;
                    const aboveNewline = aboveEnd === 0 ? -1 : text.lastIndexOf('\n', aboveEnd - 1);
                    title = BLANK_LINE.test(text.slice(aboveNewline + 1, aboveEnd));
                }
            }

            if (!title) {
                break;
            }

            cut = lineStart;
        }

        if (prevNewline === -1) {
            break;
        }

        lineEnd = prevNewline;
    }

    return cut;
}

/* Stateful `settledBlocksText` backed by an incremental block splitter so each streaming delta scans only the tail. */
export function createSettledBlocksReader(): (text: string) => string {
    let split: ((text: string) => readonly MarkdownBlock[]) | null = null;

    return (text) => {
        split ??= createMarkdownBlockSplitter();
        const blocks = split(text);

        if (blocks.length <= 1) {
            return '';
        }

        const limit = text.length - blocks[blocks.length - 1]!.text.length;
        const cut = settledPrefixEnd(text, limit);

        return cut === 0 ? '' : text.slice(0, cut);
    };
}
