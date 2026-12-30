import { isApplePlatform } from '../platform.ts';
import { isModHeld } from '../shortcut.ts';
import { settledZoom, wheelZoomOf } from './wheel-zoom.ts';
import { createZoomGlide } from './zoom-glide.ts';

/* How long the wheel is still before a pan is over and a pinch settles. */
const IDLE_MS = 160;

/* In screen pixels from the top left of the surface. */
export interface SurfacePoint {
    readonly x: number;
    readonly y: number;
}

/* The camera a surface keeps itself, as far as the wheel needs it. Its limits are its own. */
export interface PanZoomCamera {
    /* 1 is 100%. Answers with what the last move left, also before the next render. */
    zoom(): number;

    /* In screen pixels. */
    panBy(dx: number, dy: number): void;

    /* Zooms with `at` staying where it is on screen, and clamps to the limits of the camera. */
    zoomTo(zoom: number, at: SurfacePoint): void;
}

/* What the camera reads of a wheel event, which a page in a frame can hand over as plain data. */
export interface WheelInput {
    readonly deltaX: number;
    readonly deltaY: number;
    readonly deltaMode: number;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;

    /* With Cmd on macOS, tells a slow notch of a mouse wheel from a trackpad. Left out, it zooms like a pinch, as it does with Ctrl. */
    readonly wheelDeltaY?: number;
}

export interface CameraWheelOptions<TEvent extends WheelInput = WheelEvent> {
    /* True when the event is for something on the surface, such as a list that scrolls. A pan that runs keeps the wheel and does not ask. */
    defer?(event: TEvent, zooming: boolean): boolean;

    /* True when a pan starts, false once the wheel is still or zooms. */
    onPan?(active: boolean): void;
}

export interface CameraWheel<TEvent extends WheelInput = WheelEvent> {
    /* False when the event was deferred. `at` is only called for a zoom, since it measures the surface. */
    wheel(event: TEvent, at: () => SurfacePoint): boolean;

    /* Applies the move that waits for its frame, so a drag starts from the camera it leaves. */
    flush(): void;

    dispose(): void;
}

type Move = { kind: 'pan'; dx: number; dy: number } | { kind: 'pinch'; factor: number; at: SurfacePoint };

/*
 * Two fingers pan. A pinch, or the wheel with Ctrl or Cmd, zooms around the pointer. A trackpad sends more
 * events than there are frames, so they move the camera once per frame, and a notch of a mouse wheel is a
 * step the camera glides to.
 */
export function createCameraWheel<TEvent extends WheelInput = WheelEvent>(
    camera: PanZoomCamera,
    options: CameraWheelOptions<TEvent> = {}
): CameraWheel<TEvent> {
    let waiting: Move | null = null;
    let frame: number | null = null;
    let panTimer: ReturnType<typeof setTimeout> | undefined;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let panning = false;

    const settle = (at: SurfacePoint): void => {
        const zoom = camera.zoom();
        const settled = settledZoom(zoom);

        if (settled !== zoom) {
            camera.zoomTo(settled, at);
        }
    };

    const glide = createZoomGlide(camera, settle);

    const apply = (move: Move): void => {
        if (move.kind === 'pan') {
            if (move.dx !== 0 || move.dy !== 0) {
                camera.panBy(move.dx, move.dy);
            }

            return;
        }

        const { factor, at } = move;
        camera.zoomTo(camera.zoom() * factor, at);
        const left = camera.zoom();
        clearTimeout(settleTimer);

        settleTimer = setTimeout(() => {
            // A zoom button or a fit since then chose its own zoom.
            if (camera.zoom() === left) {
                settle(at);
            }
        }, IDLE_MS);
    };

    const flush = (): void => {
        if (frame !== null) {
            cancelAnimationFrame(frame);
            frame = null;
        }

        if (waiting !== null) {
            const move = waiting;
            waiting = null;
            apply(move);
        }
    };

    const schedule = (move: Move): void => {
        waiting = move;
        frame ??= requestAnimationFrame(flush);
    };

    const setPanning = (active: boolean): void => {
        clearTimeout(panTimer);

        if (panning !== active) {
            panning = active;
            options.onPan?.(active);
        }
    };

    const pan = (dx: number, dy: number): void => {
        if (waiting?.kind === 'pinch') {
            flush();
        }

        setPanning(true);
        panTimer = setTimeout(() => setPanning(false), IDLE_MS);
        schedule({ kind: 'pan', dx: (waiting?.kind === 'pan' ? waiting.dx : 0) + dx, dy: (waiting?.kind === 'pan' ? waiting.dy : 0) + dy });
    };

    const zoom = (event: TEvent, apple: boolean, at: SurfacePoint): void => {
        const { notch, factor } = wheelZoomOf(event, apple);

        if (notch || waiting?.kind === 'pan') {
            flush();
        }

        setPanning(false);
        clearTimeout(settleTimer);

        if (notch) {
            glide.add(factor, at);

            return;
        }

        glide.stop();
        schedule({ kind: 'pinch', factor: (waiting?.kind === 'pinch' ? waiting.factor : 1) * factor, at });
    };

    return {
        wheel(event, at) {
            const apple = isApplePlatform();

            // Browsers report a trackpad pinch as a wheel with Ctrl held, on macOS too.
            const zooming = event.ctrlKey || isModHeld(event, apple);

            if ((zooming || !panning) && options.defer?.(event, zooming) === true) {
                return false;
            }

            if (!zooming) {
                pan(-event.deltaX, -event.deltaY);
            } else if (event.deltaY !== 0) {
                zoom(event, apple, at());
            }

            return true;
        },
        flush,
        dispose() {
            flush();
            glide.stop();
            clearTimeout(settleTimer);
            setPanning(false);
        }
    };
}
