import { isApplePlatform } from '../platform.ts';
import { isModHeld } from '../shortcut.ts';
import { clampZoom, settledZoom, wheelZoomOf } from './wheel-zoom.ts';
import { createZoomGlide } from './zoom-glide.ts';

/* How long the wheel is still before a pan is over and a pinch settles. */
const IDLE_MS = 160;

/* In screen pixels from the top left of the surface. */
export interface SurfacePoint {
    readonly x: number;
    readonly y: number;
}

/* The camera a surface keeps itself, as far as the wheel needs it. A zoom of 1 is 100%. */
export interface PanZoomCamera {
    /* The wheel never asks for a zoom outside these two. */
    readonly minZoom: number;
    readonly maxZoom: number;

    /* Answers with what the last move left, also before the next render. */
    zoom(): number;

    /* In screen pixels. */
    panBy(dx: number, dy: number): void;

    /* Zooms with `at` staying where it is on screen. */
    zoomTo(zoom: number, at: SurfacePoint): void;
}

/* What the camera reads of a wheel event, which a page in a frame can hand over as plain data. */
export interface WheelInput {
    readonly deltaX: number;
    readonly deltaY: number;
    readonly deltaMode: number;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly timeStamp: number;
}

export interface CameraWheelOptions<TEvent extends WheelInput = WheelEvent> {
    /* A camera that may not pan or zoom now. The wheel is still taken, so nothing under it moves instead. */
    locks?(): { readonly pan: boolean; readonly zoom: boolean };

    /* True when the event is for something on the surface, such as a list that scrolls. A pan that runs keeps the wheel and does not ask. */
    defer?(event: TEvent, zooming: boolean): boolean;

    /* True on every event of a pan, false once the wheel is still, zooms or lets go of the surface. */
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

    // By the clock of the events, since a busy page hands them over late.
    let lastPan: number | null = null;

    const settle = (at: SurfacePoint): void => {
        const zoom = camera.zoom();
        const settled = clampZoom(settledZoom(zoom), camera);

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
        camera.zoomTo(clampZoom(camera.zoom() * factor, camera), at);
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => settle(at), IDLE_MS);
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

    const endPan = (): void => {
        clearTimeout(panTimer);
        lastPan = null;
        options.onPan?.(false);
    };

    const pan = (event: TEvent): void => {
        if (waiting?.kind === 'pinch') {
            flush();
        }

        lastPan = event.timeStamp;
        options.onPan?.(true);
        const before = waiting?.kind === 'pan' ? waiting : { dx: 0, dy: 0 };
        schedule({ kind: 'pan', dx: before.dx - event.deltaX, dy: before.dy - event.deltaY });
        clearTimeout(panTimer);
        panTimer = setTimeout(endPan, IDLE_MS);
    };

    const zoom = (event: TEvent, at: SurfacePoint): void => {
        if (waiting?.kind === 'pan') {
            flush();
        }

        endPan();
        const { notch, factor } = wheelZoomOf(event);

        if (notch) {
            flush();
            // After the flush, as a pinch it applies would settle in the middle of the glide.
            clearTimeout(settleTimer);
            glide.add(factor, at);

            return;
        }

        clearTimeout(settleTimer);
        glide.stop();
        schedule({ kind: 'pinch', factor: (waiting?.kind === 'pinch' ? waiting.factor : 1) * factor, at });
    };

    return {
        wheel(event, at) {
            // Browsers report a trackpad pinch as a wheel with Ctrl held, on macOS too.
            const zooming = event.ctrlKey || isModHeld(event, isApplePlatform());
            const panning = lastPan !== null && event.timeStamp - lastPan <= IDLE_MS;

            if ((zooming || !panning) && options.defer?.(event, zooming) === true) {
                return false;
            }

            const locks = options.locks?.();

            if (!zooming && locks?.pan !== true) {
                pan(event);
            } else if (zooming && locks?.zoom !== true) {
                zoom(event, at());
            }

            return true;
        },
        flush,
        dispose() {
            flush();
            glide.stop();
            endPan();
            clearTimeout(settleTimer);
        }
    };
}
