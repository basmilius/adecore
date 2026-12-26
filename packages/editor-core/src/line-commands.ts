import type { EditPlan, EditSource } from './edit-source.ts';
import { caseLabel, lineContinues } from './enter.ts';
import { commentSyntax } from './languages.ts';
import { indentsByBrackets } from './lexical.ts';
import { isBlank, rangeOf, whitespaceOf } from './line-text.ts';
import { markupGuard } from './markup-regions.ts';
import { mapOffset } from './offsets.ts';
import type { Selection, TextEdit } from './types.ts';
import type { TypingContext } from './typing-state.ts';

interface LineCommandOptions {
    language: string;
    /* One level of indentation. */
    unit: string;
}

const identifier = /[\p{L}\p{N}\p{M}\p{Pc}$]/u;

/* How far the edits in front of an offset moved it. An edit that starts at the offset is not in front of it. */
function shiftBefore(offset: number, edits: readonly TextEdit[]): number {
    return edits.filter((edit) => edit.from < offset).reduce((sum, edit) => sum + edit.text.length - (Math.min(edit.to, offset) - edit.from), 0);
}

function skipWhitespace(source: EditSource, from: number): number {
    const last = source.line(source.lineCount - 1).end;
    let offset = from;

    while (offset < last && /\s/.test(source.charAt(offset))) {
        offset++;
    }

    return offset;
}

/* What goes where two lines meet: nothing before a closer, a comma or a dot and after an opener, else a space. */
export function spacingBetween(previous: string, next: string): string {
    if (next === '' || /^[)\],;]/.test(next) || /^\.(?![.\d])/.test(next) || /[([]$/.test(previous)) {
        return '';
    }

    return ' ';
}

interface Join {
    from: number;
    to: number;
    text: string;
    /* Where the caret goes in the text, which is where the lines were split. */
    caret: number;
}

interface EndComment {
    start: number;
    /* What it opens with. */
    marker: string;
}

/* The comment a line ends in. */
function endComment(source: EditSource, options: LineCommandOptions, line: number): EndComment | null {
    const bounds = source.line(line);
    const syntax = commentSyntax(options.language, source.region(line));
    const context = source.context(bounds.end);

    if (context.mode !== 'line-comment' || context.commentStart === undefined || context.commentStart < bounds.start || syntax.line === null) {
        return null;
    }

    return { start: context.commentStart, marker: syntax.line };
}

function joinAfter(source: EditSource, options: LineCommandOptions, index: number): Join {
    const left = source.line(index);
    const next = skipWhitespace(source, left.end);
    const trimmedEnd = left.start + left.text.trimEnd().length;
    const nextLine = source.line(source.lineAt(next));
    const content = source.slice(next, nextLine.end).trimEnd();

    if (isBlank(left.text)) {
        return { from: left.start, to: nextLine.start, text: '', caret: whitespaceOf(nextLine.text).length };
    }

    const comment = endComment(source, options, index);

    if (comment) {
        const marker = comment.marker.trimEnd();

        if (content.startsWith(marker)) {
            const rest = content.slice(marker.length);
            const dropped = next + marker.length + (rest.startsWith(' ') ? 1 : 0);
            const remainder = rest.startsWith(' ') ? rest.slice(1) : rest;

            return { from: trimmedEnd, to: dropped, text: remainder === '' ? '' : ' ', caret: 0 };
        }
    }

    return { from: trimmedEnd, to: next, text: spacingBetween(source.slice(left.start, trimmedEnd), content), caret: 0 };
}

interface JoinRange {
    first: number;
    last: number;
}

/* The lines each selection joins, in document order. A caret reaches to the next line with text on it. */
function joinRanges(source: EditSource, selections: readonly Selection[]): JoinRange[] {
    const ranges: JoinRange[] = [];

    for (const { from, to } of selections.map(rangeOf).sort((left, right) => left.from - right.from)) {
        const first = source.lineAt(from);
        let last = source.lineAt(from === to ? skipWhitespace(source, source.line(first).end) : to);

        if (from !== to && last > first && source.line(last).start === to) {
            last--;
        }

        const previous = ranges.at(-1);

        if (previous && first <= previous.last) {
            previous.last = Math.max(previous.last, last);
        } else {
            ranges.push({ first, last });
        }
    }

    return ranges;
}

/*
 * Joins each line with the next, or the lines of a selection into one. The break and the whitespace
 * around it become a space, a `//` comment line joined to another loses its second marker and the
 * end of line comment of a line that code follows becomes a block comment.
 */
