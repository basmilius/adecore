import type { PanZoomCamera, SurfacePoint } from './camera-wheel.ts';

/* The share of what is left that each frame takes, so a notch arrives in about ten frames. */
const FRAME_SHARE = 0.35;

/* Close enough to the target to land on it, as a ratio in log space. */
const ARRIVED = 0.002;

export interface ZoomGlide {
    /* Notches that come in during a glide add to its target, so a quick turn of the wheel lands as far as its notches say. */
    add(factor: number, at: SurfacePoint): void;
    stop(): void;
}

/* Moves the zoom toward a target over a few frames. It ends early once something else has changed the zoom, such as a zoom button. */
export function createZoomGlide(camera: PanZoomCamera, onArrive: (at: SurfacePoint) => void): ZoomGlide {
    let target: number | null = null;
    let anchor: SurfacePoint = { x: 0, y: 0 };
    let frame: number | null = null;

    // Read back rather than remembered as asked, since a camera may clamp or round what it gets.
    let left = 0;

    const zoomTo = (zoom: number): void => {
        camera.zoomTo(zoom, anchor);
        left = camera.zoom();
    };

    const step = (): void => {
        frame = null;
        const current = camera.zoom();

        if (target === null || current !== left) {
            target = null;

            return;
        }

        const remaining = Math.log(target / current);

        if (Math.abs(remaining) > ARRIVED) {
            zoomTo(current * Math.exp(remaining * FRAME_SHARE));

            if (left !== current) {
                frame = requestAnimationFrame(step);

                return;
            }
        }

        // Also where a step moved nothing: the camera is at its limit, or rounds a step this small away.
        zoomTo(target);
        target = null;
        onArrive(anchor);
    };

    return {
        add(factor, at) {
            const current = camera.zoom();

            if (target === null || current !== left) {
                target = current;
                left = current;
            }

            target *= factor;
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
