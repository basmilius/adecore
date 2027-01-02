import { invertedEffects, isolateHistory } from '@codemirror/commands';
import {
    EditorSelection,
    EditorState,
    StateEffect,
    StateField,
    Transaction,
    type ChangeDesc,
    type Extension,
    type Range,
    type SelectionRange,
    type Text,
    type TransactionSpec
} from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { movedQuotes, pointsPlace, questionWords, validDraftQuotes, type DraftBody, type DraftQuote } from '../../quote';
import { externalChange } from './external-change';

const NONE: readonly DraftQuote[] = [];

/* The quotes of a draft as it is set from outside the editor, over the text the transaction leaves. */
export const setQuotes = StateEffect.define<readonly DraftQuote[]>();

/* Points a person adds, over the text the transaction leaves. A name in a paste may still get a number, which moves them. */
const addQuotes = StateEffect.define<readonly DraftQuote[]>({
    map: (quotes, changes) =>
        quotes.map((quote) => ({
            ...quote,
            from: changes.mapPos(quote.from, 1),
            to: changes.mapPos(quote.to, -1),
            answer: { from: changes.mapPos(quote.answer.from, -1), to: changes.mapPos(quote.answer.to, 1) }
        }))
});

/* Ends the answer around a place there, so what follows is text of its own. */
const endAnswer = StateEffect.define<number>();

/* What the history puts back: the quotes of the text an undo leaves, each with its words, since that text may have moved on. */
const restoreQuotes = StateEffect.define<ReadonlyArray<{ quote: DraftQuote; words: string }>>();

export function sameQuote(first: DraftQuote, second: DraftQuote): boolean {
    return (
        first.from === second.from &&
        first.to === second.to &&
        first.answer.from === second.answer.from &&
        first.answer.to === second.answer.to &&
        first.source?.itemId === second.source?.itemId
    );
}

export function sameQuoteList(first: readonly DraftQuote[], second: readonly DraftQuote[]): boolean {
    return first.length === second.length && first.every((quote, index) => sameQuote(quote, second[index]!));
}

/*
 * The quotes once the text changed. A question is whole or gone. Its answer starts on the line under it
 * and ends where a line ends, so text joined to that line belongs to it. When a change takes out
 * everything between two answers, what is left of the second goes on in the first.
 */
function mapQuotes(quotes: readonly DraftQuote[], changes: ChangeDesc, before: Text, doc: Text): readonly DraftQuote[] {
    const mapped: DraftQuote[] = [];
    let previous: DraftQuote | null = null;

    for (const quote of quotes) {
        const from = changes.mapPos(quote.from, 1);
        const to = changes.mapPos(quote.to, -1);
        const end = changes.mapPos(quote.answer.to, 1);

        const stands =
            to > from &&
            doc.sliceString(from, to) === before.sliceString(quote.from, quote.to) &&
            doc.lineAt(from).from === from &&
            doc.sliceString(to, to + 1) === '\n';

        const last = mapped.at(-1);

        if (stands) {
            const answer = { from: to + 1, to: doc.lineAt(Math.max(end, to + 1)).to };
            const unchanged = from === quote.from && answer.from === quote.answer.from && answer.to === quote.answer.to;
            mapped.push(unchanged ? quote : { ...quote, from, to, answer });
        } else if (last !== undefined && previous !== null && changes.mapPos(previous.answer.to, -1) === changes.mapPos(quote.to, -1)) {
            mapped[mapped.length - 1] = { ...last, answer: { ...last.answer, to: Math.max(last.answer.to, doc.lineAt(end).to) } };
        }

        previous = quote;
    }

    return sameQuoteList(mapped, quotes) ? quotes : apart(mapped);
}

/* An answer never reaches into the question after it. */
function apart(quotes: readonly DraftQuote[]): DraftQuote[] {
    return quotes.map((quote, index) => {
        const next = quotes[index + 1];

        return next !== undefined && quote.answer.to >= next.from ? { ...quote, answer: { ...quote.answer, to: next.from - 1 } } : quote;
    });
}

