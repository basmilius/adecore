import type { EditorPosition, EditorRect } from '@adecore/editor';
import { AnchoredPopup } from '@adecore/editor-react';
import { formatNumber } from '@adecore/ui/format';
import { useEffect, useState } from 'react';
import { EditorFrame } from '../shared/editor-frame.tsx';
import { SAMPLE, useEditor } from '../shared/editor.ts';

const OPTIONS = { text: SAMPLE, language: 'typescript', theme: 'demo', line: 5, column: 9 } as const;

interface Anchor {
    caret: EditorPosition;
    rect: EditorRect | null;
}

/* A card that follows the caret: click in the editor, then move the caret or scroll. */
export default function AnchoredPopupDemo() {
    const { host, editor } = useEditor(OPTIONS);
    const [anchor, setAnchor] = useState<Anchor | null>(null);

    useEffect(() => {
        if (editor === null) {
            return;
        }

        const measure = (): Anchor => {
            const caret = editor.getCaret();

            return { caret, rect: editor.rectAt(caret) };
        };

        const stops = [
            editor.onCaret(() => setAnchor(measure())),
            editor.onViewChange(() => setAnchor((shown) => (shown === null ? null : measure()))),
            editor.onBlur(() => setAnchor(null))
        ];

        return () => stops.forEach((stop) => stop());
    }, [editor]);

    return (
        <>
            <EditorFrame host={host} />
            {anchor !== null && anchor.rect !== null && (
                <AnchoredPopup rect={anchor.rect} className="px-2.5 py-1.5 text-xs">
                    Line {formatNumber(anchor.caret.line + 1)}, column {formatNumber(anchor.caret.character + 1)}
                </AnchoredPopup>
            )}
        </>
    );
}
