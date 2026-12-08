import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { pointerDragSnapshot, subscribeToPointerDrag } from './pointer-drag-store.ts';

/* Where the preview stands from the pointer, so it never covers what is under it. */
const PREVIEW_OFFSET_PX = 12;

/** The preview of the pointer drag under way, beside the pointer. Mount it once, near the root. */
export function PointerDragLayer() {
    const drag = useSyncExternalStore(subscribeToPointerDrag, pointerDragSnapshot, () => null);

    if (drag === null) {
        return null;
    }

    return createPortal(
        <div
            aria-hidden
            className="pointer-events-none fixed top-0 left-0 z-(--z-pointer-drag)"
            style={{ transform: `translate(${Math.round(drag.x) + PREVIEW_OFFSET_PX}px, ${Math.round(drag.y) + PREVIEW_OFFSET_PX}px)` }}
        >
            {drag.preview}
        </div>,
        document.body
    );
}