/* The quotes a transaction leaves, from the ones it started on. Pure, so the filter and the history can ask before the editor does. */
function nextQuotes(value: readonly DraftQuote[], tr: Transaction): readonly DraftQuote[] {
    let quotes = tr.docChanged ? mapQuotes(value, tr.changes, tr.startState.doc, tr.newDoc) : value;

    for (const effect of tr.effects) {
        if (effect.is(setQuotes)) {
            quotes = validDraftQuotes(tr.newDoc.toString(), effect.value);
            quotes = sameQuoteList(quotes, effect.value) ? effect.value : quotes;
        } else if (effect.is(restoreQuotes)) {
            const standing = effect.value.filter(({ quote, words }) => tr.newDoc.sliceString(quote.from, quote.to) === words).map(({ quote }) => quote);
            quotes = validDraftQuotes(tr.newDoc.toString(), standing);
        } else if (effect.is(addQuotes)) {
            quotes = apart([...quotes, ...effect.value].sort((first, second) => first.from - second.from));
        } else if (effect.is(endAnswer)) {
            const end = effect.value;

            quotes = quotes.map((quote) => (quote.answer.from <= end && end < quote.answer.to ? { ...quote, answer: { ...quote.answer, to: end } } : quote));
        }
    }

    return quotes !== value && sameQuoteList(quotes, value) ? value : quotes;
}

const quoteField = StateField.define<readonly DraftQuote[]>({
    create: () => NONE,
    update: nextQuotes
});

export function quotesOf(state: EditorState): readonly DraftQuote[] {
    return state.field(quoteField, false) ?? NONE;
}

/* The point a place stands in, its question and its answer with the end of its last line. */
export function pointAt(state: EditorState, place: number): DraftQuote | undefined {
    return quotesOf(state).find((quote) => quote.from <= place && place <= quote.answer.to);
}

/* Whether the way back through the text alone would leave other quotes than the transaction started on. */
function needsRestore(tr: Transaction): boolean {
    const start = tr.startState.field(quoteField);
    const end = nextQuotes(start, tr);
    const back = tr.docChanged ? mapQuotes(end, tr.changes.invert(tr.startState.doc).desc, tr.newDoc, tr.startState.doc) : end;

    return !sameQuoteList(back, start);
}

const undoable = invertedEffects.of((tr) =>
    needsRestore(tr) ? [restoreQuotes.of(quotesOf(tr.startState).map((quote) => ({ quote, words: tr.startState.sliceDoc(quote.from, quote.to) })))] : []
);

/* A step that makes or unmakes a point stands alone in the history, since its places are counted over the text of that step. */
const ownStep = EditorState.transactionExtender.of((tr) => {
    if (tr.annotation(Transaction.addToHistory) === false || (!tr.docChanged && tr.effects.length === 0)) {
        return null;
    }

    return needsRestore(tr) ? { annotations: isolateHistory.of('full') } : null;
});

/* A caret has no place in a question: a click goes to the end of its answer, a step up to the line above it and any other to its answer. */
function caretOutside(quotes: readonly DraftQuote[], range: SelectionRange, previous: number, pointer: boolean): SelectionRange {
    const inside = (place: number): DraftQuote | undefined => quotes.find((quote) => quote.from <= place && place <= quote.to);

    if (range.empty) {
        const quote = inside(range.head);

        if (quote === undefined) {
            return range;
        }

        const above = previous > quote.to && quote.from > 0;

        return EditorSelection.cursor(pointer ? quote.answer.to : above ? quote.from - 1 : quote.answer.from);
    }

    const start = inside(range.from);
    const end = quotes.find((quote) => quote.from < range.to && range.to <= quote.to);

    if ((start === undefined || start.from === range.from) && end === undefined) {
        return range;
    }

    const from = start?.from ?? range.from;
    const to = end?.answer.from ?? range.to;

    return range.anchor <= range.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
}

