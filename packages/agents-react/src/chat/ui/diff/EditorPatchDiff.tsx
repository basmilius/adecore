import type { ChatFileChange } from '@adecore/agent-contracts';
import type { EditorEngine } from '@adecore/editor';
import type { DiffSource } from '@adecore/editor-react';
import { diffDocument, parsePatch } from '@adecore/merge';
import { useMemo, type ReactNode } from 'react';
import type { DiffContents } from '../full-diff';
import { EditorDocumentDiff } from './EditorEditDiff';

export default function EditorPatchDiff({
    change,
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
        () => diffDocument(parsePatch(diff), oldText === undefined || newText === undefined ? undefined : { old: oldText, new: newText }, ignoreWhitespace),
        [diff, oldText, newText, ignoreWhitespace]
    );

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