export function planJoinLines(source: EditSource, selections: readonly Selection[], options: LineCommandOptions): EditPlan | null {
    const edits: TextEdit[] = [];
    const carets: { at: number; extra: number }[] = [];

    for (const range of joinRanges(source, selections)) {
        let line = range.first;
        // The comment that runs on over the comment lines joined to it.
        let running: EndComment | null = null;

        while (line < range.last) {
            const join = joinAfter(source, options, line);
            const nextStart = skipWhitespace(source, source.line(line).end);
            const next = source.lineAt(nextStart);

            if (next > range.last) {
                // Only blank lines of the selection are left, and the text below it is not part of the join.
                edits.push({ from: join.from, to: source.line(range.last).end, text: '' });
                carets.push({ at: join.from, extra: 0 });

                break;
            }

            const own = endComment(source, options, line);
            const comment: EndComment | null = own && (running ?? own);
            const goesOn: boolean = comment !== null && source.slice(nextStart, source.line(next).end).startsWith(comment.marker.trimEnd());
            running = goesOn ? comment : null;

            const converts =
                comment !== null &&
                !goesOn &&
                !isBlank(source.slice(source.line(source.lineAt(comment.start)).start, comment.start)) &&
                commentSyntax(options.language, source.region(line)).block?.open === '/*';

            if (converts) {
                const body = source.slice(comment.start + comment.marker.length, join.from);

                if (!body.includes('*/')) {
                    edits.push({ from: comment.start, to: comment.start + comment.marker.length, text: '/*' });
                    const closing = (body.startsWith(' ') && !body.endsWith(' ') ? ' ' : '') + '*/';
                    edits.push({ from: join.from, to: join.to, text: closing + join.text });
                    carets.push({ at: join.from, extra: closing.length });
                    line = next;

                    continue;
                }
            }

            edits.push({ from: join.from, to: join.to, text: join.text });
            carets.push({ at: join.from, extra: join.caret });
            line = next;
        }
    }

    if (edits.length === 0) {
        return null;
    }

    edits.sort((left, right) => left.from - right.from);

    const result = selections.map((selection) => {
        const { from, to } = rangeOf(selection);

        if (from !== to) {
            const end = mapOffset(to, edits);

            return { anchor: end, head: end };
        }

        const line = source.line(source.lineAt(from));
        const caret = carets.find((entry) => entry.at >= line.start && entry.at <= line.end);
        const base = caret ? caret.at + shiftBefore(caret.at, edits) + caret.extra : mapOffset(from, edits);

        return { anchor: base, head: base };
    });

    return { edits, selections: result };
}

function wordAround(source: EditSource, offset: number): { from: number; to: number } {
    const line = source.line(source.lineAt(offset));
    const column = offset - line.start;
    let from = column;
    let to = column;

    while (from > 0 && identifier.test(line.text[from - 1]!)) {
        from--;
    }

    while (to < line.text.length && identifier.test(line.text[to]!)) {
        to++;
    }

    return { from: line.start + from, to: line.start + to };
}

/* A string escape such as `\n` stays as written. */
function convertCase(text: string, lower: boolean, inString: boolean): string {
    const convert = (part: string): string => (lower ? part.toLowerCase() : part.toUpperCase());

    if (!inString) {
        return convert(text);
    }

    return text
        .split(/(\\(?:u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.))/)
        .map((part, index) => (index % 2 === 1 ? part : convert(part)))
        .join('');
}

/*
 * Flips the case of what is selected, or of the word at a caret with nothing selected, which stays
 * selected. Text with any capital turns to lower case, and text without turns to upper case; with
 * several carets one answer goes for all of them.
 */
export function planToggleCase(source: EditSource, selections: readonly Selection[]): EditPlan | null {
    const targets: { from: number; to: number; selections: number[] }[] = [];

    const ranges = selections.map((selection, index) => {
        const { from, to } = rangeOf(selection);

        return { ...(from === to ? wordAround(source, from) : { from, to }), index };
    });

    for (const { from, to, index } of ranges.sort((left, right) => left.from - right.from)) {
        const previous = targets.at(-1);

        // The word at a caret can hold another caret or a part of a selection.
        if (previous && from < previous.to) {
            previous.to = Math.max(previous.to, to);
            previous.selections.push(index);
        } else {
            targets.push({ from, to, selections: [index] });
        }
    }

    if (targets.every((target) => target.from === target.to)) {
        return null;
    }

    const texts = targets.map((target) => source.slice(target.from, target.to));
    const lower = texts.some((text) => text !== text.toLowerCase());
    const edits: TextEdit[] = [];
    const result = [...selections];
    let delta = 0;

    for (const [index, target] of targets.entries()) {
        const { mode } = source.context(target.from);
        const text = texts[index]!;
        const converted = convertCase(text, lower, mode === 'quote' || mode === 'template');

        if (converted !== text) {
            edits.push({ from: target.from, to: target.to, text: converted });
        }

        const start = target.from + delta;
        const end = start + converted.length;

        for (const position of target.selections) {
            const { anchor, head } = selections[position]!;
            result[position] = anchor <= head ? { anchor: start, head: end } : { anchor: end, head: start };
        }

        delta += converted.length - text.length;
    }

    return { edits, selections: result };
}

