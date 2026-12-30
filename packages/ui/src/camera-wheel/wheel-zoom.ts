export const NOTCH_FACTOR = 1.1;

/* What a browser reports for one notch at a display scale of 100%. */
const PIXELS_PER_NOTCH = 100;

/* From here up an event is a notch of a mouse wheel. A pinch arrives as many smaller ones. */
const NOTCH_MIN_PIXELS = 40;

const PINCH_SPEED = 0.01;

/* So one coarse event from a driver never jumps. */
const PINCH_MAX_PIXELS = 25;

const LINE_PIXELS = 16;
const PAGE_PIXELS = 800;

export interface WheelZoom {
    readonly notch: boolean;
    readonly factor: number;
}

function pixelsOf(delta: number, mode: number): number {
    if (mode === 1) {
        return delta * LINE_PIXELS;
    }

    return mode === 2 ? delta * PAGE_PIXELS : delta;
}

export function wheelZoomOf(event: { readonly deltaY: number; readonly deltaMode: number }): WheelZoom {
    const pixels = pixelsOf(event.deltaY, event.deltaMode);
    const distance = Math.abs(pixels);

    if (event.deltaMode !== 0 || distance >= NOTCH_MIN_PIXELS) {
        const notches = Math.max(1, Math.round(distance / PIXELS_PER_NOTCH));

        return { notch: true, factor: NOTCH_FACTOR ** (pixels < 0 ? notches : -notches) };
    }

    const delta = Math.max(-PINCH_MAX_PIXELS, Math.min(PINCH_MAX_PIXELS, pixels));

    return { notch: false, factor: Math.exp(-delta * PINCH_SPEED) };
}

export function clampZoom(zoom: number, limits: { readonly minZoom: number; readonly maxZoom: number }): number {
    return Math.min(limits.maxZoom, Math.max(limits.minZoom, zoom));
}

/* A whole percent, so the zoom buttons return to where they started. Below 10% that is coarser than a notch, which would round back to where it came from. */
export function settledZoom(zoom: number): number {
    const steps = zoom >= 0.1 ? 100 : 1000;

    return Math.round(zoom * steps) / steps;
}
