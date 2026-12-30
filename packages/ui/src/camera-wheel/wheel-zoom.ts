import type { WheelInput } from './camera-wheel.ts';

export const NOTCH_FACTOR = 1.1;

/* What a browser reports for one notch at a display scale of 100%. */
const PIXELS_PER_NOTCH = 100;

/* From here up an event is a notch of a mouse wheel. A pinch arrives as many smaller ones. */
const NOTCH_MIN_PIXELS = 40;

/* On macOS a trackpad reports three wheel units per pixel. */
const TRACKPAD_UNITS_PER_PIXEL = 3;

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

/*
 * macOS accelerates a mouse wheel, so a slow notch travels only a few pixels while its wheel units still count
 * a whole one. Chromium gives every event of a pinch the units of a notch too, so with Ctrl the two look alike.
 */
function isSlowNotch({ deltaY, ctrlKey, wheelDeltaY = 0 }: WheelInput): boolean {
    return !ctrlKey && Math.abs(wheelDeltaY) > Math.abs(deltaY) * TRACKPAD_UNITS_PER_PIXEL + 1;
}

export function wheelZoomOf(event: WheelInput, apple: boolean): WheelZoom {
    const pixels = pixelsOf(event.deltaY, event.deltaMode);
    const distance = Math.abs(pixels);

    if (event.deltaMode !== 0 || distance >= NOTCH_MIN_PIXELS || (apple && isSlowNotch(event))) {
        const notches = Math.max(1, Math.round(distance / PIXELS_PER_NOTCH));

        return { notch: true, factor: NOTCH_FACTOR ** (pixels < 0 ? notches : -notches) };
    }

    const delta = Math.max(-PINCH_MAX_PIXELS, Math.min(PINCH_MAX_PIXELS, pixels));

    return { notch: false, factor: Math.exp(-delta * PINCH_SPEED) };
}

/* A whole percent, so the zoom buttons return to where they started. Below 10% that is coarser than a notch, which would round back to where it came from. */
export function settledZoom(zoom: number): number {
    const steps = zoom >= 0.1 ? 100 : 1000;

    return Math.round(zoom * steps) / steps;
}