/* Keeps every question whole and on lines of its own, whatever a key, a paste, a drop or an input method asks for. */
const lockedQuestions = EditorState.transactionFilter.of((tr) => {
    const start = quotesOf(tr.startState);

    if ((tr.selection === undefined && !tr.docChanged) || tr.annotation(externalChange) === true || tr.isUserEvent('undo') || tr.isUserEvent('redo')) {
        return tr;
    }

    if (start.length === 0 && !tr.effects.some((effect) => effect.is(addQuotes))) {
        return tr;
    }

    const repairs: Array<{ from: number; insert: string }> = [];
    let refused = false;

    if (tr.docChanged) {
        tr.changes.iterChangedRanges((from, to) => {
            refused ||= start.some((quote) => from < quote.to && to > quote.from && !(from <= quote.from && to >= quote.to));
        }, true);

        for (const quote of start) {
            const from = tr.changes.mapPos(quote.from, 1);
            const to = tr.changes.mapPos(quote.to, -1);

            if (to <= from) {
                continue;
            }

            if (from > 0 && tr.newDoc.sliceString(from - 1, from) !== '\n') {
                repairs.push({ from, insert: '\n' });
            }

            if (tr.newDoc.sliceString(to, to + 1) !== '\n') {
                repairs.push({ from: to, insert: '\n' });
            }
        }
    }

    if (refused) {
        return [];
    }

    if (repairs.length > 0) {
        return [tr, { changes: repairs, sequential: true }];
    }

    const quotes = nextQuotes(start, tr);
    const previous = tr.docChanged ? -1 : tr.startState.selection.main.head;
    const ranges = tr.newSelection.ranges.map((range) => caretOutside(quotes, range, previous, tr.isUserEvent('select.pointer')));

    return ranges.every((range, index) => range === tr.newSelection.ranges[index])
        ? tr
        : [tr, { selection: EditorSelection.create(ranges, tr.newSelection.mainIndex), sequential: true }];
});

/* The words of a question as they read, with its code in the look code has everywhere. */
class QuestionWidget extends WidgetType {
    readonly words: string;

    constructor(words: string) {
        super();
        this.words = words;
    }

    override eq(other: QuestionWidget): boolean {
        return other.words === this.words;
    }

    toDOM(): HTMLElement {
        const question = document.createElement('span');
        question.className = 'cm-quote-text';

        for (const { text, code } of questionWords(this.words)) {
            const part = document.createElement('span');
            part.className = code ? 'cm-md-code' : '';
            part.textContent = text;
            question.append(part);
        }

        return question;
    }

    // A press on a question is one in the text: the selection it makes ends up in the answer.
    override ignoreEvent(): boolean {
        return false;
    }
}

const answerLine = Decoration.line({ class: 'cm-answer' });
const firstAnswerLine = Decoration.line({ class: 'cm-answer cm-answer-first' });
const gapLine = Decoration.line({ class: 'cm-quote-gap' });
const questionLine = Decoration.line({ class: 'cm-quote' });
const selectedLine = Decoration.line({ class: 'cm-quote cm-quote-selected' });

interface QuoteLook {
    lines: DecorationSet;
    /* Each question with the line ends around it, which the caret and a delete take whole. */
    atoms: DecorationSet;
}

function quoteLook(state: EditorState): QuoteLook {
    const lines: Array<Range<Decoration>> = [];
    const atoms: Array<Range<Decoration>> = [];
    const { from: start, to: end } = state.selection.main;

    for (const quote of quotesOf(state)) {
        const atom = Decoration.replace({ widget: new QuestionWidget(state.sliceDoc(quote.from, quote.to)) });
        const selected = start <= quote.from && quote.to <= end;

        if (quote.from > 0) {
            lines.push(gapLine.range(quote.from));
        }

        lines.push((selected ? selectedLine : questionLine).range(quote.from), atom.range(quote.from, quote.to));
        atoms.push(atom.range(Math.max(0, quote.from - 1), quote.answer.from));

        for (let place = quote.answer.from; place <= quote.answer.to; place = state.doc.lineAt(place).to + 1) {
            lines.push((place === quote.answer.from ? firstAnswerLine : answerLine).range(place));
        }

        const after = quote.answer.to + 1;

        if (after <= state.doc.length && !quotesOf(state).some((other) => other.from === after)) {
            lines.push(gapLine.range(after));
        }
    }

    return { lines: Decoration.set(lines, true), atoms: Decoration.set(atoms, true) };
}

const NO_LOOK: QuoteLook = { lines: Decoration.none, atoms: Decoration.none };

