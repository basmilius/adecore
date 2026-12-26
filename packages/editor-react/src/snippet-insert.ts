import type { Editor, EditorContentChange, EditorPosition, EditorRange } from '@adecore/editor';
import { fileUriToPath } from '@adecore/lsp';
import type { LanguageContext } from './language-context.ts';
import { lineTextOf, textBeforeOf } from './line-text.ts';
import { wordRangeAt } from './rename-model.ts';
import { jobTable } from './snippet-field-transforms.ts';
import { indentSnippet } from './snippet-indent.ts';
import { InsertionLimitError, MAX_INSERTED_CHARACTERS, MAX_INSERTED_RANGES, notifyRefusal, rangeCountOf, refusalOf, startsAfter } from './snippet-insertion.ts';
import { positionInInsertion, type SnippetFeature } from './snippet-session.ts';
import { createSnippetResolver } from './snippet-variables.ts';
import { compileSnippet, tabOrder, type ParsedSnippet, type SnippetTemplate } from './snippet.ts';

/* What inserting a snippet asks of the session it starts or joins. */
export type InsertingSnippets = Pick<SnippetFeature, 'applyEdits' | 'beginInstances' | 'isActive' | 'token' | 'transformVariables'>;

export interface SnippetPlacement {
    readonly range: EditorRange;

    /* The value of `TM_SELECTED_TEXT` at this placement; empty without it. */
    readonly selectedText?: string;
}

interface Draft {
    readonly placement: SnippetPlacement;
    readonly resolve: (name: string) => string | undefined;

    /* As rendered, which is the text the variable transforms read. */
    raw: ParsedSnippet;

    /* Indented to the text before the placement. */
    parsed: ParsedSnippet;
}

export function bodyWithIndentUnit(body: string, unit: string): string {
    return unit === '\t' ? body : body.replace(/^\t+/gm, (tabs) => unit.repeat(tabs.length));
}

export function indentUnitOf(editor: Editor): string {
    const { tabSize, insertSpaces } = editor.getIndentation();

    return insertSpaces ? ' '.repeat(tabSize) : '\t';
}

/* The lines after the first without `base` in front of them, or without the shortest indentation among them. */
export function dedentLines(text: string, base?: string): string {
    const lines = text.split(/\r\n|\r|\n/).slice(1);
    const indents = lines.filter((line) => line.trim() !== '').map((line) => /^[\t ]*/.exec(line)![0].length);
    const removed = base?.length ?? (indents.length === 0 ? 0 : Math.min(...indents));

    return removed === 0
        ? text
        : text.replace(
              /(\r\n|\r|\n)([^\r\n]*)/g,
              (_match, lineBreak: string, line: string) => lineBreak + line.slice(Math.min(removed, /^[\t ]*/.exec(line)![0].length))
          );
}

/*
 * Inserts a snippet at every placement, the last of them the primary one, and starts a session on its tab stops. The
 * variables are resolved for each placement (`extra` first, then the host's and the built-in ones), the lines are indented
 * to the text before the placement, and a running session takes the insertion as a nested one. False when nothing was inserted.
 */