interface Frame {
    opener: number;
    closer: string;
}

/* The brackets still open at the start of a line, innermost first. */
function frames(context: TypingContext): Frame[] {
    const result: Frame[] = [];

    for (let bracket = context.bracket; bracket; bracket = bracket.previous) {
        result.push({ opener: bracket.at, closer: bracket.close });
    }

    return result;
}

/*
 * Sets the indentation of the lines to what their brackets say: a line is one level in from the line
 * its innermost bracket opened on, a closing bracket lines up with it, the lines of a case follow
 * their label and a line after an unfinished statement goes in once. Lines in comments and strings,
 * and in languages that are not bracketed, are left alone.
 */
export function planAutoIndent(source: EditSource, lines: readonly number[], options: LineCommandOptions): EditPlan | null {
    if (!indentsByBrackets(options.language)) {
        return null;
    }

    const indents = new Map<number, string>();

    const indentOf = (line: number): string => indents.get(line) ?? whitespaceOf(source.line(line).text);

    const edits: TextEdit[] = [];
    const isMarkup = markupGuard(source, options.language);

    for (const line of lines) {
        const bounds = source.line(line);
        const context = source.context(bounds.start);

        if (isBlank(bounds.text) || context.mode !== 'code' || isMarkup(line)) {
            continue;
        }

        const target = targetIndent(source, options, line, context, indentOf);
        indents.set(line, target);
        const current = whitespaceOf(bounds.text);

        if (current !== target) {
            edits.push({ from: bounds.start, to: bounds.start + current.length, text: target });
        }
    }

    return edits.length === 0 ? null : { edits, selections: [] };
}

/* The indentation the brackets give a line, or null where they say nothing: outside code, in markup and in a language that is not bracketed. */
export function properIndent(source: EditSource, line: number, options: LineCommandOptions): string | null {
    const context = source.context(source.line(line).start);

    if (!indentsByBrackets(options.language) || context.mode !== 'code' || markupGuard(source, options.language)(line)) {
        return null;
    }

    return targetIndent(source, options, line, context, (index) => whitespaceOf(source.line(index).text));
}

function targetIndent(source: EditSource, options: LineCommandOptions, line: number, context: TypingContext, indentOf: (line: number) => string): string {
    const text = source.line(line).text.trimStart();
    const open = frames(context);
    const innermost = open[0];

    if (innermost && text.startsWith(innermost.closer)) {
        return indentOf(source.lineAt(innermost.opener));
    }

    let base = innermost ? indentOf(source.lineAt(innermost.opener)) + options.unit : '';

    if (innermost?.closer === '}' && !caseLabel.test(text)) {
        const label = openCaseLabel(source, line, context.bracket);

        if (label !== null) {
            base = indentOf(label) + options.unit;
        }
    }

    const previous = previousCodeLine(source, line);

    if (previous !== null && source.context(source.line(previous).start).bracket === context.bracket && lineContinues(source, options.language, previous)) {
        return isContinuation(source, options, previous) ? indentOf(previous) : indentOf(previous) + options.unit;
    }

    return base;
}

/* Whether the line goes on with a statement the line before it left open. */
function isContinuation(source: EditSource, options: LineCommandOptions, line: number): boolean {
    const previous = previousCodeLine(source, line);

    return (
        previous !== null &&
        source.context(source.line(previous).start).bracket === source.context(source.line(line).start).bracket &&
        lineContinues(source, options.language, previous)
    );
}

function previousCodeLine(source: EditSource, line: number): number | null {
    for (let candidate = line - 1; candidate >= 0; candidate--) {
        if (!isBlank(source.line(candidate).text)) {
            return candidate;
        }
    }

    return null;
}

function within(bracket: TypingContext['bracket'], outer: TypingContext['bracket']): boolean {
    for (let current = bracket; ; current = current.previous) {
        if (current === outer) {
            return true;
        }

        if (!current) {
            return false;
        }
    }
}

/* The line of the `case` label the lines of this block run under, if there is one. */
function openCaseLabel(source: EditSource, line: number, block: TypingContext['bracket']): number | null {
    for (let candidate = line - 1; candidate >= 0 && candidate >= line - 200; candidate--) {
        const bounds = source.line(candidate);

        if (isBlank(bounds.text)) {
            continue;
        }

        const state = source.context(bounds.start).bracket;

        if (!within(state, block)) {
            return null;
        }

        if (state === block && caseLabel.test(bounds.text.trim())) {
            return candidate;
        }
    }

    return null;
}
