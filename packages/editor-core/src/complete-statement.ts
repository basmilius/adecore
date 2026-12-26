import type { EditPlan, EditSource } from './edit-source.ts';
import { continues, planEnter } from './enter.ts';
import { isBraced, statementTerminator } from './lexical.ts';
import { whitespaceOf } from './line-text.ts';
import { BODIES, DECLARATION, declarationBody, METHOD, NOT_METHODS, statementStart } from './statements.ts';
import type { Selection } from './types.ts';

interface CompleteStatementOptions {
    language: string;
    /* One level of indentation. */
    unit: string;
    tabSize: number;
}

/* A replacement of `[from, to)` and where the caret lands in its text. */
interface Piece {
    from: number;
    to: number;
    text: string;
    caret: number;
}

const CONTROL = /^(?:else\s+if|elseif|if|for(?:\s+await)?|foreach|while|switch|catch|with)\b/;
const CSHARP_CONTROL = /^(?:lock|fixed|await\s+foreach|(?:await\s+)?using(?=\s*\())\b/;
const CPP_CONTROL = /^(?:else\s+)?if\s+constexpr\b/;
/* Headers of a block in one language, which are a name, a call or a modifier in the others. */
const LANGUAGE_CONTROL = new Map([
    ['csharp', CSHARP_CONTROL],
    ['cs', CSHARP_CONTROL],
    ['cpp', CPP_CONTROL],
    ['c++', CPP_CONTROL],
    ['java', /^(?:synchronized|try(?=\s*\())\b/],
    ['dart', /^await\s+for\b/],
    ['rust', /^match\b/],
    ['rs', /^match\b/]
]);
const PYTHON_BLOCK = /^(?:async\s+)?(?:if|elif|else|for|while|def|class|try|except|finally|with|match|case)\b/;

function startNewLine(source: EditSource, line: number, options: CompleteStatementOptions): Piece {
    const end = source.line(line).end;

    return planEnter(source, end, end, { ...options, smart: true, reach: false });
}

/* The offset a statement on this line ends at: before a trailing comment and the whitespace in front of it. Null where the line is not code. */
function statementEnd(source: EditSource, line: number, caret: number): number | null {
    const info = source.line(line);

    if (/comment/.test(source.context(caret).mode)) {
        return null;
    }

    const atEnd = source.context(info.end);
    let end = info.end;

    if (atEnd.mode === 'line-comment' && atEnd.commentStart !== undefined) {
        end = atEnd.commentStart;
    }

    while (end > info.start && /\s/.test(source.charAt(end - 1))) {
        end--;
    }

    if (end === info.start) {
        return null;
    }

    const mode = source.context(end).mode;

    return mode === 'code' || mode === 'quote' ? end : null;
}

/* Where the parenthesis that closes right before `end` opened, undefined where none does. */
function closedBefore(source: EditSource, end: number): number | undefined {
    const context = source.context(end - 1);

    return source.charAt(end - 1) === ')' && context.mode === 'code' ? context.bracket?.at : undefined;
}

/* Whether a statement from `start` already has its block, as opposed to a brace inside a call or a string of its header. */
function hasBlock(source: EditSource, start: number, end: number): boolean {
    return [...source.slice(start, end).matchAll(/\{/g)].some((brace) => {
        const context = source.context(start + brace.index);

        return context.mode === 'code' && (context.bracket === undefined || context.bracket.at < start);
    });
}

function completeBraced(source: EditSource, lineIndex: number, caret: number, options: CompleteStatementOptions): Piece {
    const line = source.line(lineIndex);
    const end = statementEnd(source, lineIndex, caret);

    if (end === null || (source.region(lineIndex) ?? 'script') !== 'script') {
        return startNewLine(source, lineIndex, options);
    }

    const context = source.context(end);
    const first = statementStart(source, lineIndex, options.language);
    const firstStart = source.line(first).start;
    const startsWithBrace = /^\s*\}/.test(line.text) && source.context(line.start + whitespaceOf(line.text).length).bracket?.block !== false;
    let inline = context.mode === 'quote' ? (context.quote ?? '') : '';
    let open = context.bracket;
    // The bracket that closes last once every open one has its closer.
    let lastClosed = closedBefore(source, end);
    let resume: number | null = null;

    for (; open !== undefined && open.template !== true && !(open.close === '}' && open.block === true) && open.at >= firstStart; open = open.previous) {
        const closer = source.closerOf(open.at);

        if (closer === undefined) {
            inline += open.close;
            lastClosed = open.at;
        } else {
            resume = closer;
        }
    }

    // A later line closes a bracket of this one, so the statement goes on there and ends there.
    if (resume !== null) {
        return completeBraced(source, source.lineAt(resume), resume, options);
    }

    const tail = source.slice(end, line.end);
    const newline = source.newline(lineIndex);
    const indent = whitespaceOf(startsWithBrace ? line.text : source.line(first).text);
    const body = indent + options.unit;
    const start = startsWithBrace ? line.start : firstStart;
    const written = source.slice(start, end) + inline;
    const head = (startsWithBrace ? written.trim().slice(1) : written).trim();
    const nothing = (): Piece => startNewLine(source, lineIndex, options);

    const replaceTail = (text: string, caretAt: number): Piece => ({ from: end, to: line.end, text, caret: caretAt });

    // A block with its closer on a line of its own and the caret on the line between.
    const block = (opener: string, closer = '}'): Piece => {
        const opened = `${inline}${opener}${tail}${newline}${body}`;

        return replaceTail(`${opened}${newline}${indent}${closer}`, opened.length);
    };

    if (inline === '' && head.endsWith('{}') && source.context(end - 1).bracket?.block === true) {
        return { from: end - 1, to: line.end, text: `${newline}${body}${newline}${indent}}${tail}`, caret: newline.length + body.length };
    }

    if (inline === '' && head.endsWith('{')) {
        if (tail === '') {
            return startNewLine(source, lineIndex, options);
        }

        const opened = `${tail}${newline}${body}`;

        return replaceTail(source.unclosedBrace(end - 1) ? `${opened}${newline}${indent}}` : opened, opened.length);
    }

    const rust = /^(?:rust|rs)$/i.test(options.language);
    const goesOn = inline === '' && continues(source.slice(line.start, end), context, options.language);
    const control = LANGUAGE_CONTROL.get(options.language.toLowerCase())?.exec(head) ?? CONTROL.exec(head);

    if (control) {
        const condition = head.slice(control[0].length).trim();

        if (condition === '') {
            const parentheses = rust ? '' : '()';

            return replaceTail(`${inline} ${parentheses} {${tail}${newline}${indent}}`, inline.length + 1 + parentheses.length / 2);
        }

        const parenthesized = condition.startsWith('(') && lastClosed === start + written.indexOf('(');

        if ((parenthesized && !(control[0] === 'while' && startsWithBrace)) || (rust && !goesOn && !hasBlock(source, start, end))) {
            return block(' {');
        }
    }

    if (/^(?:else|try|finally|do)$/.test(head) || (rust && /^(?:loop|unsafe)$/.test(head))) {
        return block(' {', head === 'do' ? '} while ();' : '}');
    }

    if ((/^case\b/.test(head) && head.length > 4 && !head.endsWith(':')) || head === 'default') {
        const text = `${inline}:${tail}${newline}${body}`;

        return replaceTail(text, text.length);
    }

    const declaring = declarationBody(source, end);
    const declaration = DECLARATION.exec(head)?.[1];
    const method = declaration === undefined && declaring === 'other' ? METHOD.exec(head)?.[1] : undefined;

    if (declaring !== 'interface' && (declaration !== undefined || (method !== undefined && !NOT_METHODS.has(method)))) {
        const bodiless = /^(?:\w+\s+)*?(?:abstract|declare)\s/.test(head) && !BODIES.has(declaration ?? '');

        if (!bodiless) {
            return block(' {');
        }
    }

    const terminator = statementTerminator(options.language);
    const last = head.at(-1);

    const closedBlock = inline === '' && last === '}' && source.context(end - 1).bracket?.block === true;
    const inExpression = open !== undefined && !(open.close === '}' && open.block === true);

    const ends = terminator !== null && head !== '' && !/^(?:@|#\[)/.test(head) && !';{,:'.includes(last!) && !closedBlock && !inExpression && !goesOn;

    const added = inline + (ends ? terminator : '');

    return added === '' ? nothing() : { from: end, to: end, text: added, caret: added.length };
}

function completePython(source: EditSource, lineIndex: number, caret: number, options: CompleteStatementOptions): Piece {
    const line = source.line(lineIndex);
    const end = statementEnd(source, lineIndex, caret);

    if (end === null || source.context(end).mode !== 'code') {
        return startNewLine(source, lineIndex, options);
    }

    let inline = '';
    let resume: number | null = null;

    for (let open = source.context(end).bracket; open !== undefined; open = open.previous) {
        const closer = source.closerOf(open.at);

        if (closer === undefined) {
            inline += open.close;
        } else {
            resume = closer;
        }
    }

    if (resume !== null) {
        return completePython(source, source.lineAt(resume), resume, options);
    }

    const head = (source.slice(line.start, end) + inline).trim();
    const tail = source.slice(end, line.end);

    if (PYTHON_BLOCK.test(head) && !head.endsWith(':')) {
        const text = `${inline}:${tail}${source.newline(lineIndex)}${whitespaceOf(line.text)}${options.unit}`;

        return { from: end, to: line.end, text, caret: text.length };
    }

    return inline === '' ? startNewLine(source, lineIndex, options) : { from: end, to: end, text: inline, caret: inline.length };
}

/* Where Complete Current Statement puts its edits for the carets. Every caret acts on its line, and carets on one line count once. */
export function planCompleteStatement(source: EditSource, selections: readonly Selection[], options: CompleteStatementOptions): EditPlan {
    const complete = isBraced(options.language) ? completeBraced : /^(python|py)$/i.test(options.language) ? completePython : null;
    const pieces = new Map<number, Piece>();
    const byStart = new Map<number, Piece>();

    for (const selection of selections) {
        const line = source.lineAt(selection.head);
        const piece = complete === null ? startNewLine(source, line, options) : complete(source, line, selection.head, options);

        // Carets on lines of one statement end up at the same edit, which applies once.
        pieces.set(line, byStart.get(piece.from) ?? piece);
        byStart.set(piece.from, pieces.get(line)!);
    }

    const ordered = [...new Set(pieces.values())].sort((left, right) => left.from - right.from);
    const carets = new Map<Piece, number>();
    let delta = 0;

    for (const piece of ordered) {
        carets.set(piece, piece.from + delta + piece.caret);
        delta += piece.text.length - (piece.to - piece.from);
    }

    return {
        edits: ordered.map((piece) => ({ from: piece.from, to: piece.to, text: piece.text })),
        selections: selections.map((selection) => {
            const caret = carets.get(pieces.get(source.lineAt(selection.head))!)!;

            return { anchor: caret, head: caret };
        })
    };
}