export async function insertSnippet(
    language: LanguageContext,
    snippets: InsertingSnippets,
    source: string,
    placements: readonly SnippetPlacement[],
    extra?: (name: string) => string | undefined
): Promise<boolean> {
    const { editor, project, uri } = language;

    if (placements.length === 0 || editor.isReadOnly?.() === true) {
        return false;
    }

    const template: SnippetTemplate = compileSnippet(source);
    const now = new Date();
    const token = snippets.token;
    const continuing = snippets.isActive;
    let stale = false;
    const off = editor.onTextChange(() => {
        stale = true;
    });
    const current = (): boolean => !stale && snippets.token === token;

    try {
        let characters = 0;
        let ranges = 0;

        const drafts = placements.map((placement, index): Draft => {
            const line = lineTextOf(editor, placement.range.start.line);
            const word = wordRangeAt(line, placement.range.start);

            const resolver = createSnippetResolver(
                {
                    uri,
                    languageId: language.languageId,
                    position: placement.range.start,
                    selection: placement.range,
                    selectedText: placement.selectedText ?? '',
                    currentLine: line,
                    currentWord: word === null ? '' : editor.textInRange(word),
                    cursorIndex: index,
                    cursorCount: placements.length,
                    folder: project.host.folder,
                    path: fileUriToPath(uri) ?? project.host.pathOfUri?.(uri) ?? undefined
                },
                project.host.resolveSnippetVariable?.bind(project.host),
                { now }
            );

            const resolve = (name: string): string | undefined => extra?.(name) ?? resolver(name);

            const raw = template.render(resolve, undefined, { indentVariables: true });

            return { placement, resolve, raw, parsed: indentSnippet(raw, textBeforeOf(editor, placement.range.start)) };
        });

        for (const { parsed } of drafts) {
            characters += parsed.text.length;
            ranges += (parsed.transforms?.length ?? 0) + rangeCountOf(parsed);

            if (parsed.limited === true || characters > MAX_INSERTED_CHARACTERS || ranges > MAX_INSERTED_RANGES) {
                throw new InsertionLimitError();
            }
        }

        await transformVariables(language, snippets, template, drafts, current);

        if (!current()) {
            return false;
        }

        const changes = drafts.map((draft): EditorContentChange => ({ range: draft.placement.range, text: draft.parsed.text }));

        if (changes.reduce((total, change) => total + change.text.length, 0) > MAX_INSERTED_CHARACTERS) {
            throw new InsertionLimitError();
        }

        const starts = startsAfter(changes, changes);

        if (!(continuing ? snippets.applyEdits(changes, token) : editor.applyEdits(changes))) {
            return false;
        }

        place(language, snippets, drafts, starts, continuing && snippets.isActive && snippets.token === token);
        editor.focus();

        return true;
    } catch (error) {
        const refusal = refusalOf(error);

        if (refusal === null) {
            throw error;
        }

        if (current()) {
            notifyRefusal(project, refusal);
        }

        return false;
    } finally {
        off();
    }
}

/* Runs the transforms of variables through the worker, once for all placements, and renders them again with the answers. */
async function transformVariables(
    language: LanguageContext,
    snippets: InsertingSnippets,
    template: SnippetTemplate,
    drafts: Draft[],
    current: () => boolean
): Promise<void> {
    const { editor, project } = language;
    const { jobs, slotOf } = jobTable();
    const slots = drafts.map((draft) =>
        (draft.raw.transforms ?? []).map((range) => slotOf({ ...range.transform, value: draft.raw.text.slice(range.start, range.end) }))
    );

    if (jobs.length === 0 || project.host.snippetTransformWorker === undefined) {
        return;
    }

    const values = await snippets.transformVariables(jobs, current);

    if (values === null || !current()) {
        return;
    }

    drafts.forEach((draft, index) => {
        const raw = template.render(
            draft.resolve,
            slots[index]!.map((slot) => values[slot]!),
            { indentVariables: true }
        );

        const parsed = indentSnippet(raw, textBeforeOf(editor, draft.placement.range.start));

        if (parsed.limited === true) {
            throw new InsertionLimitError();
        }

        draft.raw = raw;
        draft.parsed = parsed;
    });
}

function place(language: LanguageContext, snippets: InsertingSnippets, drafts: readonly Draft[], starts: readonly EditorPosition[], nested: boolean): void {
    const { editor } = language;
    const primary = drafts.at(-1)!.parsed;

    if (primary.stops.length > 0) {
        snippets.beginInstances(
            drafts.map((draft, index) => ({ start: starts[index]!, text: draft.parsed.text, stops: tabOrder(draft.parsed), fields: draft.parsed.fields })),
            { nested }
        );

        return;
    }

    editor.setSelections(
        drafts.map((draft, index) => {
            const end = positionInInsertion(starts[index]!, draft.parsed.text, draft.parsed.text.length);

            return { start: end, end };
        })
    );
}
