import { createContext } from 'react';
import { quoteOf } from '../quote';

/* The text of an answer (`rows/MessageRows.tsx`), the only part of a thread a selection quotes from. */
const ANSWER = '[data-quote-answer]';

// What runs on in a line; anything else stands apart from the words around it.
const INLINE = new Set(['A', 'B', 'BUTTON', 'DEL', 'EM', 'I', 'KBD', 'MARK', 'S', 'SPAN', 'STRONG', 'SUB', 'SUP']);

/* Takes one quote, or the points to reply to one by one. `itemId` is the reply they came from, when the selection sits in a row that names one. */
export type QuoteTaker = (quotes: readonly string[], itemId: string | null) => void;

/* Registers the composer below a thread as the one its quote button hands quotes to, until the returned call. */
export const QuoteTakerContext = createContext<((take: QuoteTaker) => () => void) | null>(null);

function answerAt(node: Node): Element | null {
    return (node instanceof Element ? node : node.parentElement)?.closest(ANSWER) ?? null;
}

/* The part of a text node that the range selects, empty for a node outside it. */
function selectedText(range: Range, node: Node): string {
    if (!range.intersectsNode(node)) {
        return '';
    }

    const text = node.textContent ?? '';
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : text.length;

    return text.slice(start, end);
}

/* Whether the range selects text under `root` that a person can see and `counts` takes. */
function selectsText(range: Range, root: Node, counts: (node: Node) => boolean = () => true): boolean {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (
            counts(node) &&
            selectedText(range, node).trim() !== '' &&
            node.parentElement !== null &&
            getComputedStyle(node.parentElement).userSelect !== 'none'
        ) {
            return true;
        }
    }

    return false;
}

/* The words of a list item on one line, with those of a list in it. Code keeps its backticks. */
function pointText(item: Element): string {
    let text = '';

    const read = (node: Node): void => {
        if (!(node instanceof Element)) {
            text += node.nodeType === Node.TEXT_NODE ? node.textContent : '';

            return;
        }

        if (node.getAttribute('aria-hidden') === 'true' || getComputedStyle(node).userSelect === 'none') {
            return;
        }

        if (node.tagName === 'CODE') {
            text += `\`${node.textContent}\``;

            return;
        }

        if (node.tagName === 'LI' && text.trim() !== '') {
            text = `${text.trimEnd()}${/[.,:;!?]$/.test(text.trimEnd()) ? ' ' : ', '}`;
        }

        const apart = !INLINE.has(node.tagName);
        text += apart ? ' ' : '';
        node.childNodes.forEach(read);
        text += apart ? ' ' : '';
    };

    item.childNodes.forEach(read);

    return text.replace(/\s+/g, ' ').trim();
}

/* The items of the answer's lists that the range touches, each whole and with the lists inside it. */
function selectedPoints(range: Range, answer: Element): string[] {
    return [...answer.querySelectorAll('li')]
        .filter((item) => !answer.contains(item.parentElement?.closest('li') ?? null) && selectsText(range, item))
        .map(pointText)
        .filter((text) => text !== '');
}

export interface AnswerSelection {
    text: string;
    /* The list items it touches, when there are at least two to reply to one by one; empty otherwise. */
    points: readonly string[];
    itemId: string | null;
}

/* The quote the selection makes, when it lies in one answer of this thread, and the reply it was taken from. */
export function selectedAnswerQuote(selection: Selection | null, thread: HTMLElement | null): AnswerSelection | null {
    if (thread === null || selection === null || selection.isCollapsed || selection.rangeCount === 0) {
        return null;
    }

    const range = selection.getRangeAt(0);
    const answer = answerAt(range.startContainer) ?? answerAt(range.endContainer);

    if (answer === null || !thread.contains(answer)) {
        return null;
    }

    const inside = answer.contains(range.startContainer) && answer.contains(range.endContainer);

    // A triple-click on a paragraph ends at the start of the next row, past a heading only a screen reader reads, and
    // still means the paragraph alone.
    if (!inside && selectsText(range, range.commonAncestorContainer, (node) => !answer.contains(node))) {
        return null;
    }

    const text = quoteOf(selection.toString());

    if (text === null) {
        return null;
    }

    const points = selectedPoints(range, answer);

    return { text, points: points.length < 2 ? [] : points, itemId: answer.closest('[data-find-item]')?.getAttribute('data-find-item') ?? null };
}
