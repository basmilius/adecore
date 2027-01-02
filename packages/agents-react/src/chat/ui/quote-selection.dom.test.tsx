import { afterEach, describe, expect, test } from 'bun:test';
import { selectedAnswerQuote } from './quote-selection';

const LIST = `
    <p>Three things are open:</p>
    <ol>
        <li><p>Which <code>port</code> do we use?</p></li>
        <li>Two parts:<ul><li>First part</li><li>Second part</li></ul></li>
        <li>What about <strong>tests</strong>?<button aria-hidden="true">Copy</button></li>
    </ol>
    <p>Tell me.</p>`;

afterEach(() => {
    document.getSelection()?.removeAllRanges();
    document.body.replaceChildren();
});

/* A thread with one answer, and the selection from the words `from` through the words `to`. */
function select(html: string, from: string, to: string) {
    const thread = document.createElement('div');
    thread.innerHTML = `<div data-find-item="reply"><div data-quote-answer>${html}</div></div><p>Beside the answer</p>`;
    document.body.append(thread);

    const at = (words: string): { node: Node; start: number } => {
        const walker = document.createTreeWalker(thread, NodeFilter.SHOW_TEXT);

        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
            const start = node.textContent!.indexOf(words);

            if (start >= 0) {
                return { node, start };
            }
        }

        throw new Error(`No text holds ${words}`);
    };

    const first = at(from);
    const last = at(to);
    const range = document.createRange();
    range.setStart(first.node, first.start);
    range.setEnd(last.node, last.start + to.length);

    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    return selectedAnswerQuote(selection, thread);
}

describe('the points of a selection', () => {
    test('are the items it touches, each whole, with a nested list in the point it belongs to', () => {
        const quote = select(LIST, 'do we use', 'First');
        expect(quote?.points).toEqual(['Which `port` do we use?', 'Two parts: First part, Second part']);
        expect(quote?.itemId).toBe('reply');
    });

    test('leave out the text around the list and what only a control says', () => {
        expect(select(LIST, 'Three', 'Tell me')?.points).toEqual(['Which `port` do we use?', 'Two parts: First part, Second part', 'What about tests?']);
    });

    test('are none in one item, its nested items included, or in plain text', () => {
        expect(select(LIST, 'Which', 'use?')?.points).toEqual([]);
        expect(select(LIST, 'First', 'Second part')?.points).toEqual([]);
        expect(select(LIST, 'Three', 'open')).toMatchObject({ text: 'Three things are open', points: [] });
    });

    test('are none when the selection runs out of the answer', () => {
        expect(select(LIST, 'Which', 'Beside')).toBeNull();
    });
});
