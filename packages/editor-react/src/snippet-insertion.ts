import type { EditorContentChange, EditorPosition } from '@adecore/editor';
import type { LanguageContext } from './language-context.ts';
import { comparePositions, shiftPosition } from './positions.ts';
import { SnippetTransformError } from './snippet-transform-client.ts';
import { SnippetTransformQueueError } from './snippet-transform-queue.ts';
import type { SnippetField, SnippetStop } from './snippet.ts';

export const COMPLETION_TOAST_ID = 'language-completion';
export const MAX_INSERTED_CHARACTERS = 2_000_000;
export const MAX_INSERTED_RANGES = 1_000;

export class InsertionLimitError extends Error {}

type Refusal = 'tooLarge' | 'transformBusy' | 'transformFailed';

/* How many ranges the editor has to track for the tab stops of a snippet. */
export function rangeCountOf({ stops, fields }: { readonly stops: readonly SnippetStop[]; readonly fields?: readonly SnippetField[] }): number {
    return fields?.reduce((count, field) => count + field.ranges.length + (field.linked?.length ?? 0), 1) ?? stops.length;
}

/* Where each insertion starts once all changes are applied: the changes in front of it move it. */
export function startsAfter(insertions: readonly EditorContentChange[], changes: readonly EditorContentChange[]): EditorPosition[] {
    return insertions.map((insertion) =>
        changes
            .filter((change) => change !== insertion && comparePositions(change.range.end, insertion.range.start) <= 0)
            .sort((left, right) => comparePositions(right.range.start, left.range.start))
            .reduce((place, change) => shiftPosition(place, change), insertion.range.start)
    );
}

/* Why an insertion was refused, as the word that says so; null for any other error. */
export function refusalOf(error: unknown): Refusal | null {
    if (error instanceof InsertionLimitError || (error instanceof SnippetTransformError && error.kind === 'range')) {
        return 'tooLarge';
    }

    if (error instanceof SnippetTransformQueueError) {
        return 'transformBusy';
    }

    return error instanceof SnippetTransformError ? 'transformFailed' : null;
}

export function notifyRefusal(project: LanguageContext['project'], refusal: Refusal): void {
    project.host.notify?.({ id: COMPLETION_TOAST_ID, kind: 'error', title: project.i18n.t(`editor:language.completion.${refusal}`) });
}
