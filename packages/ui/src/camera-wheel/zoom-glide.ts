import type { PanZoomCamera, SurfacePoint } from './camera-wheel.ts';
import { clampZoom } from './wheel-zoom.ts';

/* The share of what is left that each frame takes, so a notch arrives in about ten frames. */
const FRAME_SHARE = 0.35;

/* Close enough to the target to land on it, as a ratio in log space. */
const ARRIVED = 0.002;

export interface ZoomGlide {
    /* Notches that come in during a glide add to its target, so a quick turn of the wheel lands as far as its notches say. */
    add(factor: number, at: SurfacePoint): void;

    /* Stops where the camera is now, without arriving. */
    stop(): void;
}

/* Moves the zoom toward a target over a few frames. */
export function createZoomGlide(camera: PanZoomCamera, onArrive: (at: SurfacePoint) => void): ZoomGlide {
    let target: number | null = null;
    let anchor: SurfacePoint = { x: 0, y: 0 };
    let frame: number | null = null;

    const zoomBy = (factor: number): void => camera.zoomTo(clampZoom(camera.zoom() * factor, camera), anchor);

    const step = (): void => {
        frame = null;

        if (target === null) {
            return;
        }

        const left = target / camera.zoom();
        const remaining = Math.log(left);

        if (Math.abs(remaining) <= ARRIVED) {
            zoomBy(left);
            target = null;
            onArrive(anchor);

            return;
        }

        zoomBy(Math.exp(remaining * FRAME_SHARE));
        frame = requestAnimationFrame(step);
    };

    return {
        add(factor, at) {
            target = clampZoom((target ?? camera.zoom()) * factor, camera);
            anchor = at;
            frame ??= requestAnimationFrame(step);
        },
        stop() {
            if (frame !== null) {
                cancelAnimationFrame(frame);
                frame = null;
            }

            target = null;
        }
    };
}
