# Pointer drag

Items dragged with the pointer onto targets in the window, and out of it while the pointer still holds them. The page follows the drag itself rather than through HTML drag and drop, so the app can wait for what it needs and hand the drag to the system only once the pointer leaves the window.

```tsx
import { PointerDragLayer, useDropTarget, usePointerDrag } from '@adecore/ui';
```

<Demo src="utilities/pointer-drag" />

## The dragged element

`usePointerDrag(options)` takes `PointerDragOptions` and returns `PointerDragHandlers` to spread on the element a person drags. A press becomes a drag once the pointer moves 4px; until then it stays a click. Escape lets go without a drop, the click a drag ends with does not reach the element, and the browser's own drag of an image or link inside it stays away.

- `kind` names the drag. A target only sees drags of its own kind.
- `payload()` is read when the drag starts. `null` leaves the press a click.
- `preview(payload)` is what follows the pointer.
- `onLeaveWindow(payload, held)` runs each time the pointer leaves the window while it holds the drag. Start the system drag from there; `held()` says whether the pointer still holds it outside, so a release before slow work finishes drops nothing.

## Drop targets

`useDropTarget({ kind, accepts, onDrop })` takes `DropTargetOptions` and returns a `DropTarget`: a `ref` for the target element and `over`. `accepts(payload)` decides whether the target takes the drag, and only a target that takes it gets `over`, so a target that refuses never lights up. A release over the target calls `onDrop(payload)`. Targets of another kind are transparent, so one element can be a target for several kinds of drag.

## The preview

`PointerDragLayer` draws the preview of the drag under way beside the pointer, above every popup. Mount it once, near the root of the app.