const quoteLookField = StateField.define<QuoteLook>({
    create: quoteLook,
    update: (look, tr) => {
        if (quotesOf(tr.state).length === 0) {
            return NO_LOOK;
        }

        return tr.docChanged || tr.selection !== undefined || quotesOf(tr.startState) !== quotesOf(tr.state) ? quoteLook(tr.state) : look;
    },
    provide: (field) => [EditorView.decorations.from(field, (look) => look.lines), EditorView.atomicRanges.of((view) => view.state.field(field).atoms)]
});

/* The field with a draft's quotes, the history's side of it, the rule that locks a question and how a point is drawn. */
export function quoteExtension(): Extension {
    return [quoteField, undoable, ownStep, lockedQuestions, quoteLookField, pressBeside];
}

/* Whether a place someone pointed at is in a question; what goes there goes at the end of its answer. */
export function outsideQuestions(state: EditorState, place: number): number {
    const quote = quotesOf(state).find((entry) => entry.from <= place && place <= entry.to);

    return quote === undefined ? place : quote.answer.to;
}

/* Points at the caret, as one step of the history, with the caret in the first answer. */
export function insertPoints(state: EditorState, points: DraftBody): TransactionSpec {
    const { from, to, before } = pointsPlace(state.doc.toString(), quotesOf(state), state.selection.main.head);
    const start = from + before.length;
    const added = movedQuotes(points.quotes, (place) => place + start).quotes ?? [];

    return {
        changes: { from, to, insert: before + points.text },
        effects: addQuotes.of(added),
        selection: { anchor: added[0]?.answer.from ?? start + points.text.length },
        scrollIntoView: true,
        userEvent: 'input'
    };
}

/* Text with quotes in it over the selection, such as a paste of points copied in this window. `more` is told where it starts. */
export function replaceWithPoints(state: EditorState, body: DraftBody, more: (start: number) => ReadonlyArray<StateEffect<unknown>>): TransactionSpec {
    const { from, to } = state.selection.main;
    const line = state.doc.lineAt(from);
    // Points stand on lines of their own, under the answer they are put in and above what is left of its line.
    const before = from === line.from && pointAt(state, from) === undefined ? '' : '\n';
    const start = from + before.length;
    const after = to === state.doc.lineAt(to).to ? '' : '\n';
    const quotes = movedQuotes(body.quotes, (place) => place + start).quotes ?? [];

    return {
        changes: { from, to, insert: before + body.text + after },
        effects: [addQuotes.of(quotes), ...more(start)],
        selection: { anchor: start + body.text.length },
        scrollIntoView: true,
        userEvent: 'input.paste'
    };
}

/* An empty line of free text above or below the points, with the caret on it. */
export function freeLine(state: EditorState, side: 'above' | 'below'): TransactionSpec {
    const at = side === 'above' ? 0 : state.doc.length;

    return {
        changes: { from: at, insert: '\n' },
        effects: side === 'below' ? endAnswer.of(at) : [],
        selection: { anchor: side === 'above' ? 0 : at + 1 },
        scrollIntoView: true,
        userEvent: 'input'
    };
}

/* A line of free text for a press above the first point or below the last; null where there is text already to press on. */
export function lineBesidePoints(state: EditorState, lines: { top: number; bottom: number }, y: number): TransactionSpec | null {
    const quotes = quotesOf(state);

    if (state.readOnly || quotes.length === 0) {
        return null;
    }

    if (y < lines.top && quotes[0]!.from === 0) {
        return freeLine(state, 'above');
    }

    return y > lines.bottom && quotes.at(-1)!.answer.to === state.doc.length ? freeLine(state, 'below') : null;
}

/* The field has room of its own around its lines, where a press would otherwise reach the nearest point. */
const pressBeside = EditorView.domEventHandlers({
    mousedown: (event, view) => {
        const top = view.contentDOM.firstElementChild?.getBoundingClientRect().top;
        const bottom = view.contentDOM.lastElementChild?.getBoundingClientRect().bottom;

        if (event.button !== 0 || top === undefined || bottom === undefined) {
            return false;
        }

        const spec = lineBesidePoints(view.state, { top, bottom }, event.clientY);

        if (spec === null) {
            return false;
        }

        view.dispatch(spec);
        view.focus();

        return true;
    }
});

