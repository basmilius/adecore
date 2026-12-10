import type { ChatFileChange } from '@adecore/agent-contracts';
import type { EditorEngine } from '@adecore/editor';
import type { DiffSource } from '@adecore/editor-react';
import { diffDocument, parsePatch, type DiffDocument } from '@adecore/merge';
import { useMemo, type ReactNode } from 'react';
import type { DiffContents } from '../full-diff';
import { diffSourceBudget, patchSourceBudget } from './diff-source-budget';
import { DiffOmitted } from './DiffOmitted';
import { EditorDocumentDiff } from './EditorEditDiff';

function patchDiffDocument(
    diff: string,
    oldText: string | undefined,
    newText: string | undefined,
    ignoreWhitespace: boolean,
    sourceChecked: boolean
): DiffDocument | undefined {
    if (!sourceChecked && (!diffSourceBudget(oldText ?? '', newText ?? '') || !patchSourceBudget(diff))) {
        return undefined;
    }

    return diffDocument(parsePatch(diff), oldText === undefined || newText === undefined ? undefined : { old: oldText, new: newText }, ignoreWhitespace);
}

export default function EditorPatchDiff({
    change,
    sourceChecked = false,
    contents,
    ignoreWhitespace,
    wrap,
    fill,
    maxHeight,
    layout = 'unified',
    loadEngine,
    fallback,
    onSource
}: {
    change: ChatFileChange;
    sourceChecked?: boolean;
    contents?: DiffContents;
    ignoreWhitespace: boolean;
    wrap: boolean;
    fill: boolean;
    layout?: 'unified' | 'split';
    maxHeight?: number;
    loadEngine: () => Promise<EditorEngine>;
    fallback: ReactNode;
    onSource?(source: DiffSource): void | (() => void);
}) {
    const oldText = contents?.old;
    const newText = contents?.new;
    const diff = change.diff;
    // Kept by hand as well: a consumer that does not run the compiler would parse the patch on every render.
    const document = useMemo(
        () => patchDiffDocument(diff, oldText, newText, ignoreWhitespace, sourceChecked),
        [diff, oldText, newText, ignoreWhitespace, sourceChecked]
    );

    if (document === undefined) {
        return <DiffOmitted path={change.path} />;
    }

    return (
        <EditorDocumentDiff
            document={document}
            path={change.path}
            loadEngine={loadEngine}
            fallback={fallback}
            wrap={wrap}
            fill={fill}
            layout={layout}
            maxHeight={maxHeight}
            onSource={onSource}
        />
    );
}