/* Leaves the answer the caret is in from its empty last line, which becomes free text; null anywhere else. An answer that is empty keeps its line. */
export function leaveAnswer(state: EditorState): TransactionSpec | null {
    const { empty, head } = state.selection.main;
    const quote = pointAt(state, head);
    const line = state.doc.lineAt(head);

    if (!empty || quote === undefined || line.text.trim() !== '' || line.to !== quote.answer.to) {
        return null;
    }

    if (line.from === quote.answer.from) {
        return {
            changes: { from: line.to, insert: '\n' },
            effects: endAnswer.of(line.to),
            selection: { anchor: line.to + 1 },
            scrollIntoView: true,
            userEvent: 'input'
        };
    }

    return { effects: endAnswer.of(line.from - 1), selection: { anchor: head }, scrollIntoView: true, userEvent: 'input' };
}

/* The question the selection covers and nothing more, as the first Backspace leaves it. */
function selectedQuestion(state: EditorState): DraftQuote | undefined {
    const { from, to } = state.selection.main;

    return quotesOf(state).find((quote) => quote.from === from && quote.answer.from === to);
}

/* Takes out a question that stands selected. Its answer stays as text; an empty one goes with it. */
function removeQuestion(state: EditorState, quote: DraftQuote): TransactionSpec {
    const empty = quote.answer.from === quote.answer.to;
    const from = empty && quote.from > 0 ? quote.from - 1 : quote.from;
    const to = empty && quote.from === 0 && quote.answer.to < state.doc.length ? quote.answer.from + 1 : quote.answer.from;

    return { changes: { from, to }, selection: { anchor: from }, scrollIntoView: true, userEvent: 'delete' };
}

/*
 * What Backspace (or Delete) does next to a question: it selects the question first and removes it on a
 * press of its own, so holding the key stops there. An empty line of free text beside it just goes.
 * Null leaves the key to the editor.
 */
export function deleteAtQuestion(state: EditorState, key: 'Backspace' | 'Delete', repeat: boolean): TransactionSpec | null {
    const selected = selectedQuestion(state);

    if (selected !== undefined) {
        return repeat ? {} : removeQuestion(state, selected);
    }

    const { empty, head } = state.selection.main;

    if (!empty) {
        return null;
    }

    const next = quotesOf(state).find((quote) => quote.from === head + 1);

    if (next !== undefined && state.doc.lineAt(head).length === 0 && pointAt(state, head) === undefined && (key === 'Delete' || head === 0)) {
        return { changes: { from: head, to: head + 1 }, scrollIntoView: true, userEvent: 'delete' };
    }

    const quote = key === 'Backspace' ? quotesOf(state).find((entry) => entry.answer.from === head) : next;

    return quote === undefined ? null : { selection: { anchor: quote.answer.from, head: quote.from }, scrollIntoView: true, userEvent: 'select' };
}

/* The first point without an answer after a place, or the first of all; null when there is none. */
export function openPoint(state: EditorState, after = -1): TransactionSpec | null {
    const quote = quotesOf(state).find((entry) => entry.answer.from > after && state.sliceDoc(entry.answer.from, entry.answer.to).trim() === '');

    return quote === undefined ? null : { selection: { anchor: quote.answer.from }, scrollIntoView: true, userEvent: 'select' };
}

/* Whether two places stand on one row as drawn; true where nothing is laid out. */
function sameRow(view: EditorView, first: number, second: number): boolean {
    const one = view.coordsAtPos(first);
    const other = view.coordsAtPos(second);

    return one === null || other === null || Math.abs(one.top - other.top) < 2;
}

/* An arrow past the first or the last point goes on to a line of free text. Null leaves the key to the editor. */
export function arrowPastPoints(view: EditorView, key: string): TransactionSpec | null {
    const { state } = view;
    const { empty, head } = state.selection.main;
    const quote = empty ? pointAt(state, head) : undefined;

    if (quote === undefined) {
        return null;
    }

    if (key === 'ArrowDown' && quote.answer.to === state.doc.length && sameRow(view, head, state.doc.length)) {
        return freeLine(state, 'below');
    }

    return key === 'ArrowUp' && quote.from === 0 && sameRow(view, head, quote.answer.from) ? freeLine(state, 'above') : null;
}
